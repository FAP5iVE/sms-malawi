/**
 * apps/web/src/server/services/approvals/registryAdapters.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: "High Rank sees it in Approvals inbox with full diff").
 * [PURPOSE]: Hub adapter for the payment-accounts registry. One source, `financial_account`, covers the two things an
 *   approver decides on an account, which can never both be true of one account:
 *     - a DRAFT that was submitted (every detail is listed), and
 *     - a pending change to a live account (each changed detail is listed as "now → proposed").
 *   Decisions go to financialAccountService, which repeats the segregation checks and claims the row. Account numbers
 *   are only ever the masked form.
 *   [P2-06] `opening_balance`: an opening balance waiting to be posted, with its evidence linked; decisions go to
 *   openingBalanceService, which does the same.
 */

import 'server-only'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { assertRegistryOn } from '@/server/services/accountMappingService'
import * as accounts from '@/server/services/financialAccountService'
import * as openings from '@/server/services/openingBalanceService'
import type { ApprovalDetail, ApprovalStatus } from '@shared/constants/approvals'
import type { AdapterItem, AdapterQuery, ApprovalAdapter } from './types'
import { dateFilter, detailList, emptyCounts, expandStatuses, humanize, lookupNames, makeItem, money, person, shortDate, tally } from './helpers'

type Account = accounts.FinancialAccountView

const list = (values: readonly string[]) => (values.length ? values.map(humanize).join(', ') : 'None')

/** Names behind the ids an account (or a proposed change) refers to. */
interface Refs {
  ledger: Map<string, string>
  staff: Map<string, string>
  account: Map<string, string>
}

async function loadRefs(views: Account[]): Promise<Refs> {
  const ledgerIds = new Set<string>()
  const staffIds = new Set<string>()
  const accountIds = new Set<string>()
  for (const view of views) {
    ledgerIds.add(view.ledgerAccountId)
    const proposed = view.pendingChange?.changes.ledgerAccountId
    if (typeof proposed === 'string') ledgerIds.add(proposed)
    if (view.custodianStaffId) staffIds.add(view.custodianStaffId)
    if (view.settlementAccountId) accountIds.add(view.settlementAccountId)
  }
  const [ledger, staff, settles] = await Promise.all([
    ledgerIds.size ? prisma.chartOfAccount.findMany({ where: { id: { in: [...ledgerIds] } }, select: { id: true, code: true, name: true } }) : [],
    staffIds.size ? prisma.staffProfile.findMany({ where: { id: { in: [...staffIds] } }, select: { id: true, firstName: true, lastName: true } }) : [],
    accountIds.size ? prisma.financialAccount.findMany({ where: { id: { in: [...accountIds] } }, select: { id: true, accountCode: true, displayName: true } }) : [],
  ])
  return {
    ledger: new Map(ledger.map((row) => [row.id, `${row.code} ${row.name}`])),
    staff: new Map(staff.map((row) => [row.id, `${row.firstName} ${row.lastName}`.trim()])),
    account: new Map(settles.map((row) => [row.id, `${row.accountCode} ${row.displayName}`])),
  }
}

function draftDetails(view: Account, refs: Refs): ApprovalDetail[] {
  const fee = view.expectedFeeRule as { percent?: number; flatAmount?: number; note?: string } | null
  const feeText = fee
    ? [fee.percent !== undefined ? `${fee.percent}%` : null, fee.flatAmount !== undefined ? `MWK ${fee.flatAmount}` : null, fee.note ?? null].filter(Boolean).join(', ')
    : null
  return detailList([
    ['Account', `${view.accountCode} ${view.displayName}`],
    ['Kind', humanize(view.category)],
    ['Bank or operator', view.providerName],
    ['Account number', view.accountNumberMasked],
    ['Registered in the name of', view.registeredName],
    ['Branch', view.branch],
    ['Custodian', view.custodianStaffId ? refs.staff.get(view.custodianStaffId) : null],
    ['Kept at', view.location],
    ['Currency', view.currency],
    ['Ledger account', refs.ledger.get(view.ledgerAccountId)],
    ['Payment methods', list(view.supportedMethods)],
    ['Used for', list(view.allowedUses)],
    ['Settles into', view.settlementAccountId ? refs.account.get(view.settlementAccountId) : null],
    ['Settlement delay (days)', view.settlementDelayDays],
    ['Expected fee', feeText],
    ['Reconciliation', view.requiresReconciliation ? 'Required' : 'Not required'],
    ['Opening balance date', shortDate(view.openingBalanceDate)],
    ['Purpose', view.purpose],
    ['Notes', view.description],
  ])
}

function changeDetails(view: Account, refs: Refs): ApprovalDetail[] {
  const changes = view.pendingChange!.changes
  const arrow = (now: string | null | undefined, next: string | null | undefined) => `${now || 'none'} → ${next || 'none'}`
  const rows: Array<[string, string | null]> = [
    ['Account', `${view.accountCode} ${view.displayName}`],
    ['Why', view.pendingChange!.reason],
  ]
  if ('accountNumberMasked' in changes) rows.push(['Account number', arrow(view.accountNumberMasked, changes.accountNumberMasked as string | null)])
  if ('providerName' in changes) rows.push(['Bank or operator', arrow(view.providerName, changes.providerName as string | null)])
  if ('ledgerAccountId' in changes) {
    rows.push(['Ledger account', arrow(refs.ledger.get(view.ledgerAccountId), refs.ledger.get(String(changes.ledgerAccountId)))])
  }
  if ('supportedMethods' in changes) rows.push(['Payment methods', arrow(list(view.supportedMethods), list(changes.supportedMethods as string[]))])
  if ('allowedUses' in changes) rows.push(['Used for', arrow(list(view.allowedUses), list(changes.allowedUses as string[]))])
  return detailList(rows)
}

const isWaitingDraft = (view: Account) => view.status === 'DRAFT' && view.submittedAt !== null

/** Who asked, and when: the proposer of a pending change, otherwise whoever submitted the draft. */
function requestOf(view: Account): { uid: string; at: Date } {
  if (view.pendingChange) return { uid: view.pendingChange.proposedByUid, at: view.pendingChange.proposedAt }
  return { uid: view.submittedByUid ?? view.createdByUid, at: view.submittedAt ?? view.createdAt }
}

function toItem(view: Account, refs: Refs, names: Map<string, string>): AdapterItem {
  const request = requestOf(view)
  const change = view.pendingChange !== null
  const pending = change || isWaitingDraft(view)
  return makeItem('financial_account', {
    sourceId: view.id,
    title: change ? `Change to ${view.displayName}` : `New payment account — ${view.displayName}`,
    summary: [view.accountCode, view.providerName, view.accountNumberMasked].filter(Boolean).join(' · '),
    status: pending ? 'PENDING' : 'APPROVED',
    sourceStatus: change ? 'CHANGE_PENDING' : isWaitingDraft(view) ? 'SUBMITTED' : view.status,
    requester: person(request.uid, names.get(request.uid) ?? ''),
    details: change ? changeDetails(view, refs) : draftDetails(view, refs),
    createdAt: request.at,
    decidedAt: pending ? null : view.approvedAt,
    decidedBy: !pending && view.approvedByUid ? person(view.approvedByUid, names.get(view.approvedByUid) ?? '') : null,
  })
}

async function toItems(views: Account[]): Promise<AdapterItem[]> {
  const [refs, names] = await Promise.all([
    loadRefs(views),
    lookupNames(views.flatMap((view) => [requestOf(view).uid, view.approvedByUid])),
  ])
  return views.map((view) => toItem(view, refs, names))
}

/** What the hub can show for each unified status. A rejected draft goes back to being a draft, so none is "rejected". */
function whereFor(status: ApprovalStatus, requesterUid: string | null): Prisma.FinancialAccountWhereInput | null {
  if (status === 'PENDING') {
    return {
      OR: [
        { status: 'DRAFT', submittedAt: { not: null }, ...(requesterUid ? { submittedByUid: requesterUid } : {}) },
        { pendingChangeByUid: requesterUid ?? { not: null } },
      ],
    }
  }
  if (status === 'APPROVED') {
    return { approvedAt: { not: null }, pendingChangeByUid: null, ...(requesterUid ? { submittedByUid: requesterUid } : {}) }
  }
  return null
}

export const financialAccountAdapter: ApprovalAdapter = {
  source: 'financial_account',

  async list(q: AdapterQuery) {
    const wanted = q.statuses ?? (['PENDING', 'APPROVED'] as const)
    const filters = wanted.map((status) => whereFor(status, q.requesterUid)).filter((where) => where !== null)
    if (filters.length === 0) return []
    const createdAt = dateFilter(q)
    const rows = await prisma.financialAccount.findMany({
      where: { AND: [{ OR: filters }, ...(createdAt ? [{ createdAt }] : [])] },
      select: { id: true },
      orderBy: { createdAt: q.order },
      take: q.take,
    })
    return toItems(await Promise.all(rows.map((row) => accounts.getAccount(row.id))))
  },

  async counts(requesterUid) {
    const [pending, approved] = await Promise.all([
      prisma.financialAccount.count({ where: whereFor('PENDING', requesterUid)! }),
      prisma.financialAccount.count({ where: whereFor('APPROVED', requesterUid)! }),
    ])
    return { ...emptyCounts(), PENDING: pending, APPROVED: approved }
  },

  async get(id) {
    const exists = await prisma.financialAccount.findUnique({ where: { id }, select: { id: true } })
    if (!exists) return null
    const view = await accounts.getAccount(id)
    // A draft nobody submitted is not a request.
    if (view.status === 'DRAFT' && !view.submittedAt) return null
    if (view.status !== 'DRAFT' && !view.pendingChange && !view.approvedAt) return null
    return (await toItems([view]))[0] ?? null
  },

  async approve(id, actor, input) {
    await decide(id, 'APPROVE', input.notes, actor.uid)
  },

  async reject(id, actor, input) {
    await decide(id, 'REJECT', input.notes, actor.uid)
  },
}

async function decide(id: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, actorUid: string): Promise<void> {
  await assertRegistryOn()
  const view = await accounts.getAccount(id)
  if (view.pendingChange) await accounts.decidePendingChange(id, decision, note, actorUid)
  else await accounts.decideDraft(id, decision, note, actorUid)
}

// ─── OPENING BALANCES [P2-06] ─────────────────────────────────────────────────

const OPENING_STATUS: Record<ApprovalStatus, readonly openings.OpeningBalanceStatus[]> = {
  PENDING: ['PENDING'], APPROVED: ['APPROVED'], REJECTED: ['REJECTED'], CANCELLED: [], EXPIRED: [],
}

const OPENING_INCLUDE = {
  financialAccount: { select: { accountCode: true, displayName: true, ledgerAccount: { select: { code: true, name: true } } } },
} as const

type OpeningRow = Prisma.OpeningBalanceGetPayload<{ include: typeof OPENING_INCLUDE }>

async function openingItems(rows: OpeningRow[]): Promise<AdapterItem[]> {
  if (rows.length === 0) return []
  const [names, files] = await Promise.all([
    lookupNames(rows.flatMap((row) => [row.preparedByUid, row.decidedByUid])),
    prisma.financialEvidence.findMany({
      where: { ownerType: openings.EVIDENCE_OWNER, ownerId: { in: rows.map((row) => row.id) }, supersededById: null },
      select: { ownerId: true, fileName: true },
    }),
  ])
  return rows.map((row) => {
    const account = row.financialAccount
    const label = `${account.accountCode} ${account.displayName}`
    const overdrawn = Number(row.amount) < 0
    return makeItem('opening_balance', {
      sourceId: row.id,
      title: `Opening balance — ${account.displayName}`,
      summary: `${label} · ${money(row.amount)} as at ${shortDate(row.asOfDate)}`,
      status: row.status,
      sourceStatus: row.status,
      requester: person(row.preparedByUid, names.get(row.preparedByUid) ?? ''),
      amount: Math.abs(Number(row.amount)),
      details: detailList([
        ['Account', label],
        ['Balance', `${money(row.amount)}${overdrawn ? ' (overdrawn)' : ''}`],
        ['As at', shortDate(row.asOfDate)],
        ['Ledger account', `${account.ledgerAccount.code} ${account.ledgerAccount.name}`],
        ['Evidence', files.filter((file) => file.ownerId === row.id).map((file) => file.fileName).join(', ')],
        ['Note', row.note],
      ]),
      createdAt: row.preparedAt,
      decidedAt: row.decidedAt,
      decidedBy: row.decidedByUid ? person(row.decidedByUid, names.get(row.decidedByUid) ?? '') : null,
      decisionNotes: row.decisionNote,
    })
  })
}

export const openingBalanceAdapter: ApprovalAdapter = {
  source: 'opening_balance',

  async list(q: AdapterQuery) {
    const statuses = expandStatuses(q.statuses, OPENING_STATUS)
    if (statuses.length === 0) return []
    const preparedAt = dateFilter(q)
    const rows = await prisma.openingBalance.findMany({
      where: {
        status: { in: statuses },
        ...(q.requesterUid ? { preparedByUid: q.requesterUid } : {}),
        ...(preparedAt ? { preparedAt } : {}),
      },
      include: OPENING_INCLUDE,
      orderBy: { preparedAt: q.order },
      take: q.take,
    })
    return openingItems(rows)
  },

  async counts(requesterUid) {
    const rows = await prisma.openingBalance.groupBy({
      by: ['status'],
      where: requesterUid ? { preparedByUid: requesterUid } : {},
      _count: { _all: true },
    })
    return tally(rows, OPENING_STATUS)
  },

  async get(id) {
    const row = await prisma.openingBalance.findUnique({ where: { id }, include: OPENING_INCLUDE })
    return row ? (await openingItems([row]))[0]! : null
  },

  async approve(id, actor, input) {
    await assertRegistryOn()
    await openings.decideOpeningBalance(id, 'APPROVE', input.notes, actor.uid)
  },

  async reject(id, actor, input) {
    await assertRegistryOn()
    await openings.decideOpeningBalance(id, 'REJECT', input.notes, actor.uid)
  },
}
