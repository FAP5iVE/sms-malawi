/**
 * apps/web/src/server/services/openingBalanceService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-06 (A2-§5 opening balances; Part 3 §7.3; PR-28; SoD-01).
 * [PURPOSE]: The only way a balance enters a payment account that did not come from a money event.
 *
 *   prepare  Finance gives the balance as at a date, with a statement or cash count. Nothing is posted.
 *   decide   Another person approves or rejects. Approving posts, in one transaction:
 *              Dr the account's ledger account / Cr EQUITY.OPENING   (the other way round for an overdraft)
 *            as an `entryKind = OPENING` entry dated that day, with its register row, and writes the account's
 *            openingEntryId and openingBalanceDate.
 *
 * One opening balance per account: one request may be waiting or approved (partial unique index), the account row is
 * claimed while openingEntryId is empty, and the database refuses to change it afterwards.
 *
 * It is refused when the ledger account already holds a balance from postings dated on or before that day, because the
 * statement figure would then be counted twice.
 */

import 'server-only'
import crypto from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { money, round2, type MoneyLike } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, assertUploadAllowed, getSignedViewUrl, uploadFile } from '@/lib/storage'
import { FinancialError, runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { recordFinancial } from '@/server/services/auditService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import { recordAndPost } from '@/server/services/financialRegisterService'
import { ledgerBalance } from '@/server/services/legacyCashService'
import type { PrepareOpeningBalanceInput } from '@shared/schemas/finance'
import { endOfSchoolDay, noonOfSchoolDay, todayInSchool } from '@shared/utils/assignment'

export const EVIDENCE_OWNER = 'OpeningBalance'

export type OpeningBalanceStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export interface OpeningBalanceEvidence {
  fileName: string
  mimeType: string
  sizeBytes: number
  /** The role-checked file proxy. */
  url: string
}

export interface OpeningBalanceView {
  id: string
  financialAccountId: string
  asOfDate: string
  /** Text with two decimals; negative = overdrawn. */
  amount: string
  note: string | null
  status: OpeningBalanceStatus
  preparedByUid: string
  preparedAt: Date
  decidedByUid: string | null
  decidedAt: Date | null
  decisionNote: string | null
  journalEntryId: string | null
  entryNumber: string | null
  evidence: OpeningBalanceEvidence[]
}

export interface EvidenceUpload {
  buffer: Buffer
  originalname: string
  mimetype: string
}

interface BalanceRow {
  id: string
  financialAccountId: string
  asOfDate: Date
  amount: MoneyLike
  note: string | null
  status: OpeningBalanceStatus
  preparedByUid: string
  preparedAt: Date
  decidedByUid: string | null
  decidedAt: Date | null
  decisionNote: string | null
  journalEntryId: string | null
  journalEntry?: { entryNumber: string } | null
}

const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`)
const asDay = (date: Date) => date.toISOString().slice(0, 10)
const WITH_ENTRY = { journalEntry: { select: { entryNumber: true } } } as const

// ─── READ ─────────────────────────────────────────────────────────────────────

async function toViews(rows: BalanceRow[]): Promise<OpeningBalanceView[]> {
  if (rows.length === 0) return []
  const files = await prisma.financialEvidence.findMany({
    where: { ownerType: EVIDENCE_OWNER, ownerId: { in: rows.map((row) => row.id) }, supersededById: null },
    orderBy: { uploadedAt: 'asc' },
  })
  const urls = new Map(await Promise.all(files.map(async (file) => [file.fileKey, await getSignedViewUrl(file.fileKey)] as const)))
  return rows.map((row) => ({
    id: row.id,
    financialAccountId: row.financialAccountId,
    asOfDate: asDay(row.asOfDate),
    amount: money(row.amount).toFixed(2),
    note: row.note,
    status: row.status,
    preparedByUid: row.preparedByUid,
    preparedAt: row.preparedAt,
    decidedByUid: row.decidedByUid,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
    journalEntryId: row.journalEntryId,
    entryNumber: row.journalEntry?.entryNumber ?? null,
    evidence: files
      .filter((file) => file.ownerId === row.id)
      .map((file) => ({ fileName: file.fileName, mimeType: file.mimeType, sizeBytes: file.sizeBytes, url: urls.get(file.fileKey)! })),
  }))
}

/** Every request for one account, newest first. */
export async function listForAccount(financialAccountId: string): Promise<OpeningBalanceView[]> {
  const rows = await prisma.openingBalance.findMany({
    where: { financialAccountId }, include: WITH_ENTRY, orderBy: { preparedAt: 'desc' },
  })
  return toViews(rows)
}

export async function getOpeningBalance(id: string): Promise<OpeningBalanceView> {
  const row = await prisma.openingBalance.findUnique({ where: { id }, include: WITH_ENTRY })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'Opening balance request not found.')
  return (await toViews([row]))[0]!
}

// ─── THE RULES ────────────────────────────────────────────────────────────────

type RuleDb = Pick<Prisma.TransactionClient, 'financialAccount' | 'journalLine' | 'financialPeriod' | 'repairBatchItem' | 'accountMapping'>

/** Everything that must hold both when a balance is prepared and when it is approved. */
async function assertOpeningAllowed(db: RuleDb, financialAccountId: string, asOfDate: string, amount: MoneyLike) {
  const account = await db.financialAccount.findUnique({
    where: { id: financialAccountId },
    include: { ledgerAccount: { select: { id: true, code: true } } },
  })
  if (!account) throw new FinancialError('NOT_FOUND', 404, 'Payment account not found.')
  if (account.status !== 'ACTIVE') {
    throw new FinancialError('STATE_CONFLICT', 409, 'Only an active account can be given an opening balance.')
  }
  if (account.openingEntryId) {
    throw new FinancialError('STATE_CONFLICT', 409, 'This account already has its opening balance.')
  }
  if (asOfDate > todayInSchool()) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'The opening balance date cannot be in the future.')
  }
  if (money(amount).isNegative() && account.category !== 'BANK') {
    throw new FinancialError('VALIDATION_ERROR', 422, 'Only a bank account can open overdrawn (with a negative balance).')
  }
  const posted = await db.journalLine.aggregate({
    where: {
      accountId: account.ledgerAccountId,
      journalEntry: { status: { not: 'DRAFT' }, entryDate: { lte: endOfSchoolDay(asOfDate) } },
    },
    _sum: { debit: true, credit: true },
  })
  const held = money(posted._sum.debit ?? 0).minus(money(posted._sum.credit ?? 0))
  if (!held.isZero()) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      `Ledger account ${account.ledgerAccount.code} already holds ${held.toFixed(2)} from postings dated on or before ${asOfDate}. An opening balance on top would count it twice. Use an earlier date.`,
    )
  }
  await assertNotAlreadyMoved(db, account.id, asOfDate)
  await assertDateOpen(db, noonOfSchoolDay(asOfDate))
  return account
}

/**
 * [P9-05] Money moved here from legacy cash is part of what the account held. An opening balance taken on a day when
 * legacy cash already held money would count it a second time.
 */
async function assertNotAlreadyMoved(db: RuleDb, financialAccountId: string, asOfDate: string): Promise<void> {
  const moved = await db.repairBatchItem.findFirst({
    where: {
      ruleId: 'RB-10', sourceId: { startsWith: `${financialAccountId}:` },
      OR: [{ status: 'APPLIED' }, { status: 'PLANNED', batch: { status: { in: ['PENDING_APPROVAL', 'APPROVED'] } } }],
    },
    select: { id: true },
  })
  if (!moved) return
  const code = await createMappingResolver(db).code('ASSET.LEGACY_CASH')
  if (!money(await ledgerBalance(db, code, asOfDate)).isZero()) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'Money has been moved to this account from legacy cash. An opening balance on this date would count it twice. Reverse or cancel that repair batch first.',
    )
  }
}

async function assertNoLiveRequest(db: Pick<Prisma.TransactionClient, 'openingBalance'>, financialAccountId: string): Promise<void> {
  const live = await db.openingBalance.findFirst({
    where: { financialAccountId, status: { in: ['PENDING', 'APPROVED'] } }, select: { status: true },
  })
  if (live) {
    throw new FinancialError(
      'DUPLICATE', 409,
      live.status === 'PENDING'
        ? 'An opening balance for this account is already waiting for approval.'
        : 'This account already has its opening balance.',
    )
  }
}

// ─── PREPARE ──────────────────────────────────────────────────────────────────

/**
 * Save a request with its evidence. The file goes to storage first (no database transaction is held open over the
 * network); if saving then fails, the file is left unreferenced in the private bucket.
 */
export async function prepareOpeningBalance(
  input: PrepareOpeningBalanceInput,
  file: EvidenceUpload,
  actorUid: string,
  idempotency?: IdempotencyContext,
): Promise<{ id: string }> {
  const amount = round2(input.amount)
  // A repeat of a completed request answers from the stored result; it is not checked or uploaded again.
  const repeat = idempotency
    ? await prisma.idempotencyRecord.findUnique({ where: { scope_key: { scope: idempotency.scope, key: idempotency.key } }, select: { key: true } })
    : null

  let stored: { fileId: string } | null = null
  if (!repeat) {
    assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
    await assertOpeningAllowed(prisma, input.financialAccountId, input.asOfDate, amount)
    await assertNoLiveRequest(prisma, input.financialAccountId)
    stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  }

  return runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    if (!stored) throw new FinancialError('RETRYABLE', 503, 'The earlier attempt did not finish. Submit again.')
    const account = await assertOpeningAllowed(tx, input.financialAccountId, input.asOfDate, amount)
    await assertNoLiveRequest(tx, input.financialAccountId)

    let created: { id: string }
    try {
      created = await tx.openingBalance.create({
        data: {
          financialAccountId: account.id,
          asOfDate: asDate(input.asOfDate),
          amount,
          note: input.note || null,
          preparedByUid: actorUid,
        },
        select: { id: true },
      })
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new FinancialError('DUPLICATE', 409, 'An opening balance for this account is already waiting for approval.')
      }
      throw err
    }
    const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex')
    await tx.financialEvidence.create({
      data: {
        ownerType: EVIDENCE_OWNER,
        ownerId: created.id,
        kind: account.category === 'CASH' ? 'OTHER' : 'STATEMENT',
        fileKey: stored.fileId,
        fileName: file.originalname,
        mimeType: file.mimetype,
        sizeBytes: file.buffer.length,
        sha256,
        uploadedByUid: actorUid,
      },
    })
    await recordFinancial(tx, {
      action: 'openingBalance.prepared', entityType: EVIDENCE_OWNER, entityId: created.id, actorUid,
      after: { accountCode: account.accountCode, asOfDate: input.asOfDate, amount: amount.toFixed(2), evidenceSha256: sha256 },
    })
    return { id: created.id }
  })
}

// ─── DECIDE ───────────────────────────────────────────────────────────────────

const alreadyDecided = () => new FinancialError('STATE_CONFLICT', 409, 'This opening balance has already been decided.')

export async function decideOpeningBalance(
  id: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | null | undefined,
  actorUid: string,
  idempotency?: IdempotencyContext,
): Promise<{ id: string; status: OpeningBalanceStatus; journalEntryId: string | null }> {
  const why = (note ?? '').trim() || null
  if (decision === 'REJECT' && !why) throw new FinancialError('VALIDATION_ERROR', 400, 'A reason for rejecting it is required.')

  return runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    const request = await tx.openingBalance.findUnique({ where: { id } })
    if (!request) throw new FinancialError('NOT_FOUND', 404, 'Opening balance request not found.')
    if (request.status !== 'PENDING') throw alreadyDecided()
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, request.preparedByUid),
      'You prepared this opening balance, so another approver must decide it.',
    )
    const asOfDate = asDay(request.asOfDate)
    const amount = money(request.amount)
    const decided = { decidedByUid: actorUid, decidedAt: new Date(), decisionNote: why }

    if (decision === 'REJECT') {
      const claim = await tx.openingBalance.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REJECTED', ...decided } })
      if (claim.count !== 1) throw alreadyDecided()
      await recordFinancial(tx, {
        action: 'openingBalance.rejected', entityType: EVIDENCE_OWNER, entityId: id, actorUid, reason: why,
        after: { asOfDate, amount: amount.toFixed(2) },
      })
      return { id, status: 'REJECTED' as const, journalEntryId: null }
    }

    const account = await assertOpeningAllowed(tx, request.financialAccountId, asOfDate, amount)
    // Claim the account first: a second approval waits here and then finds the version moved.
    const openingBalanceDate = asDate(asOfDate)
    const claimed = await tx.financialAccount.updateMany({
      where: { id: account.id, version: account.version, status: 'ACTIVE', openingEntryId: null },
      data: { openingBalanceDate, version: { increment: 1 } },
    })
    if (claimed.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This account was changed by someone else. Reload it and try again.')
    }

    const equityCode = await createMappingResolver(tx).code('EQUITY.OPENING')
    const value = amount.abs().toNumber()
    const overdrawn = amount.isNegative()
    const ledger = { accountCode: account.ledgerAccount.code, financialAccountId: account.id }
    const equity = { accountCode: equityCode }
    const posted = await recordAndPost(
      tx,
      {
        type: 'OPENING_BALANCE',
        sourceType: 'OPENING_BALANCE',
        sourceId: id,
        eventKey: 'OPENING',
        direction: 'NONE',
        amount: value,
        occurredAt: noonOfSchoolDay(asOfDate),
        actorUid,
        approvedByUid: actorUid,
        financialAccountId: account.id,
        idempotency,
      },
      {
        reference: `OB-${account.accountCode}`,
        description: `Opening balance of ${account.accountCode} ${account.displayName} as at ${asOfDate}`,
        entryKind: 'OPENING',
        lines: overdrawn
          ? [{ ...equity, debit: value }, { ...ledger, credit: value }]
          : [{ ...ledger, debit: value }, { ...equity, credit: value }],
      },
    )

    await tx.financialAccount.updateMany({ where: { id: account.id, openingEntryId: null }, data: { openingEntryId: posted.journalEntryId } })
    const claim = await tx.openingBalance.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'APPROVED', journalEntryId: posted.journalEntryId, financialTransactionId: posted.transactionId, ...decided },
    })
    if (claim.count !== 1) throw alreadyDecided()

    await tx.financialAccountRevision.create({
      data: {
        accountId: account.id,
        version: account.version + 1,
        action: 'opening_balance',
        changedFields: { openingBalance: { from: null, to: amount.toFixed(2) }, openingBalanceDate: { from: account.openingBalanceDate, to: asOfDate } },
        changedByUid: actorUid,
        reason: why,
      },
    })
    await recordFinancial(tx, {
      action: 'openingBalance.approved', entityType: EVIDENCE_OWNER, entityId: id, actorUid, reason: why,
      financialTransactionId: posted.transactionId,
      after: { accountCode: account.accountCode, asOfDate, amount: amount.toFixed(2), journalEntryId: posted.journalEntryId },
    })
    return { id, status: 'APPROVED' as const, journalEntryId: posted.journalEntryId }
  })
}
