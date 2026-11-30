import { encrypt, decrypt, isEncrypted, clearSessionKey } from '@/src/shared/utils/crypto.utils'
import { readDeviceKey } from '@/src/shared/utils/device-storage-key'
import { installDeviceStorageCryptoFixtures } from '../../support/device-storage-crypto'

const jsdomCrypto = globalThis.crypto
installDeviceStorageCryptoFixtures()

describe('crypto.utils', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  describe('encrypt', () => {
    it('should return empty string for empty input', async () => {
      const result = await encrypt('')
      expect(result).toBe('')
    })

    it('should produce ciphertext, not the plaintext', async () => {
      const plaintext = 'test-api-key-12345'
      const encrypted = await encrypt(plaintext)
      expect(encrypted).toBeDefined()
      expect(encrypted).not.toBe(plaintext)
      expect(encrypted).not.toContain(plaintext)
      expect(isEncrypted(encrypted)).toBe(true)
    })

    it('should throw instead of falling back to plaintext when WebCrypto is unavailable', async () => {
      const supportedCrypto = globalThis.crypto
      Object.defineProperty(globalThis, 'crypto', { value: jsdomCrypto, configurable: true })
      try {
        await expect(encrypt('secret-key')).rejects.toBeDefined()
      } finally {
        Object.defineProperty(globalThis, 'crypto', { value: supportedCrypto, configurable: true })
      }
    })
  })

  describe('decrypt', () => {
    it('should return empty string for empty input', async () => {
      const result = await decrypt('')
      expect(result).toBe('')
    })

    it('should round-trip encrypt → decrypt', async () => {
      const plaintext = 'test-key'
      const encrypted = await encrypt(plaintext)
      const decrypted = await decrypt(encrypted)
      expect(decrypted).toBe(plaintext)
    })

    it('should return non-base64 strings as-is', async () => {
      const nonEncrypted = 'plain-text-key'
      const result = await decrypt(nonEncrypted)
      expect(result).toBe(nonEncrypted)
    })
  })

  it('preserves previous ciphertext while replacing the raw password with a nonexportable device key', async () => {
    const seed = 'synthetic-legacy-key'
    const data = 'synthetic-old-credential'
    const encoder = new TextEncoder()
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const material = await crypto.subtle.importKey('raw', encoder.encode(seed), 'PBKDF2', false, ['deriveKey'])
    const legacyKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, legacyKey, encoder.encode(data)))
    localStorage.setItem('__crypto_session_key__', seed)
    const stored = btoa(String.fromCharCode(...salt, ...iv, ...ciphertext))

    await expect(decrypt(stored)).resolves.toBe(data)
    expect(localStorage.getItem('__crypto_session_key__')).toBeNull()
    expect((await readDeviceKey('api-credentials'))?.extractable).toBe(false)
    await expect(decrypt(stored)).resolves.toBe(data)
  })

  it('round-trips credentials saved concurrently with a single persistent device key', async () => {
    const [first, second] = await Promise.all([encrypt('first-test-key'), encrypt('second-test-key')])
    await expect(decrypt(first)).resolves.toBe('first-test-key')
    await expect(decrypt(second)).resolves.toBe('second-test-key')
    expect(localStorage.getItem('__crypto_session_key__')).toBeNull()
  })

  describe('isEncrypted', () => {
    it('should return false for empty string', () => {
      expect(isEncrypted('')).toBe(false)
    })

    it('should return false for short strings', () => {
      expect(isEncrypted('short')).toBe(false)
    })

    it('should return false for non-base64 strings', () => {
      expect(isEncrypted('this-is-not-encrypted!')).toBe(false)
    })

    it('should return true for long base64 strings', () => {
      const longBase64 = 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY3ODkwYWJjZGVmZ2hpamtsbW5vcA=='
      expect(isEncrypted(longBase64)).toBe(true)
    })
  })

  describe('clearSessionKey', () => {
    it('waits for pending key initialization and leaves the template key intact', async () => {
      const { encryptTemplateData } = await import('@/src/shared/utils/template-device-storage')
      await encryptTemplateData('test-backup', ['synthetic-template'])
      const saving = encrypt('pending-key')
      const cleared = clearSessionKey()
      const [ciphertext] = await Promise.all([saving, cleared])
      await expect(readDeviceKey('api-credentials')).resolves.toBeUndefined()
      expect((await readDeviceKey('user-templates'))?.extractable).toBe(false)
      await expect(decrypt(ciphertext)).rejects.toBeDefined()
    })
  })
})
