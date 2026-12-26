/** @jest-environment node */

jest.mock('@/src/server/auth', () => ({ ...jest.requireActual('@/src/server/auth'), getAppUser: jest.fn() }))
jest.mock('@/src/server/database', () => ({ getDatabasePool: jest.fn(), withDatabaseTransaction: jest.fn() }))
jest.mock('oauth4webapi', () => ({}))

import { GET as list } from '@/app/api/medical-records/route'
import { DELETE as remove, GET as open, PUT as upload } from '@/app/api/medical-records/[id]/route'
import { getAppUser, type AppUser } from '@/src/server/auth'
import { getDatabasePool, withDatabaseTransaction } from '@/src/server/database'

const ORIGIN = 'https://medical.example.test'
const API = `${ORIGIN}/api/medical-records`
const ID = 'da0472b6-658f-4e4b-9854-15e794000001'
const context = { params: Promise.resolve({ id: ID }) }
const RECORD = JSON.stringify({ resourceType: 'Bundle', type: 'collection', entry: [{ resource: { resourceType: 'Patient', id: 'synthetic-patient' } }] })
const NAME = '測試病歷.json'
const user: AppUser = { uid: 'owner-uid', email: 'owner@example.test', displayName: null, photoURL: null, emailVerified: true }
const env = { ...process.env }

const query = jest.fn()

function uploadRequest(body = RECORD, origin = ORIGIN) {
  return new Request(`${API}/${ID}`, {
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

it('requires a configured key and rejects invalid or oversized uploads', async () => {
  expect((await upload(uploadRequest('{"anything":true}'), context)).status).toBe(400)
  const tooLarge = uploadRequest()
  tooLarge.headers.set('content-length', String(33 * 1024 * 1024))
  expect((await upload(tooLarge, context)).status).toBe(413)
  process.env.MEDICAL_ARCHIVE_KEY = 'not-a-key'
  expect((await upload(uploadRequest(), context)).status).toBe(503)
  delete process.env.MEDICAL_ARCHIVE_KEY
  expect((await upload(uploadRequest(), context)).status).toBe(404)
  expect(query).not.toHaveBeenCalled()
})

it('persists ciphertext, loads the original file without caching, and scopes removal to the owner', async () => {
  let encryptedFile: Buffer | undefined
  let savedRow: object | undefined
  query.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('FOR UPDATE')) return { rows: [{ uid: user.uid }] }
    if (sql.includes('count(*)')) return { rows: [{ count: 0, bytes: 0 }] }
    expect(params[0]).toBe(user.uid)
    if (sql.includes('INSERT INTO')) {
      const [, id, encrypted_name, bytes, size_bytes] = params
      encryptedFile = bytes as Buffer
      savedRow = { id, encrypted_name, size_bytes, uploaded_at: new Date() }
    }
    if (sql.includes('SELECT encrypted_file')) return { rows: [{ encrypted_file: encryptedFile }] }
    return { rows: savedRow ? [savedRow] : [] }
  })

  const saved = await upload(uploadRequest(), context)
  expect(saved.status).toBe(200)
  await expect(saved.json()).resolves.toMatchObject({ record: { id: ID, name: NAME } })
  expect(encryptedFile?.includes(RECORD)).toBe(false)
  expect((savedRow as { encrypted_name: Buffer }).encrypted_name.includes(NAME)).toBe(false)

  const listed = await list(new Request(API))
  expect(listed.headers.get('cache-control')).toContain('no-store')
  await expect(listed.json()).resolves.toMatchObject({ records: [{ id: ID, name: NAME }] })
  const opened = await open(new Request(`${API}/${ID}`), context)
  expect(opened.headers.get('cache-control')).toContain('no-store')
  await expect(opened.text()).resolves.toBe(RECORD)

  expect((await remove(new Request(`${API}/${ID}`, { method: 'DELETE', headers: { origin: ORIGIN } }), context)).status).toBe(204)
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('WHERE owner_uid = $1 AND id = $2'), [user.uid, ID])
})
