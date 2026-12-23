/** @jest-environment node */
const mockClaims = jest.fn()
jest.mock('oauth4webapi', () => ({
  discoveryRequest: jest.fn(async () => ({})),
  processDiscoveryResponse: jest.fn(async () => ({ token_endpoint: 'https://accounts.example/token' })),
  validateAuthResponse: jest.fn(), ClientSecretPost: jest.fn(),
  authorizationCodeGrantRequest: jest.fn(), processAuthorizationCodeResponse: jest.fn(async () => ({})),
  getValidatedIdTokenClaims: () => mockClaims(),
}))
const mockQuery = jest.fn(async () => ({ rows: [] }))
jest.mock('@/src/server/database', () => ({
  ensureDatabaseSchema: jest.fn(async () => {}),
  getDatabasePool: jest.fn(async () => ({ connect: async () => ({ query: mockQuery, release: jest.fn() }) })),
}))

import { completeGoogleOAuth } from '@/src/server/auth'

const env = { ...process.env }
beforeEach(() => {
  mockQuery.mockClear()
  process.env = { ...env, APP_BASE_URL: 'https://app.example.test', APP_OWNER_EMAIL: 'Owner@example.test', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
})
afterEach(() => { process.env = env })

const signIn = (email: string) => {
  mockClaims.mockReturnValue({ sub: 'google-uid', email, email_verified: true })
  const transaction = Buffer.from(JSON.stringify({ state: 's', nonce: 'n', codeVerifier: 'v', redirectUri: 'r' })).toString('base64url')
  return completeGoogleOAuth(new Request('https://app.example.test/api/auth/google/callback?code=c', {
    headers: { cookie: `__Host-mediprisma.oauth=${transaction}` },
  }))
}

it('creates a session for the owner only', async () => {
  const allowed = await signIn('owner@example.test')
  expect(allowed.headers.get('set-cookie')).toContain('__Host-mediprisma.session=')

  mockQuery.mockClear()
  const refused = await signIn('someone@example.test')
  expect(refused.headers.get('location')).toContain('auth_error=')
  expect(refused.headers.get('set-cookie')).not.toContain('mediprisma.session=')
  expect(mockQuery).not.toHaveBeenCalled()
})

it('refuses everyone when the owner is not configured', async () => {
  delete process.env.APP_OWNER_EMAIL
  expect((await signIn('owner@example.test')).headers.get('location')).toContain('auth_error=')
  expect(mockQuery).not.toHaveBeenCalled()
})
