// apps/web/src/server/services/invoiceNumberService.ts
//
// [CHANGE TYPE]: MODIFIED
// [PLAN]: Finance Hardening Plan P2-07 (X-25, X-26).
// [PURPOSE]: Numbers that never repeat and leave no gap.
//   nextNumber(tx, key, scope)  the shared counter over "sequence_counters". It MUST be called with the transaction
//                               that writes the numbered row: the counter row stays locked until that transaction ends,
//                               so the next caller waits for it, and a rollback gives the number back.
//   nextInvoiceNumber(tx, year) "INV-2026-0042", counted per opening year of the academic year.
//   Before P2-07 the highest number was read and one added, and a unique-constraint clash was retried.
//
//   Keys 'JE', 'TXN' and 'FA' belong to database triggers and are refused here. Take the number as late in the
//   transaction as the code allows: everyone else asking for the same (key, scope) waits from then on.
// [DEPENDS ON]: @shared/constants/malawi (generateInvoiceNumber -- pure formatter);
//   migration 20261204030000 (backfill and the trigger that keeps the INV counter ahead of any other writer)
import 'server-only'

import type { Prisma } from '@prisma/client'
import { generateInvoiceNumber } from '@shared/constants/malawi'

export type CounterTx = Pick<Prisma.TransactionClient, '$queryRaw'>

export const INVOICE_COUNTER_KEY = 'INV'

const KEYS_OF_THE_DATABASE = new Set(['JE', 'TXN', 'FA'])

/** The next number of (key, scope), starting at 1. */
export async function nextNumber(tx: CounterTx, key: string, scope: string | number): Promise<number> {
  const where = String(scope)
  if (!key || !where) throw new Error('A counter needs a key and a scope.')
  if (KEYS_OF_THE_DATABASE.has(key)) throw new Error(`The "${key}" counter is allocated by the database.`)
  const rows = await tx.$queryRaw<Array<{ value: number | bigint }>>`
    INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue")
    VALUES (${key}, ${where}, 2)
    ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = c."nextValue" + 1
    RETURNING c."nextValue" - 1 AS "value"`
  const value = Number(rows[0]?.value)
  if (!Number.isInteger(value) || value < 1) throw new Error(`The "${key}" counter returned no number.`)
  return value
}

/** Academic years are stored as "2025/2026" — the invoice number uses the
 *  first (opening) year, matching how the migration backfilled existing
 *  rows. */
function openingYear(academicYear: string): number {
  const year = parseInt(academicYear.slice(0, 4), 10)
  return Number.isFinite(year) ? year : new Date().getFullYear()
}

export async function nextInvoiceNumber(tx: CounterTx, academicYear: string): Promise<string> {
  const year = openingYear(academicYear)
  return generateInvoiceNumber(year, await nextNumber(tx, INVOICE_COUNTER_KEY, year))
}
