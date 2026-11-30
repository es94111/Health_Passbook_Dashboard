import { readDeviceKey, storeDeviceKey } from './device-storage-key'

const PREFIX = 'encrypted-template:v1:'
const KEY_NAME = 'user-templates'

export const GUEST_TEMPLATES_STORAGE_KEY = 'medical-chat-templates'
let guestStorageOperation: Promise<void> = Promise.resolve()

export function withGuestTemplateStorage<T>(operation: () => Promise<T>): Promise<T> {
  const pending = guestStorageOperation.then(() => navigator.locks
    ? navigator.locks.request(GUEST_TEMPLATES_STORAGE_KEY, operation)
    : operation())
  guestStorageOperation = pending.then(() => undefined, () => undefined)
  return pending
}

export function waitForGuestTemplateStorageWrites(): Promise<void> {
  return guestStorageOperation
}

export async function encryptTemplateData(storageKey: string, value: unknown): Promise<string> {
  const key = await readDeviceKey(KEY_NAME) ?? await storeDeviceKey(
    KEY_NAME, await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encoder = new TextEncoder()
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(storageKey) },
    key,
    encoder.encode(JSON.stringify(value)),
  )
  const record = new Uint8Array(iv.length + encrypted.byteLength)
  record.set(iv)
  record.set(new Uint8Array(encrypted), iv.length)
  let binary = ''
  for (let offset = 0; offset < record.length; offset += 8192) {
    binary += String.fromCharCode(...record.subarray(offset, offset + 8192))
  }
  return PREFIX + btoa(binary)
}

export function readDeviceTemplateData(storageKey: string, parseLegacy: (raw: string) => unknown = JSON.parse) {
  return readCurrentTemplateData(storageKey, parseLegacy, true)
}

async function readCurrentTemplateData(
  storageKey: string,
  parseLegacy: (raw: string) => unknown,
  canRetry: boolean,
): Promise<{ raw: string; value: unknown } | null> {
  const onChanged = () => {
    if (canRetry) return readCurrentTemplateData(storageKey, parseLegacy, false)
    throw new Error('Template storage changed while reading')
  }
  const raw = localStorage.getItem(storageKey)
  if (!raw) return null
  if (!raw.startsWith(PREFIX)) {
    const value = parseLegacy(raw)
    const encrypted = await encryptTemplateData(storageKey, value)
    // Preserve a newer write from another tab during migration.
    if (localStorage.getItem(storageKey) !== raw) return onChanged()
    localStorage.setItem(storageKey, encrypted)
    return { raw: encrypted, value }
  }

  const key = await readDeviceKey(KEY_NAME)
  if (!key) throw new Error('Template encryption key is unavailable')
  const bytes = Uint8Array.from(atob(raw.slice(PREFIX.length)), (character) => character.charCodeAt(0))
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(storageKey) },
    key,
    bytes.subarray(12),
  )
  if (localStorage.getItem(storageKey) !== raw) return onChanged()
  return { raw, value: JSON.parse(new TextDecoder().decode(plaintext)) }
}
