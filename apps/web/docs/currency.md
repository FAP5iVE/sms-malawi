# Currency: MWK

**Planning to change `MWK` to `MW`? Don't.** They are different things.

| Code | What it is | Where you see it |
|---|---|---|
| `MWK` | The Malawian kwacha (ISO 4217 currency code) | Every amount of money, the `currency` columns, the `app_currency` setting |
| `MW` | Malawi, the country (ISO 3166) | The locale `en-MW`. It is also the symbol for megawatt. |

Changing `MWK` to `MW` would break the system, not just the wording:

- `Intl.NumberFormat(..., { currency: 'MW' })` throws a `RangeError` (a currency code has three letters), so screens,
  PDFs and receipts that format money would fail.
- Payment accounts only accept a three-letter code, and several services look for `currency = 'MWK'`. Accounts would stop
  being offered for payments and transfers.
- Stored records and printed receipts would no longer agree with bank and mobile-wallet statements.

## How money is written

The owner's rule (2026-12-28): write **`MWK`** everywhere. Not `MK`, not `K`, not `MW`.

- Format with `formatMWK` from `@shared/constants/malawi` (screens, PDFs) rather than building the text by hand.
- With `Intl.NumberFormat`, pass `currencyDisplay: 'code'`. Without it, the `en-MW` locale prints `MK`.
- The one place that still reads `MK` and `K` is the bank-statement import (`server/lib/statementFile.ts`), because banks
  write them. It never prints them.
