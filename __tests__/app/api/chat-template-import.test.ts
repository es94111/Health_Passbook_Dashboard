/** @jest-environment node */
import { POST } from '@/app/api/data/route'

const mockQuery = jest.fn()
const mockUser = { uid: 'fixture-account-a', email: 'a@example.com', emailVerified: true }

jest.mock('@/src/server/auth', () => ({
  getAppUser: jest.fn(async () => mockUser),
  isAppOwner: jest.fn(() => true),
  isSameOriginWrite: jest.fn(() => true),
}))
jest.mock('@/src/server/database', () => ({
  withDatabaseTransaction: (run: (client: { query: typeof mockQuery }) => Promise<unknown>) => run({ query: mockQuery }),
}))

const templatePath = 'users/fixture-account-a/chatTemplates/fixture-template'
const migrationId = 'fixture-migration'
const setTemplate = (path = templatePath) => ({ kind: 'set', path, data: { label: 'Imported sample' } })

const request = (writes: unknown[], operation = 'importChatTemplates') => new Request('https://app.example/api/data', {
  method: 'POST',
  body: JSON.stringify({ operation, migrationId, writes }),
})

beforeEach(() => {
  mockQuery.mockReset()
  mockQuery.mockResolvedValue({ rows: [], rowCount: 1 })
})

test('records the import and writes templates through the same transaction', async () => {
  const response = await POST(request([setTemplate()]))

  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toEqual({ applied: true })
  expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('DO NOTHING'), [
    'users/fixture-account-a/chatTemplateImports', migrationId,
  ])
  expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('DO NOTHING'), [
    'users/fixture-account-a/chatTemplates', 'fixture-template', JSON.stringify({ label: 'Imported sample' }),
  ])
})

test('does not modify account templates when a completed import is retried', async () => {
  mockQuery.mockImplementation(async (sql: string) => ({
    rows: [],
    rowCount: sql.includes('DO NOTHING') ? 0 : 1,
  }))

  const response = await POST(request([setTemplate()]))

  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toEqual({ applied: false })
  expect(mockQuery.mock.calls.some(([, params]) => params?.[0] === 'users/fixture-account-a/chatTemplates')).toBe(false)
})

test('limits import writes to fresh sets under the signed-in account template collection', async () => {
  const outside = await POST(request([setTemplate('users/fixture-account-b/chatTemplates/fixture-template')]))
  const duplicates = await POST(request([setTemplate(), setTemplate()]))
  const deletion = await POST(request([{ kind: 'delete', path: templatePath }]))

  expect([outside.status, duplicates.status, deletion.status]).toEqual([400, 400, 400])
  expect(mockQuery.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
})

test('keeps the import marker internal to the import operation', async () => {
  const response = await POST(request([setTemplate(`users/fixture-account-a/chatTemplateImports/${migrationId}`)], 'write'))

  expect(response.status).toBe(403)
  expect(mockQuery.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
})
