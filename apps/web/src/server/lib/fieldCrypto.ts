// Field-level encryption for sensitive finance data (P2-03; plan D-06). Used for bank and wallet account numbers.
//
// What it does
//   - encryptField / decryptField   AES-256-GCM through node:crypto. A token looks like  v1:<keyId>:<iv>:<tag>:<ciphertext>
//                                   (base64url parts). <keyId> says which key sealed it, so a key can be rotated.
//   - fingerprintAccountNumber      a keyed hash (HMAC-SHA256) of the normalised number, used only to spot duplicates
//                                   (UQ-21). It cannot be turned back into the number, and without the key it cannot be
//                                   guessed by trying account numbers.
//   - last4 / normalise helpers     what the screens may show.
//
// Keys (environment; see docs/finance-hardening/runbooks/finance-data-key.md)
//   FINANCE_DATA_KEY              32 random bytes, as 64 hex characters or base64. Required to encrypt or decrypt.
//   FINANCE_DATA_KEY_PREVIOUS     optional, comma-separated older keys that may still open old tokens during a rotation.
//   FINANCE_FINGERPRINT_KEY       optional. When absent the fingerprint key is derived from FINANCE_DATA_KEY. Pin it
//                                 BEFORE rotating FINANCE_DATA_KEY, or every stored fingerprint changes (the runbook says how).
//
// A missing or malformed key raises FieldCryptoConfigError. The service turns that into NOT_CONFIGURED, so an account
// number is never stored in the clear as a fallback.
//
// The context string is bound into the encryption as additional authenticated data, so a token sealed for one purpose
// cannot be replayed into another field or row.

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'

const VERSION = 'v1'
const IV_BYTES = 12
const KEY_BYTES = 32

export class FieldCryptoConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FieldCryptoConfigError'
  }
}

export class FieldCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FieldCryptoError'
  }
}

type Env = Record<string, string | undefined>

function parseKey(raw: string, label: string): Buffer {
  const text = raw.trim()
  let key: Buffer
  if (/^[0-9a-fA-F]{64}$/.test(text)) key = Buffer.from(text, 'hex')
  else key = Buffer.from(text, 'base64')
  if (key.length !== KEY_BYTES) {
    throw new FieldCryptoConfigError(`${label} must be ${KEY_BYTES} bytes (64 hex characters or base64)`)
  }
  return key
}

/** First 8 hex characters of sha256(key): names a key without revealing it. */
export function keyIdOf(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 8)
}

interface KeyRing {
  current: { id: string; key: Buffer }
  byId: Map<string, Buffer>
}

function loadKeyRing(env: Env): KeyRing {
  const rawCurrent = env.FINANCE_DATA_KEY
  if (!rawCurrent || !rawCurrent.trim()) {
    throw new FieldCryptoConfigError('FINANCE_DATA_KEY is not set')
  }
  const current = parseKey(rawCurrent, 'FINANCE_DATA_KEY')
  const byId = new Map<string, Buffer>()
  const currentId = keyIdOf(current)
  byId.set(currentId, current)
  const previous = (env.FINANCE_DATA_KEY_PREVIOUS ?? '').split(',').map((part) => part.trim()).filter(Boolean)
  previous.forEach((raw, index) => {
    const key = parseKey(raw, `FINANCE_DATA_KEY_PREVIOUS[${index}]`)
    byId.set(keyIdOf(key), key)
  })
  return { current: { id: currentId, key: current }, byId }
}

const b64 = (buffer: Buffer): string => buffer.toString('base64url')
const unb64 = (text: string): Buffer => Buffer.from(text, 'base64url')

/** True when FINANCE_DATA_KEY is present and well formed. Lets a screen say "not set up" without throwing. */
export function isFieldCryptoConfigured(env: Env = process.env): boolean {
  try {
    loadKeyRing(env)
    return true
  } catch {
    return false
  }
}

/** Seal `plaintext` with the current key. `context` ties the token to its purpose, e.g. "financial_account.number". */
export function encryptField(plaintext: string, context: string, env: Env = process.env): string {
  const { current } = loadKeyRing(env)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', current.key, iv)
  cipher.setAAD(Buffer.from(context, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, current.id, b64(iv), b64(tag), b64(ciphertext)].join(':')
}

/** Open a token. Throws FieldCryptoError if the token is damaged, the context differs, or no known key matches. */
export function decryptField(token: string, context: string, env: Env = process.env): string {
  const parts = token.split(':')
  if (parts.length !== 5 || parts[0] !== VERSION) throw new FieldCryptoError('Unrecognised encrypted value')
  const [, keyId, ivText, tagText, ciphertextText] = parts as [string, string, string, string, string]
  const { byId } = loadKeyRing(env)
  const key = byId.get(keyId)
  if (!key) throw new FieldCryptoError('The key that sealed this value is not available')
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, unb64(ivText))
    decipher.setAAD(Buffer.from(context, 'utf8'))
    decipher.setAuthTag(unb64(tagText))
    return Buffer.concat([decipher.update(unb64(ciphertextText)), decipher.final()]).toString('utf8')
  } catch {
    throw new FieldCryptoError('The encrypted value could not be opened')
  }
}

/** The id of the key that sealed a token, or null if it is not a token. Used to find values still on an old key. */
export function tokenKeyId(token: string): string | null {
  const parts = token.split(':')
  return parts.length === 5 && parts[0] === VERSION ? (parts[1] ?? null) : null
}

/** True when the token was sealed by the current key (false = re-encrypt it during a rotation). */
export function isSealedWithCurrentKey(token: string, env: Env = process.env): boolean {
  return tokenKeyId(token) === loadKeyRing(env).current.id
}

/** Open with whichever known key sealed it and seal again with the current key. */
export function reencryptField(token: string, context: string, env: Env = process.env): string {
  return encryptField(decryptField(token, context, env), context, env)
}

// ── Account numbers ───────────────────────────────────────────────────────────────────────────────

export type AccountNumberKind = 'BANK' | 'MOBILE_MONEY'

/**
 * One spelling per number, so two ways of typing the same account match.
 *   BANK          spaces and hyphens removed, upper-cased.
 *   MOBILE_MONEY  Malawi numbers become +265XXXXXXXXX (0999 123 456, 265999123456 and +265 999 123 456 are one number).
 */
export function normaliseAccountNumber(kind: AccountNumberKind, raw: string): string {
  const text = raw.trim()
  if (kind === 'BANK') return text.replace(/[\s-]+/g, '').toUpperCase()
  const digits = text.replace(/[^\d+]/g, '')
  const bare = digits.replace(/^\+/, '')
  if (/^265\d{9}$/.test(bare)) return `+${bare}`
  if (/^0\d{9}$/.test(bare)) return `+265${bare.slice(1)}`
  if (/^\d{9}$/.test(bare)) return `+265${bare}`
  return digits.startsWith('+') ? digits : `+${bare}`
}

/** Why a number cannot be used, or null. Deliberately loose: banks differ, so only obvious mistakes are refused. */
export function accountNumberProblem(kind: AccountNumberKind, raw: string): string | null {
  const normalised = normaliseAccountNumber(kind, raw)
  if (kind === 'BANK') {
    if (!/^[A-Z0-9]{5,34}$/.test(normalised)) return 'A bank account number has 5 to 34 letters or digits.'
    return null
  }
  if (!/^\+265\d{9}$/.test(normalised)) return 'A mobile money number looks like 0999 123 456 or +265 999 123 456.'
  return null
}

export function last4(kind: AccountNumberKind, raw: string): string {
  return normaliseAccountNumber(kind, raw).replace(/[^A-Z0-9]/g, '').slice(-4)
}

/** What a screen may show: "••••1234". */
export function maskAccountNumber(last4Digits: string | null | undefined): string | null {
  return last4Digits ? `••••${last4Digits}` : null
}

function fingerprintKey(env: Env): Buffer {
  const pinned = env.FINANCE_FINGERPRINT_KEY
  if (pinned && pinned.trim()) return parseKey(pinned, 'FINANCE_FINGERPRINT_KEY')
  const { current } = loadKeyRing(env)
  return Buffer.from(hkdfSync('sha256', current.key, Buffer.alloc(0), 'sms-malawi/finance/fingerprint/v1', KEY_BYTES))
}

/** Keyed hash for duplicate detection (UQ-21): the same bank and number (or the same phone number) always give the same value. */
export function fingerprintAccountNumber(
  kind: AccountNumberKind,
  provider: string | null | undefined,
  rawNumber: string,
  env: Env = process.env,
): string {
  // A bank account number is only unique within its bank. A phone number is one wallet whatever the operator is called.
  const providerPart = kind === 'BANK' ? (provider ?? '').trim().toLowerCase().replace(/\s+/g, ' ') : ''
  const input = `${kind}|${providerPart}|${normaliseAccountNumber(kind, rawNumber)}`
  return createHmac('sha256', fingerprintKey(env)).update(input).digest('hex')
}

export const ACCOUNT_NUMBER_CONTEXT = 'financial_account.number'
