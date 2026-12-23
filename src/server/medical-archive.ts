import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { getAppUser, isMedicalArchiveOwner, isSameOriginWrite } from '@/src/server/auth'
import { resolveSecret } from '@/src/server/ai-self-secrets'
import { getDatabasePool, withDatabaseTransaction } from '@/src/server/database'
import { MEDICAL_ARCHIVE_MAX_FILE_BYTES, type MedicalArchiveRecord } from '@/src/shared/types/medical-archive'
import { convertSdkJsonToFhir, parseJsonBytes } from '@/vendor/nhi-fhir-bridge-sdk-json/browser.js'

const MAX_RECORDS = 100
const MAX_TOTAL_BYTES = 256 * 1024 * 1024
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ALGORITHM = 'aes-256-gcm'
const FORMAT_VERSION = 1
const IV_LENGTH = 12
const TAG_LENGTH = 16
const HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
}

type RecordRow = {
  id: string
  encrypted_name: Buffer
  uploaded_at: Date
  size_bytes: number
}

class ArchiveError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

async function loadKey(): Promise<Buffer> {
  const openBaoPath = process.env.OPENBAO_MEDICAL_ARCHIVE_KEY_PATH?.trim()
  const hex = openBaoPath
    ? await resolveSecret(openBaoPath, 'MEDICAL_ARCHIVE_KEY')
    : process.env.MEDICAL_ARCHIVE_KEY?.trim()
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new ArchiveError(503, 'archive_unavailable')
  return Buffer.from(hex, 'hex')
}

function associatedData(uid: string, id: string, field: 'filename' | 'file'): Buffer {
  return Buffer.from(JSON.stringify(['medical-archive', FORMAT_VERSION, uid, id, field]))
}

function seal(key: Buffer, aad: Buffer, data: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH })
  cipher.setAAD(aad)
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()])
  return Buffer.concat([Buffer.from([FORMAT_VERSION]), iv, cipher.getAuthTag(), ciphertext])
}

function unseal(key: Buffer, aad: Buffer, encrypted: Buffer): Buffer {
  const tagStart = 1 + IV_LENGTH
  const payloadStart = tagStart + TAG_LENGTH
  if (encrypted.length <= payloadStart || encrypted[0] !== FORMAT_VERSION) throw new Error('Invalid archive record')
  const decipher = createDecipheriv(ALGORITHM, key, encrypted.subarray(1, tagStart), { authTagLength: TAG_LENGTH })
  decipher.setAAD(aad)
  decipher.setAuthTag(encrypted.subarray(tagStart, payloadStart))
  return Buffer.concat([decipher.update(encrypted.subarray(payloadStart)), decipher.final()])
}

async function authorize(request: Request): Promise<string> {
  if (!process.env.MEDICAL_ARCHIVE_OWNER_EMAIL?.trim()) throw new ArchiveError(404, 'archive_unavailable')
  const baseUrl = process.env.APP_BASE_URL?.trim() || request.url
  if (process.env.NODE_ENV === 'production' && new URL(baseUrl).protocol !== 'https:') {
    throw new ArchiveError(503, 'archive_unavailable')
  }
  if (request.headers.get('sec-fetch-site') === 'cross-site'
    || (request.method !== 'GET' && !isSameOriginWrite(request))) {
    throw new ArchiveError(403, 'archive_forbidden')
  }
  const user = await getAppUser(request)
  if (!user) throw new ArchiveError(401, 'archive_sign_in')
  if (!isMedicalArchiveOwner(user)) throw new ArchiveError(403, 'archive_forbidden')
  return user.uid
}

async function readUpload(request: Request): Promise<Buffer> {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ArchiveError(415, 'archive_invalid_file')
  }
  const length = request.headers.get('content-length')
  if (length && Number(length) > MEDICAL_ARCHIVE_MAX_FILE_BYTES) throw new ArchiveError(413, 'archive_file_too_large')
  if (!request.body) throw new ArchiveError(400, 'archive_invalid_file')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MEDICAL_ARCHIVE_MAX_FILE_BYTES) {
        void reader.cancel().catch(() => {})
        throw new ArchiveError(413, 'archive_file_too_large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!size) throw new ArchiveError(400, 'archive_invalid_file')
  return Buffer.concat(chunks, size)
}

function fileName(request: Request): string {
  try {
    const name = decodeURIComponent(request.headers.get('x-medical-record-name') ?? '').trim()
    if (name && Buffer.byteLength(name) <= 255 && !/[\u0000-\u001f\u007f/\\]/u.test(name) && /\.json$/i.test(name)) return name
  } catch {
    // Malformed percent-encoding uses the same response as other invalid names.
  }
  throw new ArchiveError(400, 'archive_invalid_file')
}

function validateBundle(bytes: Buffer): void {
  try {
    const parsed = parseJsonBytes(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    const source = parsed as { resourceType?: string } | null
    const bundle = source?.resourceType === 'Bundle' ? source : convertSdkJsonToFhir(parsed, { identifierMode: 'masked' }).bundle
    const entries = (bundle as { entry?: unknown }).entry
    if (Array.isArray(entries) && entries.filter(entry => entry?.resource?.resourceType === 'Patient').length === 1) return
  } catch {
    // Use a generic error because converter errors may quote patient data.
  }
  throw new ArchiveError(400, 'archive_invalid_file')
}

function recordMetadata(row: RecordRow, uid: string, key: Buffer): MedicalArchiveRecord {
  return {
    id: row.id,
    name: unseal(key, associatedData(uid, row.id, 'filename'), row.encrypted_name).toString('utf8'),
    uploadedAt: row.uploaded_at.toISOString(),
    sizeBytes: row.size_bytes,
  }
}

async function listRecords(uid: string, key: Buffer): Promise<Response> {
  const { rows } = await (await getDatabasePool()).query<RecordRow>(
    `SELECT id, encrypted_name, uploaded_at, size_bytes FROM medical_archive_records
     WHERE owner_uid = $1 ORDER BY uploaded_at DESC, id DESC LIMIT $2`, [uid, MAX_RECORDS],
  )
  return Response.json({ records: rows.map(row => recordMetadata(row, uid, key)) }, { headers: HEADERS })
}

async function saveRecord(request: Request, uid: string, id: string, key: Buffer): Promise<Response> {
  const name = fileName(request)
  const file = await readUpload(request)
  validateBundle(file)
  const encryptedName = seal(key, associatedData(uid, id, 'filename'), Buffer.from(name))
  const encryptedFile = seal(key, associatedData(uid, id, 'file'), file)
  const record = await withDatabaseTransaction(async client => {
    // Serialize uploads for this account so concurrent tabs share one quota.
    await client.query('SELECT uid FROM app_users WHERE uid = $1 FOR UPDATE', [uid])
    const existing = await client.query<RecordRow>(
      'SELECT id, encrypted_name, uploaded_at, size_bytes FROM medical_archive_records WHERE owner_uid = $1 AND id = $2',
      [uid, id],
    )
    if (existing.rows[0]) return recordMetadata(existing.rows[0], uid, key)
    const usage = await client.query<{ count: number; bytes: number }>(
      `SELECT count(*)::int AS count, COALESCE(sum(size_bytes), 0)::int AS bytes
       FROM medical_archive_records WHERE owner_uid = $1`, [uid],
    )
    if (usage.rows[0].count >= MAX_RECORDS || usage.rows[0].bytes + file.length > MAX_TOTAL_BYTES) {
      throw new ArchiveError(409, 'archive_full')
    }
    const { rows } = await client.query<RecordRow>(
      `INSERT INTO medical_archive_records (owner_uid, id, encrypted_name, encrypted_file, size_bytes)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, encrypted_name, uploaded_at, size_bytes`,
      [uid, id, encryptedName, encryptedFile, file.length],
    )
    return recordMetadata(rows[0], uid, key)
  })
  return Response.json({ record }, { headers: HEADERS })
}

async function openRecord(uid: string, id: string, key: Buffer): Promise<Response> {
  const { rows } = await (await getDatabasePool()).query<{ encrypted_file: Buffer }>(
    'SELECT encrypted_file FROM medical_archive_records WHERE owner_uid = $1 AND id = $2', [uid, id],
  )
  if (!rows[0]) throw new ArchiveError(404, 'archive_not_found')
  const file = unseal(key, associatedData(uid, id, 'file'), rows[0].encrypted_file)
  return new Response(new Uint8Array(file), {
    headers: { ...HEADERS, 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="medical-record.json"' },
  })
}

export async function handleMedicalArchive(request: Request, id?: string): Promise<Response> {
  try {
    const uid = await authorize(request)
    if (id !== undefined && !ID_PATTERN.test(id)) throw new ArchiveError(404, 'archive_not_found')
    if (request.method === 'DELETE' && id) {
      await (await getDatabasePool()).query('DELETE FROM medical_archive_records WHERE owner_uid = $1 AND id = $2', [uid, id])
      return new Response(null, { status: 204, headers: HEADERS })
    }
    const key = await loadKey()
    if (request.method === 'PUT' && id) return await saveRecord(request, uid, id, key)
    return await (id ? openRecord(uid, id, key) : listRecords(uid, key))
  } catch (error) {
    const status = error instanceof ArchiveError ? error.status : 503
    const code = error instanceof ArchiveError ? error.message : 'archive_unavailable'
    return Response.json({ error: code }, { headers: HEADERS, status })
  }
}
