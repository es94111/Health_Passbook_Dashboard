/** @jest-environment node */

jest.mock('@/src/server/auth', () => ({ ...jest.requireActual('@/src/server/auth'), getAppUser: jest.fn() }))
jest.mock('@/src/server/database', () => ({ getDatabasePool: jest.fn(), withDatabaseTransaction: jest.fn() }))
jest.mock('oauth4webapi', () => ({}))

import { GET as list } from '@/app/api/medical-records/route'
import { DELETE as remove, GET as open, PUT as upload } from '@/app/api/medical-records/[id]/route'
import { getAppUser, type AppUser } from '@/src/server/auth'
import { getDatabasePool, withDatabaseTransaction } from '@/src/server/database'
import { seal } from '@/src/server/encryption'
import { MEDICAL_ARCHIVE_PART_BYTES } from '@/src/shared/types/medical-archive'

const ORIGIN = 'https://medical.example.test'
const API = `${ORIGIN}/api/medical-records`
const ID = 'da0472b6-658f-4e4b-9854-15e794000001'
const context = { params: Promise.resolve({ id: ID }) }
const RECORD = JSON.stringify({ resourceType: 'Bundle', type: 'collection', entry: [{ resource: { resourceType: 'Patient', id: 'synthetic-patient' } }] })
const NAME = '測試病歷.json'
const user: AppUser = { uid: 'owner-uid', email: 'owner@example.test', displayName: null, photoURL: null, emailVerified: true }
const env = { ...process.env }

const query = jest.fn()

function uploadRequest(body = RECORD, origin = ORIGIN, search = '?part=0&last=1') {
  return new Request(`${API}/${ID}${search}`, {
    method: 'PUT',
    headers: { origin, 'Content-Type': 'application/json', 'X-Medical-Record-Name': encodeURIComponent(NAME) },
    body,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env = { ...env, APP_BASE_URL: ORIGIN, APP_OWNER_EMAIL: user.email!, MEDICAL_ARCHIVE_KEY: '01'.repeat(32) }
  delete process.env.OPENBAO_MEDICAL_ARCHIVE_KEY_PATH
  jest.mocked(getAppUser).mockResolvedValue(user)
  jest.mocked(getDatabasePool).mockResolvedValue({ query } as never)
  jest.mocked(withDatabaseTransaction).mockImplementation(callback => callback({ query } as never))
})

afterEach(() => { process.env = env })

it('requires the verified owner and refuses cross-origin writes before storage', async () => {
  jest.mocked(getAppUser).mockResolvedValueOnce(null)
  expect((await list(new Request(API))).status).toBe(401)
  jest.mocked(getAppUser).mockResolvedValueOnce({ ...user, email: 'other@example.test' })
  expect((await open(new Request(`${API}/${ID}`), context)).status).toBe(403)
  jest.mocked(getAppUser).mockResolvedValueOnce({ ...user, emailVerified: false })
  expect((await list(new Request(API))).status).toBe(403)
  expect((await upload(uploadRequest(RECORD, 'https://other.example.test'), context)).status).toBe(403)
  expect(query).not.toHaveBeenCalled()
})

it('requires a configured key and rejects invalid or oversized parts', async () => {
  expect((await upload(uploadRequest(RECORD, ORIGIN, ''), context)).status).toBe(400)
  expect((await upload(uploadRequest(RECORD, ORIGIN, '?part=-1'), context)).status).toBe(400)
  // Only the last part may be short.
  expect((await upload(uploadRequest(RECORD, ORIGIN, '?part=0'), context)).status).toBe(400)
  expect((await upload(uploadRequest(RECORD, ORIGIN, '?part=64&last=1'), context)).status).toBe(413)
  expect((await upload(uploadRequest('x'.repeat(MEDICAL_ARCHIVE_PART_BYTES + 1)), context)).status).toBe(413)
  const tooLarge = uploadRequest()
  tooLarge.headers.set('content-length', String(MEDICAL_ARCHIVE_PART_BYTES + 1))
  expect((await upload(tooLarge, context)).status).toBe(413)
  process.env.MEDICAL_ARCHIVE_KEY = 'not-a-key'
  expect((await upload(uploadRequest(), context)).status).toBe(503)
  delete process.env.MEDICAL_ARCHIVE_KEY
  expect((await upload(uploadRequest(), context)).status).toBe(404)
  expect(query).not.toHaveBeenCalled()
})

/** The two archive tables, as far as the route uses them. */
function memoryDatabase() {
  const parts = new Map<number, Buffer>()
  const records: Array<{ id: unknown; encrypted_name: Buffer; size_bytes: number; uploaded_at: Date; encrypted_file: Buffer | null }> = []
  const usage = { count: 0, bytes: 0 }
  query.mockImplementation(async (sql: string, params: unknown[]) => {
    expect(params[0]).toBe(user.uid)
    if (sql.includes('FOR UPDATE')) return { rows: [{ uid: user.uid }] }
    if (sql.includes('float8 AS bytes')) return { rows: [usage] }
    if (sql.includes('INSERT INTO medical_archive_parts')) parts.set(params[2] as number, params[3] as Buffer)
    else if (sql.includes('max(position)')) return { rows: [{ count: parts.size, highest: Math.max(...parts.keys()) }] }
    else if (sql.includes('INSERT INTO medical_archive_records')) {
      records.push({ id: params[1], encrypted_name: params[2] as Buffer, size_bytes: params[3] as number, uploaded_at: new Date(), encrypted_file: null })
      return { rows: records }
    } else if (sql.includes('SELECT encrypted_data')) {
      const data = parts.get(params[2] as number)
      return { rows: data ? [{ encrypted_data: data }] : [] }
    } else if (sql.includes('SELECT encrypted_file')) return { rows: records.map(row => ({ ...row, parts: parts.size })) }
    else if (sql.startsWith('SELECT id')) return { rows: records }
    return { rows: [] }
  })
  return { parts, records, usage }
}

const openSaved = () => open(new Request(`${API}/${ID}`), context)

it('persists ciphertext, loads the original file without caching, and scopes removal to the owner', async () => {
  const { parts, records } = memoryDatabase()
  const saved = await upload(uploadRequest(), context)
  expect(saved.status).toBe(200)
  await expect(saved.json()).resolves.toMatchObject({ record: { id: ID, name: NAME, sizeBytes: Buffer.byteLength(RECORD) } })
  expect(parts.get(0)?.includes(RECORD)).toBe(false)
  expect(records[0].encrypted_name.includes(NAME)).toBe(false)

  const listed = await list(new Request(API))
  expect(listed.headers.get('cache-control')).toContain('no-store')
  await expect(listed.json()).resolves.toMatchObject({ records: [{ id: ID, name: NAME }] })
  const opened = await openSaved()
  expect(opened.headers.get('cache-control')).toContain('no-store')
  await expect(opened.text()).resolves.toBe(RECORD)

  expect((await remove(new Request(`${API}/${ID}`, { method: 'DELETE', headers: { origin: ORIGIN } }), context)).status).toBe(204)
  for (const table of ['medical_archive_parts', 'medical_archive_records']) {
    expect(query).toHaveBeenCalledWith(expect.stringContaining(`DELETE FROM ${table} WHERE owner_uid = $1`), [user.uid, ID])
  }
})

it('joins the parts of a large file and refuses missing, reordered or cut-off parts', async () => {
  const { parts, records } = memoryDatabase()
  const whole = 'a'.repeat(MEDICAL_ARCHIVE_PART_BYTES) + 'b'.repeat(MEDICAL_ARCHIVE_PART_BYTES) + 'end'
  const send = (part: number) => upload(uploadRequest(
    whole.slice(part * MEDICAL_ARCHIVE_PART_BYTES, (part + 1) * MEDICAL_ARCHIVE_PART_BYTES), ORIGIN, `?part=${part}${part === 2 ? '&last=1' : ''}`,
  ), context)

  await expect((await send(0)).json()).resolves.toEqual({ record: null })
  expect((await send(2)).status).toBe(409)
  expect(records).toHaveLength(0)
  await send(1)
  await expect((await send(2)).json()).resolves.toMatchObject({ record: { sizeBytes: whole.length } })
  expect(await (await openSaved()).text() === whole).toBe(true)

  // A repeated request must not alter a finished record.
  const stored = parts.get(0)!
  await send(0)
  expect(parts.get(0)).toBe(stored)

  const last = parts.get(2)!
  parts.delete(2)
  await expect(openSaved().then(response => response.text())).rejects.toThrow()
  parts.set(2, last)
  parts.set(0, parts.get(1)!)
  expect((await openSaved()).status).toBe(503)
})

it('stops at the account limit and still opens files saved whole by the first release', async () => {
  const { parts, records, usage } = memoryDatabase()
  usage.bytes = 1024 * 1024 * 1024
  expect((await upload(uploadRequest(), context)).status).toBe(409)
  expect(parts.size).toBe(0)

  const key = Buffer.from('01'.repeat(32), 'hex')
  records.push({ id: ID, encrypted_name: Buffer.alloc(0), size_bytes: RECORD.length, uploaded_at: new Date(),
    encrypted_file: seal(key, ['medical-archive', user.uid, ID, 'file'], Buffer.from(RECORD)) })
  await expect((await openSaved()).text()).resolves.toBe(RECORD)
})
