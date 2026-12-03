# Runbook: finance data key (payment-account numbers)

Added in P2-03. Plain-language steps for the owner. Nothing here is automatic.

## What is protected

Bank account numbers and mobile-money wallet numbers in the payment-accounts registry. They are stored encrypted
(AES-256-GCM) in `financial_accounts."accountNumberEnc"`. Screens and lists show only the last four digits
(`••••1234`). The full number is shown only by `GET /api/finances/financial-accounts/:id/details`, which needs the
permission `finance.viewFinancialAccountDetails` and writes an audit row every time.

Two other values sit beside it, and neither reveals the number:

| Column | What it is | Used for |
|---|---|---|
| `accountNumberLast4` | last four digits, plain | display |
| `accountFingerprint` | HMAC-SHA256 of provider + number, keyed | refusing a second registration of the same number (UQ-21) |

## The three settings

| Variable | Needed | Meaning |
|---|---|---|
| `FINANCE_DATA_KEY` | **yes** | 32 random bytes, 64 hex characters (`openssl rand -hex 32`) or base64. |
| `FINANCE_DATA_KEY_PREVIOUS` | only while rotating | Older data key(s), comma-separated, so old values can still be opened. |
| `FINANCE_FINGERPRINT_KEY` | recommended | 32 random bytes. If unset, derived from `FINANCE_DATA_KEY`. |

If `FINANCE_DATA_KEY` is missing or malformed, creating or editing an account number, checking for duplicates and
revealing a number all fail with "NOT_CONFIGURED". The registry never stores a number in the clear as a fallback.

## First set-up (do once, before the first account is registered)

1. Generate two keys, one for each variable:
   `openssl rand -hex 32` (run it twice).
2. Put them in the hosting provider's environment settings (and your local `.env.local`), **never in git**:
   `FINANCE_DATA_KEY=…` and `FINANCE_FINGERPRINT_KEY=…`
3. Save both in your password manager. **If `FINANCE_DATA_KEY` is lost, every stored number is unreadable and the
   accounts must be re-entered.** There is no recovery.
4. Redeploy. Register an account, then open its details once to check the number comes back.

Pinning `FINANCE_FINGERPRINT_KEY` now is what lets you rotate the data key later without disturbing duplicate detection.

## Rotating the data key

Do it in a quiet period. Stored values name the key that sealed them (`v1:<keyId>:…`), so old and new can coexist.

1. Generate a new key: `openssl rand -hex 32`.
2. Make sure `FINANCE_FINGERPRINT_KEY` is set. If it was never set, **first** compute the derived one and pin it
   (otherwise step 3 changes every fingerprint and duplicates stop being caught):
   the derived key is `HKDF-SHA256(FINANCE_DATA_KEY, salt = empty, info = "sms-malawi/finance/fingerprint/v1", 32 bytes)`.
   Ask for help if unsure; do not skip this.
3. Set `FINANCE_DATA_KEY` = the new key and `FINANCE_DATA_KEY_PREVIOUS` = the old key. Redeploy.
   New and changed numbers are now sealed with the new key; old ones still open through the previous key.
4. Re-seal the old values. (A one-off script using `reencryptField` from `src/server/lib/fieldCrypto.ts` reads each row's
   `accountNumberEnc`, calls it, and writes the result back. It is not part of P2-03; the helpers are ready:
   `tokenKeyId`, `isSealedWithCurrentKey`, `reencryptField`.) Until every row is re-sealed, keep the previous key.
5. When every row reports `isSealedWithCurrentKey = true`, remove `FINANCE_DATA_KEY_PREVIOUS`. Redeploy.
6. Keep the old key in the password manager, marked retired, until the next backup cycle has passed (a restored backup
   still holds values sealed with the old key).

## If a key may have leaked

Treat the stored numbers as exposed: rotate (steps above), tell the bank if the provider requires it, and review the
audit log for `financialAccount.details_revealed` rows. The fingerprint key leaking is lower risk (it only allows
guessing which numbers are registered) but should still be rotated, which changes every fingerprint: recompute them
in the same maintenance window.

## Backups and the key

A database backup contains only sealed numbers. Keep the key **separate** from backups: whoever holds both can read
every number. The hosting provider's environment settings and your password manager are the two places the key lives.
