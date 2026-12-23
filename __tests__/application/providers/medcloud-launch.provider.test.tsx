import { act, render, waitFor } from '@testing-library/react'
import { MedcloudLaunchProvider } from '@/src/application/providers/medcloud-launch.provider'
import { MEDCLOUD_AUTO_LAUNCH_URL } from '@/src/application/launch/medcloud-launch-context'
import { useAiConfigStore } from '@/src/application/stores/ai-config.store'
import { useModelPrefsStore } from '@/src/application/stores/model-prefs.store'
import { useSummaryPrefsStore } from '@/src/application/stores/medical-summary-prefs.store'
import { useSafetyPrefsStore } from '@/src/application/stores/safety-prefs.store'
import { createEmptyOpenAiCompatibleConfig } from '@/src/shared/types/openai-compatible.types'
import { useMedcloudLaunchStore } from '@/src/application/launch/medcloud-launch.store'
import { MEDICAL_SUMMARY_MODEL_ID } from '@/src/core/use-cases/medical-summary/generate-medical-summary.use-case'
import { BUNDLE_CHANGE_SETTLED_EVENT } from '@/src/shared/utils/reset-on-bundle-change'
import { PROGRESSIVE_IMPORT_EVENT, stopProgressiveImport, useProgressiveImportStore } from '@/src/application/stores/progressive-import.store'
import { LocalBundleService } from '@/src/infrastructure/fhir/services/local-bundle.service'

const launchHref = MEDCLOUD_AUTO_LAUNCH_URL
const CREDENTIAL = 'a256gcm.v1.synthetic'

function extensionMessage(
  messageId = 'message-1',
  credential: string | null = null,
  site: 'vghtpe' | null = null,
) {
  const event = new MessageEvent('message', {
    data: {
      source: 'medcloud2-extension',
      type: 'MEDIPRISMA_LAUNCH_CONTEXT',
      version: 1,
      messageId,
      ...(credential ? { credential } : {}),
      ...(site ? { site } : {}),
    },
    origin: 'https://mediprisma.tw',
  })
  Object.defineProperty(event, 'source', { value: window })
  return event
}

function settleImportedBundle() {
  act(() => window.dispatchEvent(new Event(BUNDLE_CHANGE_SETTLED_EVENT)))
}

describe('MedcloudLaunchProvider', () => {
  let postMessage: jest.SpyInstance

  beforeEach(() => {
    postMessage = jest.spyOn(window, 'postMessage').mockImplementation(() => {})
    useAiConfigStore.setState({
      openAiCompatibleProfiles: [],
      openAiCompatible: createEmptyOpenAiCompatibleConfig(),
      credentialsHydrating: false,
    })
    useModelPrefsStore.setState({
      prefs: { chat: 'gemini-2.5-flash-lite', insights: 'gemini-2.5-flash-lite' },
    })
    useSummaryPrefsStore.setState({ modelId: 'gemini-2.5-flash-lite' })
    useSafetyPrefsStore.setState({ modelId: 'gemini-2.5-flash-lite' })
    useMedcloudLaunchStore.getState().clear()
    useProgressiveImportStore.setState({ current: null, pendingRunId: null, stoppedRuns: {} })
  })

  afterEach(() => postMessage.mockRestore())

  it.each([undefined, 'failed', 'privacy-stale'] as const)('settled commit carries pending authorization without a successful receipt (stop=%s)', reason => {
    const active = jest.spyOn(LocalBundleService, 'getActiveImportId').mockReturnValue('cloud-import')
    try {
      useProgressiveImportStore.setState({ current: { runId: 'run-a', importId: 'cloud-import', phase: 'waiting' } })
      render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
      settleImportedBundle()
      useMedcloudLaunchStore.getState().queueSummary({ messageId: 'pending-cloud', modelId: MEDICAL_SUMMARY_MODEL_ID, progressiveRunId: 'run-a', progressiveImportId: 'cloud-import' })
      active.mockReturnValue('visits-import')
      act(() => useProgressiveImportStore.setState({ current: { runId: 'run-a', importId: 'visits-import', phase: 'reports-pending', stage: 'hospital-visits' }, stoppedRuns: reason ? { 'run-a': reason } : {} }))
      settleImportedBundle()
      expect(useMedcloudLaunchStore.getState().pendingSummary).toMatchObject({ messageId: 'pending-cloud', progressiveImportId: reason === 'privacy-stale' ? 'cloud-import' : 'visits-import' })
      useMedcloudLaunchStore.getState().claimSummary('pending-cloud')
      settleImportedBundle()
      expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    } finally { active.mockRestore() }
  })

  it('closes an accepted visits round on transport failure without replaying on status restore', async () => {
    jest.spyOn(LocalBundleService, 'getActiveImportId').mockReturnValue('visits')
    useProgressiveImportStore.setState({ current: { runId: 'run-failed', importId: 'visits', phase: 'reports-pending' } })
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div /></MedcloudLaunchProvider>)
    act(() => stopProgressiveImport('run-failed', 'failed'))
    await waitFor(() => expect(useMedcloudLaunchStore.getState().pendingSummary?.progressiveImportId).toBe('visits'))
    const request = useMedcloudLaunchStore.getState().pendingSummary!
    act(() => useMedcloudLaunchStore.getState().claimSummary(request.messageId))
    act(() => stopProgressiveImport('run-failed', 'failed'))
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
  })
  it('binds queued cloud summaries to the active progressive run and import', () => {
    const active = jest.spyOn(LocalBundleService, 'getActiveImportId').mockReturnValue('cloud-import')
    useProgressiveImportStore.setState({ pendingRunId: 'run-a' })
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
    settleImportedBundle()
    expect(useMedcloudLaunchStore.getState().pendingSummary).toMatchObject({ progressiveRunId: 'run-a', progressiveImportId: 'cloud-import' })
    active.mockRestore()
  })

  it.each(['cancelled', 'patient-changed', 'privacy-stale'] as const)('does not queue a summary when a %s import finishes its accepted save', phase => {
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
    act(() => useProgressiveImportStore.setState({ pendingRunId: 'stopped-run', stoppedRuns: { 'stopped-run': phase } }))
    settleImportedBundle()
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
  })

  it.each(['cancelled', 'patient-changed', 'privacy-stale', 'source-unavailable'] as const)(
    'does not rearm a %s launch on a subsequent manual chart', phase => {
      render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
      act(() => useProgressiveImportStore.setState({ pendingRunId: 'run-a', stoppedRuns: { 'run-a': phase } }))
      settleImportedBundle()
      act(() => useProgressiveImportStore.setState({ current: null, pendingRunId: null, stoppedRuns: {} }))
      settleImportedBundle()
      expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    },
  )

  it('retires a pre-commit stop even without a settled event or a current run', () => {
    const data = jest.spyOn(LocalBundleService, 'hasData').mockReturnValue(false)
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
    act(() => useProgressiveImportStore.setState({ stoppedRuns: { 'run-a': 'cancelled' } }))
    act(() => useProgressiveImportStore.setState({ stoppedRuns: {} }))
    data.mockReturnValue(true)
    settleImportedBundle()
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    data.mockRestore()
  })

  it('keeps a generic delivery failure recoverable for the same run', () => {
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
    act(() => useProgressiveImportStore.setState({ pendingRunId: 'run-a', stoppedRuns: { 'run-a': 'failed' } }))
    settleImportedBundle()
    expect(useMedcloudLaunchStore.getState().pendingSummary).not.toBeNull()
  })

  it.each(['hospital-reports-failed', 'hospital'] as const)('refreshes automatic summaries once for an accepted final %s replacement', stage => {
    const active = jest.spyOn(LocalBundleService, 'getActiveImportId').mockReturnValue('cloud-import')
    useProgressiveImportStore.setState({ current: { runId: 'run-a', importId: 'cloud-import', phase: 'waiting' } })
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
    settleImportedBundle()
    const first = useMedcloudLaunchStore.getState().pendingSummary!
    useMedcloudLaunchStore.getState().claimSummary(first.messageId)
    active.mockReturnValue('updated-import')
    act(() => useProgressiveImportStore.setState({ current: { runId: 'run-a', importId: 'updated-import', phase: 'loaded' } }))
    const receipt = { version: 1, ok: true, stage, runId: 'run-a', requestId: 'updated-request', importId: 'updated-import', stopped: false }
    act(() => window.dispatchEvent(new CustomEvent(PROGRESSIVE_IMPORT_EVENT, { detail: receipt })))
    expect(useMedcloudLaunchStore.getState().pendingSummary).toMatchObject({ messageId: 'updated-request', progressiveRunId: 'run-a', progressiveImportId: 'updated-import' })
    useMedcloudLaunchStore.getState().claimSummary('updated-request')
    act(() => window.dispatchEvent(new CustomEvent(PROGRESSIVE_IMPORT_EVENT, { detail: receipt })))
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    active.mockRestore()
  })

  it.each([{ stage: 'cloud', stopped: false }, { stage: 'hospital-visits', stopped: false }, { stage: 'hospital-empty', stopped: false }, { stage: 'hospital-visits', stopped: true }])('does not requeue a $stage receipt with stopped=$stopped', receipt => {
    const active = jest.spyOn(LocalBundleService, 'getActiveImportId').mockReturnValue('cloud-import')
    render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
    settleImportedBundle()
    useMedcloudLaunchStore.getState().claimSummary(useMedcloudLaunchStore.getState().pendingSummary!.messageId)
    act(() => window.dispatchEvent(new CustomEvent(PROGRESSIVE_IMPORT_EVENT, { detail: { version: 1, ok: true, runId: 'run-a', requestId: 'ignored', importId: 'cloud-import', ...receipt } })))
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    active.mockRestore()
  })

  it('uses the ordinary default model for an external auto launch without installing a connection', async () => {
    useModelPrefsStore.setState({
      prefs: { chat: 'custom-chat', insights: 'custom-insights' },
    })
    useSummaryPrefsStore.setState({ modelId: 'custom-summary' })
    useSafetyPrefsStore.setState({ modelId: 'custom-safety' })
    render(
      <MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )

    await waitFor(() => {
      expect(useMedcloudLaunchStore.getState().runtimeModelId)
        .toBe(MEDICAL_SUMMARY_MODEL_ID)
    })
    expect(useModelPrefsStore.getState().prefs).toEqual({
      chat: 'custom-chat',
      insights: 'custom-insights',
    })
    expect(useSummaryPrefsStore.getState().modelId).toBe('custom-summary')
    expect(useSafetyPrefsStore.getState().modelId).toBe('custom-safety')
    expect(useAiConfigStore.getState().openAiCompatibleProfiles).toHaveLength(0)
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    expect(postMessage).not.toHaveBeenCalled()

    settleImportedBundle()

    await waitFor(() => expect(
      useMedcloudLaunchStore.getState().pendingSummary,
    ).toEqual({
      messageId: expect.any(String),
      modelId: MEDICAL_SUMMARY_MODEL_ID,
    }))
  })

  it('ignores a site context that does not match the route controls', async () => {
    render(
      <MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )

    act(() => window.dispatchEvent(extensionMessage('message-wrong-site', null, 'vghtpe')))
    await act(async () => { await Promise.resolve() })

    expect(useAiConfigStore.getState().openAiCompatibleProfiles).toHaveLength(0)
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('rejects a credential on the external default-model route', async () => {
    render(
      <MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )

    act(() => window.dispatchEvent(extensionMessage(
      'message-secret-on-external-route',
      CREDENTIAL,
      null,
    )))
    await act(async () => { await Promise.resolve() })

    expect(useAiConfigStore.getState().openAiCompatibleProfiles).toHaveLength(0)
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('holds a valid message until credential hydration completes', async () => {
    useAiConfigStore.setState({ credentialsHydrating: true })
    render(
      <MedcloudLaunchProvider launchHref={launchHref}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )

    act(() => window.dispatchEvent(extensionMessage()))
    expect(useAiConfigStore.getState().openAiCompatibleProfiles).toHaveLength(0)
    expect(postMessage).not.toHaveBeenCalled()

    act(() => useAiConfigStore.setState({ credentialsHydrating: false }))
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1))
  })

  it('acknowledges a successful retry without queuing it again', async () => {
    render(
      <MedcloudLaunchProvider launchHref={launchHref}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )

    act(() => window.dispatchEvent(extensionMessage()))
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1))
    settleImportedBundle()
    await waitFor(() => expect(
      useMedcloudLaunchStore.getState().pendingSummary,
    ).not.toBeNull())
    expect(useMedcloudLaunchStore.getState().claimSummary('message-1')).toBe(true)

    act(() => window.dispatchEvent(extensionMessage()))

    expect(postMessage).toHaveBeenCalledTimes(2)
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
  })

  it('clears the queued launch on page exit', async () => {
    render(
      <MedcloudLaunchProvider launchHref={launchHref}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )
    act(() => window.dispatchEvent(extensionMessage()))
    settleImportedBundle()
    await waitFor(() => expect(
      useMedcloudLaunchStore.getState().pendingSummary,
    ).not.toBeNull())

    act(() => window.dispatchEvent(new Event('pagehide')))

    expect(useAiConfigStore.getState().openAiCompatibleProfiles).toHaveLength(0)
    expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
    expect(useMedcloudLaunchStore.getState().runtimeModelId).toBeNull()
    expect(useModelPrefsStore.getState().prefs).toEqual({
      chat: 'gemini-2.5-flash-lite',
      insights: 'gemini-2.5-flash-lite',
    })
    expect(useSummaryPrefsStore.getState().modelId).toBe('gemini-2.5-flash-lite')
    expect(useSafetyPrefsStore.getState().modelId).toBe('gemini-2.5-flash-lite')
  })

  it('ignores messages from a different origin', () => {
    render(
      <MedcloudLaunchProvider launchHref={launchHref}>
        <div>app</div>
      </MedcloudLaunchProvider>,
    )
    const event = extensionMessage()
    Object.defineProperty(event, 'origin', { value: 'https://evil.example' })

    act(() => window.dispatchEvent(event))

    expect(useAiConfigStore.getState().openAiCompatibleProfiles).toHaveLength(0)
    expect(postMessage).not.toHaveBeenCalled()
  })
})


test.each(['hospital-empty', 'cloud-only', 'hospital-visits'])('%s transfers only an unclaimed cloud request to the new import', stage => {
  const active = jest.spyOn(LocalBundleService, 'getActiveImportId').mockReturnValue('cloud-import')
  useProgressiveImportStore.setState({ current: { runId: 'run-a', importId: 'cloud-import', phase: 'waiting' } })
  render(<MedcloudLaunchProvider launchHref={MEDCLOUD_AUTO_LAUNCH_URL}><div>app</div></MedcloudLaunchProvider>)
  act(() => window.dispatchEvent(new Event('mediprisma:bundle-change-settled')))
  useMedcloudLaunchStore.getState().queueSummary({ messageId: 'pending-cloud', modelId: MEDICAL_SUMMARY_MODEL_ID, progressiveRunId: 'run-a', progressiveImportId: 'cloud-import' })
  active.mockReturnValue('empty-import')
  act(() => useProgressiveImportStore.setState({ current: { runId: 'run-a', importId: 'empty-import', phase: 'empty', stage: 'hospital-empty' } }))
  const receipt = { version: 1, ok: true, stage, runId: 'run-a', requestId: 'empty', importId: 'empty-import', stopped: false }
  act(() => window.dispatchEvent(new CustomEvent(PROGRESSIVE_IMPORT_EVENT, { detail: receipt })))
  expect(useMedcloudLaunchStore.getState().pendingSummary).toMatchObject({ messageId: 'pending-cloud', progressiveImportId: 'empty-import' })
  useMedcloudLaunchStore.getState().claimSummary('pending-cloud')
  act(() => window.dispatchEvent(new CustomEvent(PROGRESSIVE_IMPORT_EVENT, { detail: receipt })))
  expect(useMedcloudLaunchStore.getState().pendingSummary).toBeNull()
  active.mockRestore()
})
