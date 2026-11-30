import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import SmartCallbackPage from '@/app/smart/callback/page'
import SmartLaunchPage from '@/app/smart/launch/page'

const mockAuthorize = jest.fn()
const mockReady = jest.fn()
const mockRouter = { replace: jest.fn() }
let mockBrowserLoadError: Error | undefined

jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }))
jest.mock('fhirclient/browser', () => ({
  __esModule: true,
  get default() {
    if (mockBrowserLoadError) throw mockBrowserLoadError
    return { oauth2: { authorize: mockAuthorize, ready: mockReady } }
  },
}))

beforeEach(() => {
  mockAuthorize.mockReset()
  mockReady.mockReset()
  mockRouter.replace.mockReset()
  mockBrowserLoadError = undefined
})

afterEach(() => window.history.replaceState(null, '', '/'))

it('shows a confirmation before connecting to an unlisted SMART issuer and displays a launch failure', async () => {
  const issuer = 'https://synthetic-fhir.example'
  window.history.replaceState(null, '', '/smart/launch?iss=' + encodeURIComponent(issuer))
  mockAuthorize.mockRejectedValue(new Error('Invalid SMART client ID'))

  render(<SmartLaunchPage />)
  const confirm = await screen.findByRole('button', { name: /Continue/ })
  expect(mockAuthorize).not.toHaveBeenCalled()

  fireEvent.click(confirm)
  expect(await screen.findByRole('heading', { name: /SMART launch blocked/ })).toBeInTheDocument()
  expect(screen.getByText('Invalid SMART client ID')).toBeInTheDocument()
  expect(mockAuthorize).toHaveBeenCalledTimes(1)
})

it('shows a home link when the SMART callback cannot load the browser library', async () => {
  mockBrowserLoadError = new Error('Failed to load SMART browser module')
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    render(<SmartCallbackPage />)
    expect(await screen.findByRole('heading', { name: /SMART sign-in failed/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Home/ })).toHaveAttribute('href', '/')
    expect(mockRouter.replace).not.toHaveBeenCalled()
  } finally {
    consoleError.mockRestore()
  }
})

it('completes a successful SMART callback and returns to the app', async () => {
  mockReady.mockResolvedValue(undefined)

  render(<SmartCallbackPage />)

  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'))
  expect(mockReady).toHaveBeenCalledTimes(1)
})
