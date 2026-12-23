'use client'

import { ReactNode, useCallback, useEffect, useMemo, useRef } from 'react'
import {
  isMedcloudAutoLaunchUrl,
  MEDCLOUD_LAUNCH_CONTEXT_ACK_TYPE,
  parseMedcloudLaunchContext,
  type MedcloudLaunchContext,
} from '@/src/application/launch/medcloud-launch-context'
import { useMedcloudLaunchStore } from '@/src/application/launch/medcloud-launch.store'
import { useAiConfigStore } from '@/src/application/stores/ai-config.store'
import { MEDICAL_SUMMARY_MODEL_ID } from '@/src/core/use-cases/medical-summary/generate-medical-summary.use-case'
import { BUNDLE_CHANGE_SETTLED_EVENT } from '@/src/shared/utils/reset-on-bundle-change'
import { PROGRESSIVE_IMPORT_EVENT, isProgressiveAutoSummaryBlocked, isProgressiveSummaryRequestCurrent, useProgressiveImportStore } from '@/src/application/stores/progressive-import.store'
import { LocalBundleService } from '@/src/infrastructure/fhir/services/local-bundle.service'

interface MedcloudLaunchProviderProps {
  children: ReactNode
  /** Test seam only; production always reads the current page URL. */
  launchHref?: string
}

const MAX_PROCESSED_MESSAGE_IDS = 32

export function MedcloudLaunchProvider({
  children,
  launchHref,
}: MedcloudLaunchProviderProps) {
  const credentialsHydrating = useAiConfigStore((state) => state.credentialsHydrating)
  const pendingContextRef = useRef<MedcloudLaunchContext | null>(null)
  const processedMessageIdsRef = useRef(new Set<string>())
  const bundleSettledRef = useRef(false)
  const launchSummaryModelIdRef = useRef<string | null>(null)
  const launchMessageIdRef = useRef<string | null>(null)
  const autoSummaryQueuedRef = useRef(false)
  const autoLaunchStoppedRef = useRef(false)
  const lastSupplementImportRef = useRef<string | null>(null)
  const resolvedLaunchHref = launchHref ?? (
    typeof window === 'undefined' ? '' : window.location.href
  )
  const launchOrigin = useMemo(
    () => (isMedcloudAutoLaunchUrl(resolvedLaunchHref) ? new URL(resolvedLaunchHref).origin : null),
    [resolvedLaunchHref],
  )

  // A terminal launch must never migrate onto a later manual/demo chart, even
  // if the stop arrives before the first snapshot or before its credential.
  const retireStoppedAutoLaunch = useCallback(() => {
    const { stoppedRuns } = useProgressiveImportStore.getState()
    if (isProgressiveAutoSummaryBlocked()
      || (!LocalBundleService.hasData() && Object.values(stoppedRuns).some(reason => reason !== 'failed'))) {
      autoLaunchStoppedRef.current = true
      autoSummaryQueuedRef.current = true
      const messageId = launchMessageIdRef.current
      if (messageId) useMedcloudLaunchStore.getState().claimSummary(messageId)
      launchMessageIdRef.current = null
    }
    return autoLaunchStoppedRef.current
  }, [])

  const queueAutoSummaryIfReady = useCallback(() => {
    const modelId = launchSummaryModelIdRef.current
    if (
      !launchOrigin ||
      retireStoppedAutoLaunch() ||
      !bundleSettledRef.current ||
      !modelId ||
      autoSummaryQueuedRef.current
    ) return
    const messageId = launchMessageIdRef.current ?? (
      globalThis.crypto?.randomUUID?.() ?? `medcloud-auto-${Date.now()}`
    )
    launchMessageIdRef.current = messageId
    autoSummaryQueuedRef.current = true
    const progressive = useProgressiveImportStore.getState()
    const runId = progressive.pendingRunId ?? progressive.current?.runId
    const importId = LocalBundleService.getActiveImportId()
    useMedcloudLaunchStore.getState().queueSummary({ messageId, modelId,
      ...(runId && importId ? { progressiveRunId: runId, progressiveImportId: importId } : {}),
    })
  }, [launchOrigin, retireStoppedAutoLaunch])

  // This route may receive no launch-context message. Its URL selects the
  // ordinary defaults, while the import-settled event below is the only signal
  // allowed to queue a summary for the newly published Bundle.
  useEffect(() => {
    if (credentialsHydrating || !launchOrigin) return
    useMedcloudLaunchStore.getState().setRuntimeModelId(MEDICAL_SUMMARY_MODEL_ID)
    launchSummaryModelIdRef.current = MEDICAL_SUMMARY_MODEL_ID
    queueAutoSummaryIfReady()
  }, [credentialsHydrating, launchOrigin, queueAutoSummaryIfReady])

  useEffect(() => {
    if (!launchOrigin || typeof window === 'undefined') return
    retireStoppedAutoLaunch()
    const unsubscribe = useProgressiveImportStore.subscribe((state, previous) => {
      retireStoppedAutoLaunch()
      const current = state.current
      // A transport failure after accepted visits also closes that round.
      // Restoring a status on reload is not authorization to run again.
      if (current && previous.current?.runId === current.runId
        && previous.current.phase !== current.phase
        && previous.current.importId === current.importId
        && ['reports-failed', 'update-failed'].includes(current.phase)
        && ['reports-pending', 'reports-pending-partial'].includes(previous.current.phase)
        && current.importId === LocalBundleService.getActiveImportId()
        && current.importId !== lastSupplementImportRef.current) {
        lastSupplementImportRef.current = current.importId
        launchMessageIdRef.current = `final-${current.importId}`
        autoSummaryQueuedRef.current = false
        bundleSettledRef.current = true
        queueAutoSummaryIfReady()
      }
    })
    const handleBundleSettled = () => {
      // A committed supplement may settle even when its receipt is stopped or
      // refresh rejects. Carry existing authorization; never create another.
      const current = useProgressiveImportStore.getState().current
      const pending = useMedcloudLaunchStore.getState().pendingSummary
      if (current && pending?.progressiveRunId === current.runId
        && pending.progressiveImportId !== current.importId
        && isProgressiveSummaryRequestCurrent({ ...pending, progressiveImportId: current.importId }, LocalBundleService.getActiveImportId())) {
        useMedcloudLaunchStore.getState().queueSummary({ ...pending, progressiveImportId: current.importId })
      }
      bundleSettledRef.current = true
      queueAutoSummaryIfReady()
    }
    window.addEventListener(BUNDLE_CHANGE_SETTLED_EVENT, handleBundleSettled)
    const handleSupplement = (event: Event) => {
      const detail = (event as CustomEvent).detail
      // An empty supplement changes storage ownership without authorizing a
      // second generation. Carry only an unclaimed cloud request forward.
      if (detail?.version === 1 && detail.ok && !detail.stopped && ['hospital-empty', 'cloud-only', 'hospital-visits'].includes(detail.stage)
        && detail.importId === LocalBundleService.getActiveImportId()) {
        const current = useProgressiveImportStore.getState().current
        const pending = useMedcloudLaunchStore.getState().pendingSummary
        if (current && current.importId === detail.importId && pending?.progressiveRunId === current.runId) {
          useMedcloudLaunchStore.getState().queueSummary({ ...pending, progressiveImportId: detail.importId })
        }
        return
      }
      if (detail?.version !== 1 || !detail.ok || detail.stopped
        || !['hospital', 'hospital-reports-failed'].includes(detail.stage)
        || detail.importId !== LocalBundleService.getActiveImportId()
        || detail.importId === lastSupplementImportRef.current) return
      lastSupplementImportRef.current = detail.importId
      launchMessageIdRef.current = detail.requestId
      autoSummaryQueuedRef.current = false
      bundleSettledRef.current = true
      queueAutoSummaryIfReady()
    }
    window.addEventListener(PROGRESSIVE_IMPORT_EVENT, handleSupplement)
    return () => {
      unsubscribe()
      window.removeEventListener(BUNDLE_CHANGE_SETTLED_EVENT, handleBundleSettled)
      window.removeEventListener(PROGRESSIVE_IMPORT_EVENT, handleSupplement)
    }
  }, [launchOrigin, queueAutoSummaryIfReady, retireStoppedAutoLaunch])

  const acknowledge = useCallback((messageId: string) => {
    if (!launchOrigin || typeof window === 'undefined') return
    window.postMessage({
      source: 'mediprisma',
      type: MEDCLOUD_LAUNCH_CONTEXT_ACK_TYPE,
      version: 1,
      messageId,
    }, launchOrigin)
  }, [launchOrigin])

  const activate = useCallback((context: MedcloudLaunchContext) => {
    if (processedMessageIdsRef.current.has(context.messageId)) {
      acknowledge(context.messageId)
      return
    }
    useMedcloudLaunchStore.getState().setRuntimeModelId(MEDICAL_SUMMARY_MODEL_ID)
    launchSummaryModelIdRef.current = MEDICAL_SUMMARY_MODEL_ID
    launchMessageIdRef.current = context.messageId
    queueAutoSummaryIfReady()

    const processed = processedMessageIdsRef.current
    processed.add(context.messageId)
    while (processed.size > MAX_PROCESSED_MESSAGE_IDS) {
      const oldest = processed.values().next().value as string | undefined
      if (!oldest) break
      processed.delete(oldest)
    }
    acknowledge(context.messageId)
  }, [acknowledge, queueAutoSummaryIfReady])

  useEffect(() => {
    if (!launchOrigin || typeof window === 'undefined') return

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (
        event.source !== window ||
        event.origin !== launchOrigin
      ) return
      const context = parseMedcloudLaunchContext(event.data)
      if (!context) return
      if (processedMessageIdsRef.current.has(context.messageId)) {
        acknowledge(context.messageId)
        return
      }
      if (credentialsHydrating) {
        pendingContextRef.current = context
        return
      }
      activate(context)
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [acknowledge, activate, credentialsHydrating, launchOrigin])

  useEffect(() => {
    if (credentialsHydrating || !launchOrigin) return
    const pending = pendingContextRef.current
    if (!pending) return
    pendingContextRef.current = null
    activate(pending)
  }, [activate, credentialsHydrating, launchOrigin])

  useEffect(() => {
    if (!launchOrigin) return
    const processedMessageIds = processedMessageIdsRef.current
    const clearSensitiveLaunchState = () => {
      lastSupplementImportRef.current = null
      bundleSettledRef.current = false
      launchSummaryModelIdRef.current = null
      launchMessageIdRef.current = null
      autoSummaryQueuedRef.current = false
      pendingContextRef.current = null
      processedMessageIds.clear()
      useMedcloudLaunchStore.getState().clear()
    }
    window.addEventListener('pagehide', clearSensitiveLaunchState)
    return () => {
      window.removeEventListener('pagehide', clearSensitiveLaunchState)
      clearSensitiveLaunchState()
    }
  }, [launchOrigin])

  return children
}
