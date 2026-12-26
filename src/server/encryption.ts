import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { resolveSecret } from '@/src/server/ai-self-secrets'

const ALGORITHM = 'aes-256-gcm'
const FORMAT_VERSION = 1
const IV_LENGTH = 12
const TAG_LENGTH = 16

export function isDataKeyConfigured(): boolean {
  return Boolean(process.env.MEDICAL_ARCHIVE_KEY?.trim() || process.env.OPENBAO_MEDICAL_ARCHIVE_KEY_PATH?.trim())
}

/** The server-only key for medical records and saved conversations. */
export async function loadDataKey(): Promise<Buffer> {
  const openBaoPath = process.env.OPENBAO_MEDICAL_ARCHIVE_KEY_PATH?.trim()
  const hex = openBaoPath
    ? await resolveSecret(openBaoPath, 'MEDICAL_ARCHIVE_KEY')
    : process.env.MEDICAL_ARCHIVE_KEY?.trim()
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error('Data encryption key is not configured')
  return Buffer.from(hex, 'hex')
}

/** `context` is authenticated, so ciphertext cannot be moved to another record or field. */
function associatedData(context: readonly string[]): Buffer {
  const [purpose, ...rest] = context
  return Buffer.from(JSON.stringify([purpose, FORMAT_VERSION, ...rest]))
}

export function seal(key: Buffer, context: readonly string[], data: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH })
  cipher.setAAD(associatedData(context))
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()])
  return Buffer.concat([Buffer.from([FORMAT_VERSION]), iv, cipher.getAuthTag(), ciphertext])
}

export function unseal(key: Buffer, context: readonly string[], encrypted: Buffer): Buffer {
  const tagStart = 1 + IV_LENGTH
  const payloadStart = tagStart + TAG_LENGTH
  if (encrypted.length <= payloadStart || encrypted[0] !== FORMAT_VERSION) throw new Error('Invalid encrypted data')
  const decipher = createDecipheriv(ALGORITHM, key, encrypted.subarray(1, tagStart), { authTagLength: TAG_LENGTH })
  decipher.setAAD(associatedData(context))
  decipher.setAuthTag(encrypted.subarray(tagStart, payloadStart))
  return Buffer.concat([decipher.update(encrypted.subarray(payloadStart)), decipher.final()])
}
