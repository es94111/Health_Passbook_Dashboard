import { getAppUser, isAppOwner, isSameOriginWrite } from '@/src/server/auth'
import { isDataKeyConfigured, loadDataKey, seal, unseal } from '@/src/server/encryption'
import { getDatabasePool, withDatabaseTransaction } from '@/src/server/database'
import {
  MEDICAL_ARCHIVE_MAX_FILE_BYTES, MEDICAL_ARCHIVE_PART_BYTES, type MedicalArchiveRecord,
} from '@/src/shared/types/medical-archive'

const MAX_RECORDS = 100
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024
const MAX_PARTS = MEDICAL_ARCHIVE_MAX_FILE_BYTES / MEDICAL_ARCHIVE_PART_BYTES
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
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
  try { return await loadDataKey() } catch { throw new ArchiveError(503, 'archive_unavailable') }
}

function recordContext(uid: string, id: string, field: 'filename' | 'file'): string[] {
  return ['medical-archive', uid, id, field]
}

/** Binds each part to its place and marks the end, so parts cannot be reordered or cut off. */
function partContext(uid: string, id: string, position: number, last: boolean): string[] {
  return ['medical-archive', uid, id, 'part', String(position), last ? 'last' : 'more']
}

async function authorize(request: Request): Promise<string> {
  if (!isDataKeyConfigured()) throw new ArchiveError(404, 'archive_unavailable')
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
  if (!isAppOwner(user)) throw new ArchiveError(403, 'archive_forbidden')
  return user.uid
}

async function readPart(request: Request): Promise<Buffer> {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ArchiveError(415, 'archive_invalid_file')
  }
  const length = request.headers.get('content-length')
  if (length && Number(length) > MEDICAL_ARCHIVE_PART_BYTES) throw new ArchiveError(413, 'archive_file_too_large')
  if (!request.body) throw new ArchiveError(400, 'archive_invalid_file')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MEDICAL_ARCHIVE_PART_BYTES) {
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

function partPosition(request: Request): { position: number; last: boolean } {
  const params = new URL(request.url).searchParams
  const part = params.get('part') ?? ''
  if (!/^\d{1,4}$/.test(part)) throw new ArchiveError(400, 'archive_invalid_file')
  if (Number(part) >= MAX_PARTS) throw new ArchiveError(413, 'archive_file_too_large')
  return { position: Number(part), last: params.get('last') === '1' }
}

function recordMetadata(row: RecordRow, uid: string, key: Buffer): MedicalArchiveRecord {
  return {
    id: row.id,
    name: unseal(key, recordContext(uid, row.id, 'filename'), row.encrypted_name).toString('utf8'),
    uploadedAt: row.uploaded_at.toISOString(),
    sizeBytes: row.size_bytes,
  }
}

async function listRecords(uid: string, key: Buffer): Promise<Response> {
  const database = await getDatabasePool()
  // Uploads that stopped midway leave parts without a record.
  await database.query(
    `DELETE FROM medical_archive_parts part WHERE owner_uid = $1 AND uploaded_at < NOW() - INTERVAL '1 hour'
       AND NOT EXISTS (SELECT 1 FROM medical_archive_records record WHERE record.owner_uid = $1 AND record.id = part.record_id)`,
    [uid],
  )
  const { rows } = await database.query<RecordRow>(
    `SELECT id, encrypted_name, uploaded_at, size_bytes FROM medical_archive_records
     WHERE owner_uid = $1 ORDER BY uploaded_at DESC, id DESC LIMIT $2`, [uid, MAX_RECORDS],
  )
  return Response.json({ records: rows.map(row => recordMetadata(row, uid, key)) }, { headers: HEADERS })
}

/** Encrypts one part. The record appears only when the last part completes the file. */
async function savePart(request: Request, uid: string, id: string, key: Buffer): Promise<Response> {
  const name = fileName(request)
  const { position, last } = partPosition(request)
  const data = await readPart(request)
  if (!last && data.length !== MEDICAL_ARCHIVE_PART_BYTES) throw new ArchiveError(400, 'archive_invalid_file')
  const encryptedData = seal(key, partContext(uid, id, position, last), data)
  const record = await withDatabaseTransaction(async client => {
    // Serialize uploads for this account so concurrent tabs share one quota.
    await client.query('SELECT uid FROM app_users WHERE uid = $1 FOR UPDATE', [uid])
    const existing = await client.query<RecordRow>(
      'SELECT id, encrypted_name, uploaded_at, size_bytes FROM medical_archive_records WHERE owner_uid = $1 AND id = $2',
      [uid, id],
    )
    // The response to an earlier attempt was lost; a finished record never changes.
    if (existing.rows[0]) return recordMetadata(existing.rows[0], uid, key)
    const usage = await client.query<{ count: number; bytes: number }>(
      `SELECT (SELECT count(*) FROM medical_archive_records WHERE owner_uid = $1)::int AS count,
        (COALESCE((SELECT sum(octet_length(encrypted_data)) FROM medical_archive_parts
           WHERE owner_uid = $1 AND NOT (record_id = $2 AND position = $3)), 0)
         + COALESCE((SELECT sum(octet_length(encrypted_file)) FROM medical_archive_records WHERE owner_uid = $1), 0)
        )::float8 AS bytes`, [uid, id, position],
    )
    if (usage.rows[0].count >= MAX_RECORDS || usage.rows[0].bytes + encryptedData.length > MAX_TOTAL_BYTES) {
      throw new ArchiveError(409, 'archive_full')
    }
    await client.query(
      `INSERT INTO medical_archive_parts (owner_uid, record_id, position, encrypted_data) VALUES ($1, $2, $3, $4)
       ON CONFLICT (owner_uid, record_id, position) DO UPDATE SET encrypted_data = EXCLUDED.encrypted_data, uploaded_at = NOW()`,
      [uid, id, position, encryptedData],
    )
    if (!last) return null
    const parts = await client.query<{ count: number; highest: number }>(
      `SELECT count(*)::int AS count, max(position) AS highest FROM medical_archive_parts
       WHERE owner_uid = $1 AND record_id = $2`, [uid, id],
    )
    if (parts.rows[0].count !== position + 1 || parts.rows[0].highest !== position) {
      throw new ArchiveError(409, 'archive_unavailable')
    }
    const { rows } = await client.query<RecordRow>(
      `INSERT INTO medical_archive_records (owner_uid, id, encrypted_name, size_bytes)
       VALUES ($1, $2, $3, $4) RETURNING id, encrypted_name, uploaded_at, size_bytes`,
      [uid, id, seal(key, recordContext(uid, id, 'filename'), Buffer.from(name)), position * MEDICAL_ARCHIVE_PART_BYTES + data.length],
    )
    return recordMetadata(rows[0], uid, key)
  })
  return Response.json({ record }, { headers: HEADERS })
}

async function openRecord(uid: string, id: string, key: Buffer): Promise<Response> {
  const database = await getDatabasePool()
  const { rows } = await database.query<{ encrypted_file: Buffer | null; parts: number }>(
    `SELECT encrypted_file, (SELECT count(*) FROM medical_archive_parts WHERE owner_uid = $1 AND record_id = $2)::int AS parts
     FROM medical_archive_records WHERE owner_uid = $1 AND id = $2`, [uid, id],
  )
  if (!rows[0]) throw new ArchiveError(404, 'archive_not_found')
  const { encrypted_file: encryptedFile, parts } = rows[0]
  const readStoredPart = async (position: number): Promise<Uint8Array<ArrayBuffer>> => {
    const { rows } = await database.query<{ encrypted_data: Buffer }>(
      'SELECT encrypted_data FROM medical_archive_parts WHERE owner_uid = $1 AND record_id = $2 AND position = $3',
      [uid, id, position],
    )
    if (!rows[0]) throw new Error('Medical record part is missing')
    return new Uint8Array(unseal(key, partContext(uid, id, position, position === parts - 1), rows[0].encrypted_data))
  }
  // Read the first part before responding, so an unreadable record is still a normal error.
  const first = encryptedFile
    ? new Uint8Array(unseal(key, recordContext(uid, id, 'file'), encryptedFile))
    : await readStoredPart(0)
  let position = 1
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) { controller.enqueue(first) },
    async pull(controller) {
      if (encryptedFile || position >= parts) controller.close()
      else controller.enqueue(await readStoredPart(position++))
    },
  })
  return new Response(body, {
    headers: { ...HEADERS, 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="medical-record.json"' },
  })
}

async function removeRecord(uid: string, id: string): Promise<void> {
  await withDatabaseTransaction(async client => {
    await client.query('DELETE FROM medical_archive_parts WHERE owner_uid = $1 AND record_id = $2', [uid, id])
    await client.query('DELETE FROM medical_archive_records WHERE owner_uid = $1 AND id = $2', [uid, id])
  })
}

export async function handleMedicalArchive(request: Request, id?: string): Promise<Response> {
  try {
    const uid = await authorize(request)
    if (id !== undefined && !ID_PATTERN.test(id)) throw new ArchiveError(404, 'archive_not_found')
    if (request.method === 'DELETE' && id) {
      await removeRecord(uid, id)
      return new Response(null, { status: 204, headers: HEADERS })
    }
    const key = await loadKey()
    if (request.method === 'PUT' && id) return await savePart(request, uid, id, key)
    return await (id ? openRecord(uid, id, key) : listRecords(uid, key))
  } catch (error) {
    const status = error instanceof ArchiveError ? error.status : 503
    const code = error instanceof ArchiveError ? error.message : 'archive_unavailable'
    return Response.json({ error: code }, { headers: HEADERS, status })
  }
}
