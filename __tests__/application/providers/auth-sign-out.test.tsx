import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { AuthProvider, useAuth } from '@/src/application/providers/auth.provider'
import { QueryProvider } from '@/src/application/providers/query-provider'

const mockSteps: string[] = []
let mockBundleFails = false
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }))
jest.mock('@/src/application/services/beta-features-sync', () => ({ syncBetaFeaturesForAccount: jest.fn() }))
jest.mock('@/src/application/services/outpatient-prefs-sync', () => ({ syncOutpatientPrefsForAccount: jest.fn() }))
jest.mock('@/src/infrastructure/firebase/firestore-client', () => ({
  db: null, doc: jest.fn(), getDoc: async () => ({ exists: () => true }), setDoc: jest.fn(), onSnapshot: jest.fn(),
}))
jest.mock('@/src/application/stores/ai-config.store', () => ({
  useAiConfigStore: { getState: () => ({ clearAllKeys: () => mockSteps.push('keys') }) },
}))
jest.mock('@/src/shared/utils/crypto.utils', () => ({ clearSessionKey: async () => { mockSteps.push('device-key') } }))
jest.mock('@/src/infrastructure/fhir/client/fhir-client.service', () => ({ clearSmartSession: () => mockSteps.push('smart') }))
jest.mock('@/src/infrastructure/fhir/services/local-bundle.service', () => ({ LocalBundleService: {
  getActiveImportId: () => null,
  clear: async () => { if (mockBundleFails) throw new Error('blocked'); mockSteps.push('records') },
} }))
jest.mock('@/src/infrastructure/cache/encrypted-session-cache', () => ({ purgeAiResultCaches: jest.fn() }))
jest.mock('@/src/shared/utils/reset-on-bundle-change', () => ({ notifyBundleChanged: jest.fn() }))

const originalFetch = globalThis.fetch
const LOCAL = ['keys', 'smart', 'device-key', 'records']

function Account() {
  const { user, loading, signOut } = useAuth()
  return <button onClick={signOut}>{loading ? 'loading' : user ? 'signed in' : 'signed out'}</button>
}

async function signOutWith(logout: () => Promise<unknown>) {
  globalThis.fetch = jest.fn(async (url: string) => {
    if (url !== '/api/auth/logout') return { ok: true, json: async () => ({ user: { uid: 'u', email: 'u@example.test' } }) }
    mockSteps.push('server')
    return logout()
  }) as unknown as typeof fetch
  render(<QueryProvider><AuthProvider><Account /></AuthProvider></QueryProvider>)
  await screen.findByText('signed in')
  await act(async () => { fireEvent.click(screen.getByRole('button')) })
}

beforeEach(() => {
  mockSteps.length = 0
  mockBundleFails = false
  jest.clearAllMocks()
  AbortSignal.timeout ??= () => new AbortController().signal
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { globalThis.fetch = originalFetch; jest.restoreAllMocks() })

it('clears the device before it contacts the server', async () => {
  await signOutWith(async () => ({ ok: true }))
  await waitFor(() => expect(screen.getByRole('button')).toHaveTextContent('signed out'))
  expect(mockSteps).toEqual([...LOCAL, 'server'])
  expect(toast.error).not.toHaveBeenCalled()
})

it.each([
  ['is unreachable', async () => { throw new TypeError('offline') }],
  ['returns an error', async () => ({ ok: false })],
])('still clears the device when the server %s, and says the session may be live', async (_name, logout) => {
  await signOutWith(logout)
  await waitFor(() => expect(screen.getByRole('button')).toHaveTextContent('signed in'))
  expect(mockSteps).toEqual([...LOCAL, 'server'])
  expect(toast.error).toHaveBeenCalledTimes(1)
})

it('ends the server session even when one local step fails', async () => {
  mockBundleFails = true
  await signOutWith(async () => ({ ok: true }))
  await waitFor(() => expect(screen.getByRole('button')).toHaveTextContent('signed out'))
  expect(mockSteps).toEqual(['keys', 'smart', 'device-key', 'server'])
  expect(toast.error).toHaveBeenCalledTimes(1)
})
