// Why parts of the 北榮 capture in the active Bundle are missing, read from the
// bounded tags 北榮懷爾抓抓 writes (雲端懷爾抓抓 keeps them). Scoped to this tab's
// active Bundle like the extension version; no clinical content is retained.
const COMPLETENESS_SYSTEM = 'https://github.com/voho0000/EHR-FHIR-BRIDGE/CodeSystem/capture-completeness'

const FAILURE_SYSTEM = 'https://github.com/voho0000/EHR-FHIR-BRIDGE/CodeSystem/capture-failure'
const CATEGORIES = [
  'patient', 'allergies', 'vitals', 'conditions', 'encounters', 'orders', 'admissions', 'emergency',
  'operations', 'medications', 'reports', 'discharge_summaries', 'implants', 'chemotherapy', 'careplans', 'other',
] as const
const KINDS = [
  'timeout', 'his_busy', 'http_error', 'parse_failed', 'login_or_network', 'login_expired', 'network', 'unknown',
] as const

type Tag = { system?: unknown; code?: unknown; display?: unknown }
export interface HospitalCaptureFailure {
  category: typeof CATEGORIES[number]
  kind: typeof KINDS[number]
  count: number
  status?: number
}

/** category:kind[:HTTP status], with the count as the display. Anything else is ignored. */
function failureFromTag(tag: Tag): HospitalCaptureFailure | null {
  if (tag.system !== FAILURE_SYSTEM || typeof tag.code !== 'string' || typeof tag.display !== 'string') return null
  const [rawCategory, rawKind, status, extra] = tag.code.split(':')
  const category = CATEGORIES.find(value => value === rawCategory)
  const kind = KINDS.find(value => value === rawKind)
  if (extra !== undefined || !category || !kind || !/^[1-9]\d{0,4}$/.test(tag.display)) return null
  const count = Number(tag.display)
  if (status === undefined) return { category, kind, count }
  return /^[1-5]\d\d$/.test(status) ? { category, kind, status: Number(status), count } : null
}

export interface LocalBundleCapture {
  failures: HospitalCaptureFailure[]
  /** 北榮懷爾抓抓 marked the capture partial but gave no structured reason (older versions). */
  incompleteWithoutReason: boolean
}

let active: LocalBundleCapture | null = null
const listeners = new Set<() => void>()

export function rememberLocalBundleCapture(bundle: unknown): void {
  const raw = (bundle as { meta?: { tag?: unknown } } | null)?.meta?.tag
  const tags: Tag[] = Array.isArray(raw) ? raw.filter((t: unknown): t is Tag => !!t && typeof t === 'object') : []
  const failures = tags.map(failureFromTag).filter(f => f !== null).slice(0, 40)
  const partial = tags.some(t => t.system === COMPLETENESS_SYSTEM && t.code === 'partial')
  const next = failures.length || partial ? { failures, incompleteWithoutReason: !failures.length } : null
  if (JSON.stringify(next) === JSON.stringify(active)) return
  active = next
  for (const listener of listeners) listener()
}

export function readLocalBundleCapture(): LocalBundleCapture | null { return active }

export function subscribeLocalBundleCapture(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
