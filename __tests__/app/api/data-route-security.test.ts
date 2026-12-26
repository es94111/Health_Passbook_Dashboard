/** @jest-environment node */
jest.mock('oauth4webapi', () => ({}))
jest.mock('@/src/server/database', () => ({
  getDatabasePool: jest.fn(async () => ({ query: mockQuery })),
  ensureDatabaseSchema: jest.fn(async () => {}),
  withDatabaseTransaction: (run: (client: { query: typeof mockQuery }) => Promise<unknown>) => run({ query: mockQuery }),
}))

import { POST } from '@/app/api/data/route'

const mockQuery = jest.fn()
const ORIGIN = 'https://app.example.test'
const OWNER = 'owner@example.test'
const env = { ...process.env }
let account = { uid: 'owner', email: OWNER, email_verified: true }
let documents: Map<string, Record<string, unknown>>

const call = (body: unknown) => POST(new Request(`${ORIGIN}/api/data`, {
  method: 'POST', headers: { origin: ORIGIN, cookie: '__Host-mediprisma.session=token' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
}))

beforeEach(() => {
  process.env = { ...env, APP_BASE_URL: ORIGIN, APP_OWNER_EMAIL: OWNER, MEDICAL_ARCHIVE_KEY: '01'.repeat(32) }
  delete process.env.OPENBAO_MEDICAL_ARCHIVE_KEY_PATH
  account = { uid: 'owner', email: OWNER, email_verified: true }
  documents = new Map()
  mockQuery.mockReset().mockImplementation(async (sql: string, params: string[]) => {
    if (sql.includes('FROM app_sessions')) return { rows: [account] }
    const key = `${params[0]}/${params[1]}`
    if (sql.startsWith('INSERT') || sql.startsWith('UPDATE')) { documents.set(key, JSON.parse(params[2])); return { rows: [], rowCount: 1 } }
    if (sql.includes('ORDER BY document_id')) {
      return { rows: [...documents].filter(([path]) => path.startsWith(`${params[0]}/`))
        .map(([path, data]) => ({ document_id: path.split('/').at(-1), data, revision: 1 })) }
    }
    const data = documents.get(key)
    return { rows: data ? [{ data, revision: 1 }] : [] }
  })
})
afterEach(() => { process.env = env })

const chat = { title: 'HbA1c 追蹤', messages: [{ role: 'user', content: '我的糖尿病' }] }
const CHAT_PATH = 'users/owner/chats/c1'
const saveChat = () => call({ operation: 'write', writes: [{ kind: 'set', path: CHAT_PATH, data: chat }] })

it.each([
  '{"__proto__.OPENBAO_ADDR":"https://evil.invalid"}',
  '{"constructor.prototype.OPENBAO_ADDR":"https://evil.invalid"}',
  '{"nested":{"__proto__":{"OPENBAO_ADDR":"https://evil.invalid"}}}',
  '{"list":[{"a.__proto__.OPENBAO_ADDR":"https://evil.invalid"}]}',
])('refuses a write that names the prototype chain: %s', async (data) => {
  for (const kind of ['set', 'update']) {
    const response = await call(`{"operation":"write","writes":[{"kind":"${kind}","merge":true,"path":"users/owner/x/y","data":${data}}]}`)
    expect(response.status).toBe(400)
  }
  expect(({} as Record<string, unknown>).OPENBAO_ADDR).toBeUndefined()
  expect(process.env.OPENBAO_ADDR).toBeUndefined()
  expect(documents.size).toBe(0)
})

it.each([
  ['another account', { email: 'voho0000@gmail.com' }],
  ['an unverified address', { email_verified: false }],
])('ignores an existing session for %s', async (_name, change) => {
  account = { ...account, ...change }
  expect((await saveChat()).status).toBe(401)
})

it('ignores every session when no owner is configured', async () => {
  delete process.env.APP_OWNER_EMAIL
  expect((await saveChat()).status).toBe(401)
})

it('stores conversations encrypted and returns them readable', async () => {
  expect((await saveChat()).status).toBe(200)
  expect(Object.keys(documents.get(CHAT_PATH)!)).toEqual(['__encrypted'])
  expect(JSON.stringify(documents.get(CHAT_PATH))).not.toMatch(/HbA1c|糖尿病/)

  const read = await call({ operation: 'get', reference: { path: CHAT_PATH } })
  expect((await read.json()).document.data).toEqual(chat)

  await call({ operation: 'write', writes: [{ kind: 'update', path: CHAT_PATH, data: { title: '新標題' } }] })
  const list = await call({ operation: 'query', collectionPath: 'users/owner/chats', constraints: [{ type: 'where', field: 'title', operator: '==', value: '新標題' }] })
  expect((await list.json()).documents[0].data).toEqual({ ...chat, title: '新標題' })
})

it('encrypts a conversation saved before encryption the first time it is read', async () => {
  documents.set(CHAT_PATH, chat)
  const list = await call({ operation: 'query', collectionPath: 'users/owner/chats', constraints: [] })
  expect((await list.json()).documents[0].data).toEqual(chat)
  expect(Object.keys(documents.get(CHAT_PATH)!)).toEqual(['__encrypted'])
})

it('does not save a conversation in plaintext when the key is missing', async () => {
  delete process.env.MEDICAL_ARCHIVE_KEY
  expect((await saveChat()).status).toBe(503)
  expect(documents.size).toBe(0)
})

it('does not read another account\'s conversations', async () => {
  documents.set('users/other/chats/c1', chat)
  const list = await call({ operation: 'query', collectionPath: 'users/other/chats', constraints: [] })
  expect((await list.json()).documents).toEqual([])
})
