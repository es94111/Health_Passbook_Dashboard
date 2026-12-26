// One classifier for why an AI call ended, shared by every AI surface so the
// same failure is labelled the same way in the local execution log.
//
// The distinctions that matter operationally: a user pressing stop is NOT a
// failure; a context overflow and an exhausted quota are actionable in totally
// different ways; a timeout is the "model stopped responding" case the idle
// watchdog exists for.
'use client'

import { AiError, AiErrorCode, isQuotaExceededError, isProviderContextWindowExceededError } from '@/src/core/errors'
import { isContextOverflowError } from '@/src/shared/utils/context-budget'

export type AiOutcome = 'ok' | 'error' | 'timeout' | 'aborted' | 'context_overflow' | 'quota' | 'parse_failed'

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof AiError && error.code === AiErrorCode.TIMEOUT) return true
  if (!(error instanceof Error)) return false
  // StreamIdleTimeoutError (the stream watchdog) and
  // ReportInterpretationTimeoutError (the total deadline) both end in
  // "TimeoutError" and say "timed out"; provider SDKs vary, so test both.
  if (/TimeoutError$/.test(error.name)) return true
  return /timed out|timeout/i.test(error.message)
}

/**
 * Order matters: an abort wins over everything (a timeout-driven abort throws
 * the timeout error itself, so it is not misread here), and the two specific,
 * actionable provider rejections are tested before the generic timeout text.
 */
export function classifyAiOutcome(error: unknown): Exclude<AiOutcome, 'ok'> {
  if (isAbortError(error)) return 'aborted'
  if (isContextOverflowError(error) || isProviderContextWindowExceededError(error)) {
    return 'context_overflow'
  }
  if (isQuotaExceededError(error)) return 'quota'
  if (isTimeoutError(error)) return 'timeout'
  return 'error'
}

/** Monotonic where available; `Date.now()` keeps SSR/jsdom callers working. */
export function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}
