// ID Generation Utilities
export function generateId(): string {
  const webCrypto = globalThis.crypto
  if (typeof webCrypto?.randomUUID === 'function') {
    return webCrypto.randomUUID()
  }
  // Plain HTTP can lack randomUUID while still exposing secure random bytes.
  if (typeof webCrypto?.getRandomValues !== 'function') {
    throw new Error('Secure randomness is unavailable')
  }
  const bytes = webCrypto.getRandomValues(new Uint8Array(16))
  const suffix = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${Date.now()}-${suffix}`
}

export function generateShortId(): string {
  return Math.random().toString(36).slice(2, 10)
}
