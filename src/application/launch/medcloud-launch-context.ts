export const MEDCLOUD_LAUNCH_CONTEXT_SOURCE = 'medcloud2-extension'
export const MEDCLOUD_LAUNCH_CONTEXT_TYPE = 'MEDIPRISMA_LAUNCH_CONTEXT'
export const MEDCLOUD_LAUNCH_CONTEXT_ACK_TYPE = 'MEDIPRISMA_LAUNCH_CONTEXT_ACK'

export const MEDIPRISMA_PRODUCTION_ORIGIN = 'https://mediprisma.tw'
export const MEDCLOUD_AUTO_LAUNCH_URL =
  'https://mediprisma.tw/app/?medcloud2=auto'

const MAX_MESSAGE_ID_LENGTH = 128
// Any top-level workspace starting with "app" (/app/, /app-staging/, ...), as the 雲端病歷 extension accepts.
const MEDIPRISMA_APP_PATH = /^\/app[a-z0-9-]*\/$/

export interface MedcloudLaunchContext {
  messageId: string
}

/** The unattended `medcloud2=auto` hand-off. Fail-closed: any other or repeated
 * parameter invalidates the whole launch URL rather than being dropped. */
export function isMedcloudAutoLaunchUrl(value: string | URL): boolean {
  try {
    const url = value instanceof URL ? value : new URL(value)
    return url.origin === MEDIPRISMA_PRODUCTION_ORIGIN
      && MEDIPRISMA_APP_PATH.test(url.pathname)
      && url.hash === ''
      && [...url.searchParams.keys()].length === 1
      && url.searchParams.get('medcloud2') === 'auto'
  } catch {
    return false
  }
}

export function parseMedcloudLaunchContext(value: unknown): MedcloudLaunchContext | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Record<string, unknown>
  if (
    candidate.source !== MEDCLOUD_LAUNCH_CONTEXT_SOURCE ||
    candidate.type !== MEDCLOUD_LAUNCH_CONTEXT_TYPE ||
    candidate.version !== 1 ||
    typeof candidate.messageId !== 'string' ||
    candidate.messageId.length < 1 ||
    candidate.messageId.length > MAX_MESSAGE_ID_LENGTH ||
    // A hospital launch carries a site and a credential; neither is accepted.
    candidate.site !== undefined ||
    candidate.credential !== undefined
  ) return null
  return { messageId: candidate.messageId }
}
