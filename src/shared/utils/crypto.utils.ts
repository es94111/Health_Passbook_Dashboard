// Encrypt API credentials with a nonextractable, origin-local WebCrypto key.
// Executing same-origin JavaScript can still use the key to decrypt; this protects
// a copy of Web Storage and removes the previously stored raw password.
import { readDeviceKey, removeDeviceKey, storeDeviceKey } from './device-storage-key'

const LEGACY_KEY = '__crypto_session_key__'
const KEY_NAME = 'api-credentials'

const ENCRYPTION_ALGORITHM = 'AES-GCM'
const KEY_LENGTH = 256
const IV_LENGTH = 12

/**
 * Generate a cryptographic key from a password
 * Uses PBKDF2 to derive a key from the user's session
 */
async function deriveKey(baseKey: CryptoKey, salt: BufferSource): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt,
      iterations: 100000,
      hash: 'SHA-256'
    } as Pbkdf2Params,
    baseKey,
    { name: ENCRYPTION_ALGORITHM, length: KEY_LENGTH },
    false,
    ['encrypt', 'decrypt']
  )
}

async function readOrCreateCredentialKey(): Promise<CryptoKey> {
  const legacy = localStorage.getItem(LEGACY_KEY)
  const existing = await readDeviceKey(KEY_NAME)
  if (existing) {
    if (legacy && localStorage.getItem(LEGACY_KEY) === legacy) localStorage.removeItem(LEGACY_KEY)
    return existing
  }

  // Import the old PBKDF2 seed unchanged so all previous ciphertext still works.
  const seed = legacy ? new TextEncoder().encode(legacy) : crypto.getRandomValues(new Uint8Array(32))
  const candidate = await crypto.subtle.importKey('raw', seed, 'PBKDF2', false, ['deriveKey'])
  const key = await storeDeviceKey(KEY_NAME, candidate)
  if (legacy && localStorage.getItem(LEGACY_KEY) === legacy) localStorage.removeItem(LEGACY_KEY)
  return key
}

let keyOperation: Promise<void> = Promise.resolve()

function withCredentialKey<T>(operation: () => Promise<T>): Promise<T> {
  const pending = keyOperation.then(operation)
  keyOperation = pending.then(() => undefined, () => undefined)
  return pending
}

async function getCredentialKey(): Promise<CryptoKey> {
  try {
    return await withCredentialKey(readOrCreateCredentialKey)
  } catch (cause) {
    const error = new Error('Credential device key is unavailable', { cause })
    error.name = 'CredentialDeviceKeyUnavailableError'
    throw error
  }
}

/**
 * Encrypt a string value
 * Returns base64-encoded encrypted data with salt and IV
 */
export async function encrypt(plaintext: string): Promise<string> {
  if (!plaintext) return plaintext
  if (typeof window === 'undefined') throw new Error('Credential encryption requires a browser')
  
  try {
    const encoder = new TextEncoder()
    const data = encoder.encode(plaintext)
    
    // Generate random salt and IV
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH))
    
    // Derive encryption key
    const key = await deriveKey(await getCredentialKey(), salt)
    
    // Encrypt the data
    const encryptedData = await crypto.subtle.encrypt(
      { name: ENCRYPTION_ALGORITHM, iv },
      key,
      data
    )
    
    // Combine salt + IV + encrypted data
    const combined = new Uint8Array(salt.length + iv.length + encryptedData.byteLength)
    combined.set(salt, 0)
    combined.set(iv, salt.length)
    combined.set(new Uint8Array(encryptedData), salt.length + iv.length)
    
    return btoa(String.fromCharCode(...combined))
  } catch (error) {
    // Never fall back to storing the plaintext — callers catch and skip the save
    console.error('Encryption failed:', error)
    throw error
  }
}

/**
 * Decrypt an encrypted string
 * Expects base64-encoded data with salt and IV
 */
export async function decrypt(encryptedText: string): Promise<string> {
  if (typeof window === 'undefined' || !encryptedText) return encryptedText
  
  try {
    // Check if this looks like encrypted data (base64)
    if (!/^[A-Za-z0-9+/=]+$/.test(encryptedText)) {
      // Not encrypted, return as-is (for backward compatibility)
      return encryptedText
    }
    
    // Decode from base64
    const combined = Uint8Array.from(atob(encryptedText), c => c.charCodeAt(0))
    
    // Validate minimum length (salt + IV + some data)
    const minLength = 16 + IV_LENGTH + 1
    if (combined.length < minLength) {
      throw new Error('Encrypted data too short')
    }
    
    // Extract salt, IV, and encrypted data
    const salt = combined.slice(0, 16)
    const iv = combined.slice(16, 16 + IV_LENGTH)
    const encryptedData = combined.slice(16 + IV_LENGTH)
    
    // Derive decryption key
    const key = await deriveKey(await getCredentialKey(), salt)
    
    // Decrypt the data
    const decryptedData = await crypto.subtle.decrypt(
      { name: ENCRYPTION_ALGORITHM, iv },
      key,
      encryptedData
    )
    
    // Convert back to string
    const decoder = new TextDecoder()
    return decoder.decode(decryptedData)
  } catch (error) {
    // Decryption failed - this is expected when session key changes
    // Throw error so caller can handle (e.g., clear corrupted keys)
    throw error
  }
}

/**
 * Check if a string is encrypted
 */
export function isEncrypted(value: string): boolean {
  if (!value) return false
  // Check if it's base64 and has minimum length for encrypted data
  return /^[A-Za-z0-9+/=]+$/.test(value) && value.length > 40
}

/** Reset only credential material after the caller invalidates in-flight credential writes. */
export function clearSessionKey(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  return withCredentialKey(async () => {
    try {
      localStorage.removeItem(LEGACY_KEY)
    } finally {
      await removeDeviceKey(KEY_NAME)
    }
  })
}
