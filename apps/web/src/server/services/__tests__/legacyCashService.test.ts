/**
 * legacyCashService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-05 (RB-10, PR-29).
 *
 * How much legacy cash may be moved to an account, and every reason it may not. The database is a stand-in that holds the
 * legacy account's balance by day; the same rules run on a real Postgres in the RB-10 integration test.
 */
import { describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

vi.mock('server-only', () => ({}))
vi.mock('@/server/services/accountMappingService', () => ({ createMappingResolver: () => ({ code: async () => '1000' }) }))

import { movableLegacyCash } from '../legacyCashService'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const NOW = new Date('2026-12-29T08:00:00Z')

/** `lines` are the legacy account's postings: [school day, net]. */
function database(lines: Array<[string, number]>, account: Row = {}, signedOff: string | null = null) {
  return {
    financialAccount: {
      findUnique: vi.fn(async () => ({
        id: 'fa-1', displayName: 'NBM Main', status: 'ACTIVE', currency: 'MWK', openingBalanceDate: null,
        ledgerAccountId: 'l-1', ledgerAccount: { code: '1101' }, ...account,
      })),
    },
    reconciliation: { findFirst: vi.fn(async () => (signedOff ? { reconciliationNumber: signedOff } : null)) },
    journalLine: {
      aggregate: vi.fn(async ({ where }: Row) => {
        const through: Date | undefined = where.journalEntry.entryDate?.lte
        const net = lines
          .filter(([day]) => !through || new Date(`${day}T12:00:00+02:00`) <= through)
          .reduce((total, [, amount]) => total + amount, 0)
        return { _sum: { debit: new Decimal(Math.max(net, 0)), credit: new Decimal(Math.max(-net, 0)) } }
      }),
    },
  } as never
}

const movable = async (db: ReturnType<typeof database>, asOf = '2026-11-30') => (await movableLegacyCash(db, 'fa-1', asOf, NOW)).movable

describe('how much may be moved', () => {
  it('is what legacy cash held on that day', async () => {
    expect(await movable(database([['2026-10-01', 900], ['2026-12-10', 100]]))).toBe('900.00')
  })

  it('is never more than it still holds today', async () => {
    expect(await movable(database([['2026-10-01', 900], ['2026-12-10', -600]]))).toBe('300.00')
  })

  it('is nothing when legacy cash is overdrawn', async () => {
    expect(await movable(database([['2026-10-01', -50]]))).toBe('0.00')
  })

  it('for an account with an opening balance, is only what arrived since', async () => {
    const opened = { openingBalanceDate: new Date('2026-10-31T10:00:00Z') }
    expect(await movable(database([['2026-10-01', 900], ['2026-11-15', 250]], opened))).toBe('250.00')
  })
})

describe('when nothing may be moved', () => {
  it.each<[string, Row, string | null, string, RegExp]>([
    ['the account is not active', { status: 'ARCHIVED' }, null, '2026-11-30', /not an active account/],
    ['the account is in another currency', { currency: 'USD' }, null, '2026-11-30', /not an MWK account/],
    ['the account is legacy cash itself', { ledgerAccount: { code: '1000' } }, null, '2026-11-30', /legacy cash account itself/],
    ['the day is in the future', {}, null, '2026-12-30', /in the future/],
    ['the opening balance already covers the day', { openingBalanceDate: new Date('2026-11-30T10:00:00Z') }, null, '2026-11-30', /already holds/],
    ['a sent or locked reconciliation covers the day', {}, 'REC-2026-004', '2026-11-30', /REC-2026-004/],
  ])('refuses when %s', async (_case, account, signed, asOf, message) => {
    await expect(movable(database([['2026-10-01', 900]], account, signed), asOf)).rejects.toThrow(message)
  })

  it('refuses an account that does not exist', async () => {
    const db = { ...(database([]) as object), financialAccount: { findUnique: vi.fn(async () => null) } } as never
    await expect(movableLegacyCash(db, 'nope', '2026-11-30', NOW)).rejects.toThrow(/does not exist/)
  })
})
