/**
 * fieldCrypto.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-03.
 *
 * Proves the encryption helper behind stored account numbers: it round-trips, it never leaves the number readable in the
 * token, a wrong key or a changed context cannot open it, rotation works through FINANCE_DATA_KEY_PREVIOUS, and the
 * duplicate-detection fingerprint is stable, keyed, and blind to the way a number is typed.
 */
import { describe, it, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import {
  ACCOUNT_NUMBER_CONTEXT,
  FieldCryptoConfigError,
  FieldCryptoError,
  accountNumberProblem,
  decryptField,
  encryptField,
  fingerprintAccountNumber,
  isFieldCryptoConfigured,
  isSealedWithCurrentKey,
  keyIdOf,
  last4,
  maskAccountNumber,
  normaliseAccountNumber,
  reencryptField,
  tokenKeyId,
} from '../fieldCrypto'

const keyA = randomBytes(32).toString('hex')
const keyB = randomBytes(32).toString('base64')
const envA = { FINANCE_DATA_KEY: keyA }
const envB = { FINANCE_DATA_KEY: keyB }

describe('encryptField / decryptField', () => {
  it('round-trips and does not leave the value readable in the token', () => {
    const token = encryptField('1002345678', ACCOUNT_NUMBER_CONTEXT, envA)
    expect(token.startsWith('v1:')).toBe(true)
    expect(token).not.toContain('1002345678')
    expect(decryptField(token, ACCOUNT_NUMBER_CONTEXT, envA)).toBe('1002345678')
  })

  it('gives a different token each time (fresh IV)', () => {
    expect(encryptField('same', 'ctx', envA)).not.toBe(encryptField('same', 'ctx', envA))
  })

  it('cannot be opened with another key', () => {
    const token = encryptField('1002345678', 'ctx', envA)
    expect(() => decryptField(token, 'ctx', envB)).toThrow(FieldCryptoError)
  })

  it('cannot be opened for a different context (a token cannot be moved to another field)', () => {
    const token = encryptField('1002345678', 'financial_account.number', envA)
    expect(() => decryptField(token, 'something.else', envA)).toThrow(FieldCryptoError)
  })

  it('refuses a damaged token', () => {
    const token = encryptField('1002345678', 'ctx', envA)
    const parts = token.split(':')
    const body = parts[4] ?? ''
    parts[4] = body.slice(0, -2) + (body.endsWith('AA') ? 'BB' : 'AA')
    expect(() => decryptField(parts.join(':'), 'ctx', envA)).toThrow(FieldCryptoError)
    expect(() => decryptField('not-a-token', 'ctx', envA)).toThrow(FieldCryptoError)
  })

  it('needs a key: a missing or malformed key is a configuration error, never a silent plain-text fallback', () => {
    expect(() => encryptField('x', 'ctx', {})).toThrow(FieldCryptoConfigError)
    expect(() => encryptField('x', 'ctx', { FINANCE_DATA_KEY: 'short' })).toThrow(FieldCryptoConfigError)
    expect(isFieldCryptoConfigured({})).toBe(false)
    expect(isFieldCryptoConfigured({ FINANCE_DATA_KEY: 'short' })).toBe(false)
    expect(isFieldCryptoConfigured(envA)).toBe(true)
    expect(isFieldCryptoConfigured(envB)).toBe(true)
  })
})

describe('rotation', () => {
  it('opens old tokens through FINANCE_DATA_KEY_PREVIOUS and re-seals them with the new key', () => {
    const old = encryptField('1002345678', 'ctx', envA)
    const rotated = { FINANCE_DATA_KEY: keyB, FINANCE_DATA_KEY_PREVIOUS: keyA }
    expect(decryptField(old, 'ctx', rotated)).toBe('1002345678')
    expect(isSealedWithCurrentKey(old, rotated)).toBe(false)
    const fresh = reencryptField(old, 'ctx', rotated)
    expect(isSealedWithCurrentKey(fresh, rotated)).toBe(true)
    // After every value is re-sealed the old key can be dropped.
    expect(decryptField(fresh, 'ctx', envB)).toBe('1002345678')
  })

  it('names the key that sealed a token without revealing it', () => {
    const token = encryptField('x', 'ctx', envA)
    expect(tokenKeyId(token)).toBe(keyIdOf(Buffer.from(keyA, 'hex')))
    expect(token).not.toContain(keyA)
    expect(tokenKeyId('plain')).toBeNull()
  })
})

describe('normalising and masking numbers', () => {
  it('bank numbers ignore spaces, hyphens and case', () => {
    expect(normaliseAccountNumber('BANK', ' 1002-3456 78 ')).toBe('1002345678')
    expect(normaliseAccountNumber('BANK', 'mw12 ab34')).toBe('MW12AB34')
  })

  it('mobile numbers become one +265 form', () => {
    for (const typed of ['0999 123 456', '+265 999 123 456', '265999123456', '999123456', '0999-123-456']) {
      expect(normaliseAccountNumber('MOBILE_MONEY', typed)).toBe('+265999123456')
    }
  })

  it('shows the last four only', () => {
    expect(last4('BANK', '1002-3456 78')).toBe('5678')
    expect(last4('MOBILE_MONEY', '0999 123 456')).toBe('3456')
    expect(maskAccountNumber('5678')).toBe('••••5678')
    expect(maskAccountNumber(null)).toBeNull()
  })

  it('refuses obvious mistakes and nothing more', () => {
    expect(accountNumberProblem('BANK', '12')).toMatch(/5 to 34/)
    expect(accountNumberProblem('BANK', '1002345678')).toBeNull()
    expect(accountNumberProblem('MOBILE_MONEY', '12345')).toMatch(/mobile money number/i)
    expect(accountNumberProblem('MOBILE_MONEY', '0888 123 456')).toBeNull()
  })
})

describe('fingerprint (duplicate detection)', () => {
  it('is the same however the number is typed, and differs by bank', () => {
    const one = fingerprintAccountNumber('BANK', 'FDH Bank', '1002 3456 78', envA)
    const two = fingerprintAccountNumber('BANK', ' fdh  bank ', '1002-3456-78', envA)
    const other = fingerprintAccountNumber('BANK', 'Standard Bank', '1002345678', envA)
    expect(one).toBe(two)
    expect(one).not.toBe(other)
    expect(one).toMatch(/^[0-9a-f]{64}$/)
  })

  it('treats a phone number as one wallet whatever the operator is called', () => {
    expect(fingerprintAccountNumber('MOBILE_MONEY', 'Airtel Money', '0999123456', envA))
      .toBe(fingerprintAccountNumber('MOBILE_MONEY', 'Airtel', '+265 999 123 456', envA))
  })

  it('depends on the key, so numbers cannot be guessed from the hash alone', () => {
    expect(fingerprintAccountNumber('BANK', 'FDH Bank', '1002345678', envA))
      .not.toBe(fingerprintAccountNumber('BANK', 'FDH Bank', '1002345678', envB))
  })

  it('stays put when the data key rotates, once FINANCE_FINGERPRINT_KEY is pinned', () => {
    const pin = randomBytes(32).toString('hex')
    const before = fingerprintAccountNumber('BANK', 'FDH Bank', '1002345678', { ...envA, FINANCE_FINGERPRINT_KEY: pin })
    const after = fingerprintAccountNumber('BANK', 'FDH Bank', '1002345678', { ...envB, FINANCE_FINGERPRINT_KEY: pin })
    expect(before).toBe(after)
  })

  it('does not contain the number', () => {
    expect(fingerprintAccountNumber('BANK', 'FDH Bank', '1002345678', envA)).not.toContain('1002345678')
  })
})
