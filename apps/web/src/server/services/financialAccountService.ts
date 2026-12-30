/**
 * apps/web/src/server/services/financialAccountService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-03 (D-03, D-06; Part 3 §6; SM-18; UQ-20, UQ-21).
 * [PURPOSE]: The payment-accounts registry: the school's real bank, mobile-money, cash and clearing accounts as data.
 *
 *   create     A DRAFT, with its ledger account made in the same transaction (the next free code in the category's
 *              range) or chosen from asset accounts already on the chart. The account number is encrypted; only the last
 *              four digits and a keyed fingerprint (to catch a second registration of the same number) are kept besides.
 *   edit       A draft changes freely. On a live account, the sensitive details (number, provider, ledger link, methods,
 *              uses) wait as a pending change for an approver; everything else changes at once. Editing never creates a
 *              ledger account, and every edit is one revision row.
 *   lifecycle  DRAFT → submit → approve (not by the creator) → ACTIVE ⇄ INACTIVE → ARCHIVED (SM-18). Archive is refused
 *              while the ledger balance is not zero, a draft entry touches the ledger account, a change is pending, or
 *              another account settles into this one.
 *   read       Lists and details are masked (••••1234). The full number comes only from `getAccountDetails`, which writes
 *              an audit row. `listSelectable` is what a payment screen reads: ACTIVE accounts open for a workflow, a
 *              method and a currency.
 *
 * Every change ends with a revision row (append-only, the database refuses edits) and its financial audit row, written
 * last in the transaction. Plain account numbers never reach an audit row, a revision or a log.
 */

import 'server-only'
import { Prisma, type PaymentMethod } from '@prisma/client'
import { isZero, money, type MoneyLike } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { recordFinancial } from '@/server/services/auditService'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as chartService from '@/server/services/chartOfAccountsService'
import { OPEN_TRANSFER_STATUSES } from '@/server/services/accountTransferService' // [P7-01]
import { chequeNeedsClearing, CHEQUE_RECEIVING_USES } from '@/server/lib/chequeClearing' // [P7-01]
import {
  ACCOUNT_NUMBER_CONTEXT,
  FieldCryptoConfigError,
  FieldCryptoError,
  accountNumberProblem,
  decryptField,
  encryptField,
  fingerprintAccountNumber,
  last4 as lastFour,
  maskAccountNumber,
  normaliseAccountNumber,
  type AccountNumberKind,
} from '@/server/lib/fieldCrypto'
import { REGISTRY_CODE_RANGES, isRegistryCode } from '@shared/constants/chartOfAccounts'
import {
  METHODS_BY_FINANCIAL_CATEGORY,
  type CreateFinancialAccountInput,
  type FinancialAccountCategory,
  type FinancialAccountStatus,
  type FinancialAccountUse,
  type UpdateFinancialAccountInput,
} from '@shared/schemas/finance'

// ─────────────────────────────────────────────────────────────────────────────
// SHAPES
// ─────────────────────────────────────────────────────────────────────────────

export interface FinancialAccountView {
  id: string
  accountCode: string
  category: FinancialAccountCategory
  displayName: string
  providerName: string | null
  providerId: string | null
  registeredName: string | null
  /** "••••1234", or null when the account has no number. The full number is never in this view. */
  accountNumberMasked: string | null
  branch: string | null
  custodianStaffId: string | null
  location: string | null
  currency: string
  purpose: string | null
  description: string | null
  supportedMethods: string[]
  allowedUses: FinancialAccountUse[]
  ledgerAccountId: string
  ledgerAccountCode: string
  ledgerAccountName: string
  /** The ledger balance, as text with two decimals. There is no balance column on the payment account. */
  ledgerBalance: string
  settlementAccountId: string | null
  settlementDelayDays: number | null
  expectedFeeRule: unknown
  requiresReconciliation: boolean
  status: FinancialAccountStatus
  openingBalanceDate: Date | null
  /** [P2-06] The posted opening-balance entry, or null while the account has none. */
  openingEntryId: string | null
  createdByUid: string
  /** [P2-04] Who sent the draft for approval, so a screen can say why they cannot approve it. */
  submittedByUid: string | null
  submittedAt: Date | null
  approvedByUid: string | null
  approvedAt: Date | null
  deactivatedAt: Date | null
  deactivationReason: string | null
  archivedAt: Date | null
  pendingChange: PendingChangeView | null
  version: number
  createdAt: Date
  updatedAt: Date
}

export interface PendingChangeView {
  proposedByUid: string
  proposedAt: Date
  reason: string | null
  /** The new values, with the number masked. */
  changes: Record<string, unknown>
}

export interface SelectableAccountView {
  id: string
  accountCode: string
  displayName: string
  category: FinancialAccountCategory
  providerName: string | null
  accountNumberMasked: string | null
  currency: string
  supportedMethods: string[]
  ledgerAccountId: string
}

export interface RevisionView {
  id: string
  version: number
  action: string
  changedFields: unknown
  changedByUid: string
  reason: string | null
  createdAt: Date
}

interface LedgerRef { code: string; name: string; balance: MoneyLike; isActive?: boolean }

interface AccountRow {
  id: string
  accountCode: string
  category: FinancialAccountCategory
  displayName: string
  providerName: string | null
  providerId: string | null
  registeredName: string | null
  accountNumberEnc: string | null
  accountNumberLast4: string | null
  accountFingerprint: string | null
  branch: string | null
  custodianStaffId: string | null
  location: string | null
  currency: string
  purpose: string | null
  description: string | null
  supportedMethods: string[]
  allowedUses: FinancialAccountUse[]
  ledgerAccountId: string
  settlementAccountId: string | null
  settlementDelayDays: number | null
  expectedFeeRule: unknown
  requiresReconciliation: boolean
  status: FinancialAccountStatus
  openingBalanceDate: Date | null
  openingEntryId: string | null
  createdByUid: string
  submittedByUid: string | null
  submittedAt: Date | null
  approvedByUid: string | null
  approvedAt: Date | null
  deactivatedAt: Date | null
  deactivationReason: string | null
  archivedAt: Date | null
  pendingChange: unknown
  pendingChangeByUid: string | null
  pendingChangeAt: Date | null
  pendingChangeReason: string | null
  version: number
  createdAt: Date
  updatedAt: Date
  ledgerAccount?: LedgerRef
}

const REASON_MAX = 500
const LEDGER_CODE_LOCK = 'financial_accounts.ledger_code'
const LEDGER_GROUP = 'Current Assets'
const WITH_LEDGER = { ledgerAccount: { select: { code: true, name: true, balance: true, isActive: true } } } as const

/** The details that need an approver once an account is live. Everything else changes at once. */
const SENSITIVE_COLUMNS = [
  'accountNumberEnc', 'accountNumberLast4', 'accountFingerprint', 'providerName', 'providerId',
  'ledgerAccountId', 'supportedMethods', 'allowedUses',
] as const
type SensitiveColumn = (typeof SENSITIVE_COLUMNS)[number]

// ─────────────────────────────────────────────────────────────────────────────
// SMALL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function cleanReason(text: string | null | undefined, label: string): string {
  const value = (text ?? '').trim()
  if (!value) throw new FinancialError('VALIDATION_ERROR', 400, `${label} is required.`)
  if (value.length > REASON_MAX) throw new FinancialError('VALIDATION_ERROR', 400, `${label} must be at most ${REASON_MAX} characters.`)
  return value
}

/** Trimmed text, with blank turned into null. */
function text(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  return trimmed ? trimmed : null
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index])

const unique = <T,>(values: readonly T[]): T[] => [...new Set(values)]

function isNumberKind(category: FinancialAccountCategory): category is AccountNumberKind {
  return category === 'BANK' || category === 'MOBILE_MONEY'
}

/** The account number as a key problem: no data key means no number is stored, never a plain-text fallback. */
function rethrowConfig(err: unknown): never {
  if (err instanceof FieldCryptoConfigError) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'The finance data key (FINANCE_DATA_KEY) is not set on the server, so account numbers cannot be stored or shown yet. Ask the owner to set it.',
    )
  }
  if (err instanceof FieldCryptoError) {
    throw new FinancialError('STATE_CONFLICT', 409, 'The stored account number could not be opened with the keys this server has.')
  }
  throw err
}

function sealNumber(category: AccountNumberKind, provider: string | null, raw: string) {
  const problem = accountNumberProblem(category, raw)
  if (problem) throw new FinancialError('VALIDATION_ERROR', 422, problem)
  try {
    return {
      accountNumberEnc: encryptField(normaliseAccountNumber(category, raw), ACCOUNT_NUMBER_CONTEXT),
      accountNumberLast4: lastFour(category, raw),
      accountFingerprint: fingerprintAccountNumber(category, provider, raw),
    }
  } catch (err) {
    return rethrowConfig(err)
  }
}

function duplicateMessage(other: { accountCode: string; displayName: string; accountNumberLast4: string | null }): string {
  return `That account number is already registered as ${other.accountCode} (${other.displayName}${other.accountNumberLast4 ? ` ${maskAccountNumber(other.accountNumberLast4)}` : ''}).`
}

/** UQ-20 / UQ-21 can also decide a race between two requests. */
function uniqueViolation(err: unknown): FinancialError | null {
  if ((err as { code?: string } | null)?.code !== 'P2002') return null
  const target = String((err as { meta?: { target?: unknown } }).meta?.target ?? '')
  if (target.includes('ledgerAccountId')) {
    return new FinancialError('DUPLICATE', 409, 'That ledger account already belongs to another payment account.')
  }
  return new FinancialError('DUPLICATE', 409, 'That account number is already registered.')
}

function toView(row: AccountRow): FinancialAccountView {
  const ledger = row.ledgerAccount
  return {
    id: row.id,
    accountCode: row.accountCode,
    category: row.category,
    displayName: row.displayName,
    providerName: row.providerName,
    providerId: row.providerId,
    registeredName: row.registeredName,
    accountNumberMasked: maskAccountNumber(row.accountNumberLast4),
    branch: row.branch,
    custodianStaffId: row.custodianStaffId,
    location: row.location,
    currency: row.currency,
    purpose: row.purpose,
    description: row.description,
    supportedMethods: row.supportedMethods,
    allowedUses: row.allowedUses,
    ledgerAccountId: row.ledgerAccountId,
    ledgerAccountCode: ledger?.code ?? '',
    ledgerAccountName: ledger?.name ?? '',
    ledgerBalance: ledger ? money(ledger.balance).toFixed(2) : '0.00',
    settlementAccountId: row.settlementAccountId,
    settlementDelayDays: row.settlementDelayDays,
    expectedFeeRule: row.expectedFeeRule ?? null,
    requiresReconciliation: row.requiresReconciliation,
    status: row.status,
    openingBalanceDate: row.openingBalanceDate,
    openingEntryId: row.openingEntryId ?? null,
    createdByUid: row.createdByUid,
    submittedByUid: row.submittedByUid ?? null,
    submittedAt: row.submittedAt,
    approvedByUid: row.approvedByUid,
    approvedAt: row.approvedAt,
    deactivatedAt: row.deactivatedAt,
    deactivationReason: row.deactivationReason,
    archivedAt: row.archivedAt,
    pendingChange: pendingView(row),
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function pendingView(row: AccountRow): PendingChangeView | null {
  if (!row.pendingChange || !row.pendingChangeByUid || !row.pendingChangeAt) return null
  const raw = row.pendingChange as Record<string, unknown>
  const changes: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'accountNumberEnc' || key === 'accountFingerprint') continue
    if (key === 'accountNumberLast4') changes.accountNumberMasked = maskAccountNumber(String(value))
    else changes[key] = value
  }
  return { proposedByUid: row.pendingChangeByUid, proposedAt: row.pendingChangeAt, reason: row.pendingChangeReason, changes }
}

/** The values an audit or revision row may carry: numbers are only ever "••••1234". */
function maskedChange(column: string, value: unknown): unknown {
  if (column === 'accountNumberLast4') return maskAccountNumber(value as string | null)
  return value
}

async function loadRow(tx: FinancialTx, id: string): Promise<AccountRow> {
  const row = (await tx.financialAccount.findUnique({ where: { id }, include: WITH_LEDGER })) as unknown as AccountRow | null
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'Payment account not found.')
  return row
}

/** Claim the row at the version that was read, so two people changing it at once cannot both succeed. */
async function claim(tx: FinancialTx, row: AccountRow, data: Record<string, unknown>, extraWhere: Record<string, unknown> = {}): Promise<void> {
  let result: { count: number }
  try {
    result = await tx.financialAccount.updateMany({
      where: { id: row.id, version: row.version, ...extraWhere },
      data: { ...data, version: { increment: 1 } },
    })
  } catch (err) {
    throw uniqueViolation(err) ?? err
  }
  if (result.count !== 1) {
    throw new FinancialError('STATE_CONFLICT', 409, 'This account was changed by someone else. Reload it and try again.')
  }
}

async function addRevision(
  tx: FinancialTx, row: AccountRow, action: string, changedFields: Record<string, unknown>, actorUid: string, reason: string | null,
): Promise<void> {
  await tx.financialAccountRevision.create({
    data: { accountId: row.id, version: row.version + 1, action, changedFields: changedFields as Prisma.InputJsonValue, changedByUid: actorUid, reason },
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// CHECKS
// ─────────────────────────────────────────────────────────────────────────────

function assertMethodsAndUses(category: FinancialAccountCategory, methods: readonly string[], uses: readonly string[]): void {
  const allowed = METHODS_BY_FINANCIAL_CATEGORY[category] as readonly string[]
  const wrong = methods.filter((method) => !allowed.includes(method))
  if (wrong.length) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `A ${category.toLowerCase().replace('_', ' ')} account cannot take ${wrong.join(', ')}. It can take: ${allowed.join(', ')}.`,
    )
  }
  if (methods.length !== unique(methods).length || uses.length !== unique(uses).length) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'A method or use is listed twice.')
  }
}

/** The ledger account must be an active asset account that takes postings and belongs to no other payment account. */
async function assertLedgerUsable(tx: FinancialTx, ledgerAccountId: string, selfId: string | null): Promise<void> {
  const ledger = await tx.chartOfAccount.findUnique({
    where: { id: ledgerAccountId },
    select: { id: true, code: true, type: true, isActive: true, isPostable: true, financialAccount: { select: { id: true, accountCode: true } } },
  })
  if (!ledger) throw new FinancialError('NOT_FOUND', 404, 'Ledger account not found.')
  if (ledger.type !== 'ASSET') {
    throw new FinancialError('VALIDATION_ERROR', 422, `Account ${ledger.code} is not an asset account; a payment account's balance lives in an asset account.`)
  }
  if (!ledger.isPostable) throw new FinancialError('VALIDATION_ERROR', 422, `Account ${ledger.code} is a heading and takes no postings.`)
  if (!ledger.isActive) throw new FinancialError('VALIDATION_ERROR', 422, `Account ${ledger.code} is switched off.`)
  if (ledger.financialAccount && ledger.financialAccount.id !== selfId) {
    throw new FinancialError('DUPLICATE', 409, `Account ${ledger.code} already belongs to payment account ${ledger.financialAccount.accountCode}.`)
  }
}

async function assertSettlementAccount(tx: FinancialTx, settlementAccountId: string | null | undefined, selfId: string | null): Promise<void> {
  if (!settlementAccountId) return
  if (selfId && settlementAccountId === selfId) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'An account cannot settle into itself.')
  }
  const target = await tx.financialAccount.findUnique({ where: { id: settlementAccountId }, select: { id: true, status: true } })
  if (!target) throw new FinancialError('NOT_FOUND', 404, 'Settlement account not found.')
  if (target.status === 'ARCHIVED') throw new FinancialError('VALIDATION_ERROR', 422, 'The settlement account is archived.')
}

async function assertCustodian(tx: FinancialTx, custodianStaffId: string | null | undefined): Promise<void> {
  if (!custodianStaffId) return
  const staff = await tx.staffProfile.findUnique({ where: { id: custodianStaffId }, select: { id: true } })
  if (!staff) throw new FinancialError('NOT_FOUND', 404, 'Custodian not found.')
}

async function resolveProvider(
  tx: FinancialTx, category: FinancialAccountCategory, providerId: string | null | undefined, providerName: string | null | undefined,
): Promise<{ providerId: string | null; providerName: string | null }> {
  if (providerId) {
    const provider = await tx.financialProvider.findUnique({ where: { id: providerId } })
    if (!provider || !provider.isActive) throw new FinancialError('NOT_FOUND', 404, 'Provider not found.')
    if (provider.category !== category) {
      throw new FinancialError('VALIDATION_ERROR', 422, `${provider.name} is not a ${category.toLowerCase().replace('_', ' ')} provider.`)
    }
    return { providerId: provider.id, providerName: provider.name }
  }
  return { providerId: null, providerName: text(providerName) }
}

async function assertNotDuplicate(tx: FinancialTx, fingerprint: string, selfId: string | null): Promise<void> {
  const other = await tx.financialAccount.findFirst({
    where: { accountFingerprint: fingerprint, status: { not: 'ARCHIVED' }, ...(selfId ? { id: { not: selfId } } : {}) },
    select: { accountCode: true, displayName: true, accountNumberLast4: true },
  })
  if (other) throw new FinancialError('DUPLICATE', 409, duplicateMessage(other))
}

/** The lowest free code in the category's range. The lock makes two simultaneous creations take different codes. */
async function nextLedgerCode(tx: FinancialTx, category: FinancialAccountCategory): Promise<string> {
  await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${LEDGER_CODE_LOCK}, 0))) AS "code_lock"`
  const range = REGISTRY_CODE_RANGES[category]
  const taken = new Set(
    (await tx.chartOfAccount.findMany({
      where: { code: { gte: String(range.from), lte: String(range.to) } },
      select: { code: true },
    })).map((row: { code: string }) => row.code),
  )
  for (let code = range.from; code <= range.to; code += 1) {
    if (!taken.has(String(code))) return String(code)
  }
  throw new FinancialError('STATE_CONFLICT', 409, `All ledger codes ${range.from}–${range.to} for this kind of account are taken. Choose an existing ledger account instead.`)
}

/** What must be filled in before an account goes for approval. */
function readinessProblems(row: Pick<AccountRow,
  'category' | 'displayName' | 'providerName' | 'accountNumberEnc' | 'registeredName' | 'custodianStaffId' |
  'supportedMethods' | 'allowedUses' | 'settlementAccountId'>): string[] {
  const problems: string[] = []
  if (!row.displayName.trim()) problems.push('a name')
  if (isNumberKind(row.category)) {
    if (!row.providerName) problems.push(row.category === 'BANK' ? 'the bank' : 'the mobile money operator')
    if (!row.accountNumberEnc) problems.push(row.category === 'BANK' ? 'the account number' : 'the wallet number')
    if (!row.registeredName) problems.push('the name the account is registered in')
  }
  if (row.category === 'CASH' && !row.custodianStaffId) problems.push('who holds the cash (custodian)')
  if (row.category === 'CLEARING' && !row.settlementAccountId) problems.push('the account it settles into')
  if (row.supportedMethods.length === 0) problems.push('at least one payment method')
  if (row.allowedUses.length === 0) problems.push('at least one use')
  return problems
}

function assertReady(row: Parameters<typeof readinessProblems>[0]): void {
  const problems = readinessProblems(row)
  if (problems.length) {
    throw new FinancialError('VALIDATION_ERROR', 422, `Before this account can go for approval it needs ${problems.join(', ')}.`, { missing: problems })
  }
}

/** Why an account cannot be archived. */
export async function archiveBlockers(tx: FinancialTx, row: AccountRow): Promise<string[]> {
  const blockers: string[] = []
  const ledger = await tx.chartOfAccount.findUnique({ where: { id: row.ledgerAccountId }, select: { code: true, balance: true } })
  if (ledger && !isZero(ledger.balance)) {
    blockers.push(`Ledger account ${ledger.code} still has a balance of ${money(ledger.balance).toFixed(2)}. Move it out first.`)
  }
  const drafts = await tx.journalLine.count({ where: { accountId: row.ledgerAccountId, journalEntry: { status: 'DRAFT' } } })
  if (drafts > 0) blockers.push(`${drafts} draft journal ${drafts === 1 ? 'entry touches' : 'entries touch'} the ledger account. Post or discard ${drafts === 1 ? 'it' : 'them'} first.`)
  if (row.pendingChange) blockers.push('A change to this account is waiting for approval. Approve or reject it first.')
  const opening = await tx.openingBalance.count({ where: { financialAccountId: row.id, status: 'PENDING' } })
  if (opening > 0) blockers.push('An opening balance for this account is waiting for approval. Approve or reject it first.')
  const settlesInto = await tx.financialAccount.findMany({
    where: { settlementAccountId: row.id, status: { not: 'ARCHIVED' } },
    select: { accountCode: true, displayName: true },
  })
  for (const other of settlesInto) blockers.push(`${other.accountCode} (${other.displayName}) settles into this account. Point it somewhere else first.`)
  // [P7-01] Money still on its way out of or into the account.
  const transfers = await tx.accountTransfer.findMany({
    where: { OR: [{ fromAccountId: row.id }, { toAccountId: row.id }], status: { in: [...OPEN_TRANSFER_STATUSES] } },
    select: { transferNumber: true },
    orderBy: { transferNumber: 'asc' },
    take: 5,
  })
  for (const transfer of transfers) blockers.push(`Transfer ${transfer.transferNumber} is not finished. Complete or withdraw it first.`)
  // [P7-02] Lines of an imported statement that no one has matched, excluded or booked yet.
  const openLines = await tx.statementLine.count({
    where: { financialAccountId: row.id, isSplit: false, matchStatus: { in: ['UNMATCHED', 'SUGGESTED'] }, import: { status: 'IMPORTED' } },
  })
  // [P7-04] A cash count whose difference High Rank has not decided yet.
  const counts = await tx.cashCount.findMany({
    where: { financialAccountId: row.id, status: 'IN_REVIEW' }, select: { countNumber: true },
  })
  for (const count of counts) blockers.push(`Cash count ${count.countNumber} is waiting for approval. Approve, reject or withdraw it first.`)
  if (openLines > 0) {
    blockers.push(`${openLines} statement ${openLines === 1 ? 'line is' : 'lines are'} not matched yet. Match, exclude or book ${openLines === 1 ? 'it' : 'them'} first.`)
  }
  return blockers
}

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

export interface ListFinancialAccountsFilter {
  category?: FinancialAccountCategory
  status?: FinancialAccountStatus
  q?: string
}

export async function listAccounts(filter: ListFinancialAccountsFilter = {}): Promise<FinancialAccountView[]> {
  const q = (filter.q ?? '').trim()
  const rows = await prisma.financialAccount.findMany({
    where: {
      ...(filter.category ? { category: filter.category } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(q
        ? {
            OR: [
              { displayName: { contains: q, mode: 'insensitive' } },
              { providerName: { contains: q, mode: 'insensitive' } },
              { registeredName: { contains: q, mode: 'insensitive' } },
              { accountCode: { contains: q, mode: 'insensitive' } },
              { accountNumberLast4: q },
            ],
          }
        : {}),
    },
    include: WITH_LEDGER,
    orderBy: { accountCode: 'asc' },
  })
  return (rows as unknown as AccountRow[]).map(toView)
}

export async function getAccount(id: string): Promise<FinancialAccountView> {
  const row = (await prisma.financialAccount.findUnique({ where: { id }, include: WITH_LEDGER })) as unknown as AccountRow | null
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'Payment account not found.')
  return toView(row)
}

export async function listRevisions(id: string): Promise<RevisionView[]> {
  const exists = await prisma.financialAccount.findUnique({ where: { id }, select: { id: true } })
  if (!exists) throw new FinancialError('NOT_FOUND', 404, 'Payment account not found.')
  return (await prisma.financialAccountRevision.findMany({ where: { accountId: id }, orderBy: { version: 'desc' } })) as RevisionView[]
}

export async function listProviders(category?: FinancialAccountCategory): Promise<Array<{ id: string; name: string; category: FinancialAccountCategory }>> {
  return prisma.financialProvider.findMany({
    where: { isActive: true, ...(category ? { category } : {}) },
    select: { id: true, name: true, category: true },
    orderBy: [{ category: 'asc' }, { name: 'asc' }],
  })
}

/**
 * The pick-list a payment screen reads. Only ACTIVE accounts that are open for the workflow, take the method and hold
 * the currency. A draft, an inactive account or an archived one is never offered.
 */
export async function listSelectable(
  query: { use: FinancialAccountUse; method?: string; currency?: string; incoming?: boolean },
): Promise<SelectableAccountView[]> {
  // [P7-01] Cheques are received into a clearing account (cash control on) and are never paid out of one.
  // [I-509] `incoming` asks for money coming back on a use that normally pays out (a staff loan repayment).
  const incoming = query.incoming === true
  const receiving = incoming || (CHEQUE_RECEIVING_USES as readonly string[]).includes(query.use)
  const chequeInClearing = incoming && (await chequeNeedsClearing('CHEQUE'))
  const clearingOnly = !incoming && receiving && query.method !== undefined && (await chequeNeedsClearing(query.method))
  const noClearing = !receiving && query.method === 'CHEQUE'
  const rows = await prisma.financialAccount.findMany({
    where: {
      ...(clearingOnly ? { category: 'CLEARING' as const } : {}),
      ...(noClearing ? { category: { not: 'CLEARING' as const } } : {}),
      status: 'ACTIVE',
      currency: query.currency ?? 'MWK',
      ...(chequeInClearing
        ? { OR: [{ allowedUses: { has: query.use } }, { category: 'CLEARING' as const, allowedUses: { hasSome: [...CHEQUE_RECEIVING_USES] } }] }
        : { allowedUses: { has: query.use } }),
      ...(query.method ? { supportedMethods: { has: query.method as PaymentMethod } } : {}),
    },
    select: {
      id: true, accountCode: true, displayName: true, category: true, providerName: true, accountNumberLast4: true,
      currency: true, supportedMethods: true, ledgerAccountId: true,
    },
    orderBy: { accountCode: 'asc' },
  })
  const offered = chequeInClearing
    ? (rows as unknown as AccountRow[]).map((row) => ({
        ...row,
        supportedMethods: row.category === 'CLEARING'
          ? row.supportedMethods.filter((m) => m === 'CHEQUE')
          : row.supportedMethods.filter((m) => m !== 'CHEQUE'),
      })).filter((row) => row.supportedMethods.length > 0)
    : (rows as unknown as AccountRow[])
  return offered.map((row) => ({
    id: row.id,
    accountCode: row.accountCode,
    displayName: row.displayName,
    category: row.category,
    providerName: row.providerName,
    accountNumberMasked: maskAccountNumber(row.accountNumberLast4),
    currency: row.currency,
    supportedMethods: row.supportedMethods,
    ledgerAccountId: row.ledgerAccountId,
  }))
}

/** Is this number already registered (live or draft)? The answer names the account but shows only the last four. */
export async function checkDuplicate(
  input: { category: AccountNumberKind; providerName?: string | null; accountNumber: string; excludeId?: string },
): Promise<{ duplicate: false } | { duplicate: true; account: { id: string; accountCode: string; displayName: string; status: FinancialAccountStatus; accountNumberMasked: string | null } }> {
  const problem = accountNumberProblem(input.category, input.accountNumber)
  if (problem) throw new FinancialError('VALIDATION_ERROR', 422, problem)
  let fingerprint: string
  try {
    fingerprint = fingerprintAccountNumber(input.category, text(input.providerName), input.accountNumber)
  } catch (err) {
    return rethrowConfig(err)
  }
  const other = await prisma.financialAccount.findFirst({
    where: { accountFingerprint: fingerprint, status: { not: 'ARCHIVED' }, ...(input.excludeId ? { id: { not: input.excludeId } } : {}) },
    select: { id: true, accountCode: true, displayName: true, status: true, accountNumberLast4: true },
  })
  if (!other) return { duplicate: false }
  return {
    duplicate: true,
    account: { id: other.id, accountCode: other.accountCode, displayName: other.displayName, status: other.status as FinancialAccountStatus, accountNumberMasked: maskAccountNumber(other.accountNumberLast4) },
  }
}

export interface AccountTransactionView {
  journalEntryId: string
  entryNumber: string
  entryDate: Date
  reference: string
  description: string
  /** Money into the account (a debit on its asset ledger account), as text with two decimals. */
  moneyIn: string
  moneyOut: string
}

const TRANSACTIONS_SHOWN = 25

/** [P2-04] The latest posted lines on the account's ledger account, newest first. Drafts are not money yet. */
export async function listTransactions(id: string): Promise<AccountTransactionView[]> {
  const account = await prisma.financialAccount.findUnique({ where: { id }, select: { ledgerAccountId: true } })
  if (!account) throw new FinancialError('NOT_FOUND', 404, 'Payment account not found.')
  const lines = await prisma.journalLine.findMany({
    where: { accountId: account.ledgerAccountId, journalEntry: { isPosted: true } },
    include: { journalEntry: { select: { id: true, entryNumber: true, entryDate: true, reference: true, description: true } } },
    orderBy: [{ journalEntry: { entryDate: 'desc' } }, { journalEntry: { entryNumber: 'desc' } }, { lineNumber: 'asc' }],
    take: TRANSACTIONS_SHOWN,
  })
  return lines.map((line) => ({
    journalEntryId: line.journalEntry.id,
    entryNumber: line.journalEntry.entryNumber,
    entryDate: line.journalEntry.entryDate,
    reference: line.journalEntry.reference,
    description: line.journalEntry.description,
    moneyIn: money(line.debit).toFixed(2),
    moneyOut: money(line.credit).toFixed(2),
  }))
}

/** The full account number. Written to the audit log every time it is shown. */
export async function getAccountDetails(id: string, actorUid: string): Promise<{ id: string; accountCode: string; accountNumber: string | null }> {
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const row = await loadRow(tx, id)
    let accountNumber: string | null = null
    if (row.accountNumberEnc) {
      try {
        accountNumber = decryptField(row.accountNumberEnc, ACCOUNT_NUMBER_CONTEXT)
      } catch (err) {
        return rethrowConfig(err)
      }
    }
    await recordFinancial(tx, {
      action: 'financialAccount.details_revealed', entityType: 'FinancialAccount', entityId: id, actorUid,
      after: { accountCode: row.accountCode, accountNumberLast4: row.accountNumberLast4 },
    })
    return { id, accountCode: row.accountCode, accountNumber }
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// CREATE
// ─────────────────────────────────────────────────────────────────────────────

export async function createAccount(input: CreateFinancialAccountInput, actorUid: string): Promise<FinancialAccountView> {
  const id = await runFinancialTransaction({ actorUid }, async (tx) => {
    const displayName = input.displayName.trim()
    const supportedMethods = unique(input.supportedMethods ?? [])
    const allowedUses = unique(input.allowedUses ?? [])
    assertMethodsAndUses(input.category, supportedMethods, allowedUses)

    if (!isNumberKind(input.category) && input.accountNumber) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Only bank and mobile money accounts have an account number.')
    }
    const provider = isNumberKind(input.category)
      ? await resolveProvider(tx, input.category, input.providerId, input.providerName)
      : { providerId: null, providerName: text(input.providerName) }
    await assertCustodian(tx, input.custodianStaffId)
    await assertSettlementAccount(tx, input.settlementAccountId, null)

    const sealed = input.accountNumber && isNumberKind(input.category)
      ? sealNumber(input.category, provider.providerName, input.accountNumber)
      : null
    if (sealed) await assertNotDuplicate(tx, sealed.accountFingerprint, null)

    // The ledger account: made here in the category's range, or an existing asset account that is free.
    let ledgerAccountId: string
    let ledgerCode: string
    let ledgerCreated = false
    if (input.ledger.mode === 'existing') {
      await assertLedgerUsable(tx, input.ledger.ledgerAccountId, null)
      ledgerAccountId = input.ledger.ledgerAccountId
      ledgerCode = (await tx.chartOfAccount.findUnique({ where: { id: ledgerAccountId }, select: { code: true } }))?.code ?? ''
    } else {
      ledgerCode = await nextLedgerCode(tx, input.category)
      const made = await chartService.createAccount(
        { code: ledgerCode, name: displayName, type: 'ASSET', statementSection: 'CURRENT_ASSET', category: LEDGER_GROUP },
        actorUid, { viaRegistry: true }, tx,
      )
      ledgerAccountId = made.id
      ledgerCreated = true
    }

    let created: AccountRow
    try {
      created = (await tx.financialAccount.create({
        data: {
          category: input.category,
          displayName,
          providerName: provider.providerName,
          providerId: provider.providerId,
          registeredName: text(input.registeredName),
          ...(sealed ?? {}),
          branch: text(input.branch),
          custodianStaffId: input.custodianStaffId ?? null,
          location: text(input.location),
          currency: input.currency ?? 'MWK',
          purpose: text(input.purpose),
          description: text(input.description),
          supportedMethods: supportedMethods as never,
          allowedUses: allowedUses as never,
          ledgerAccountId,
          settlementAccountId: input.settlementAccountId ?? null,
          settlementDelayDays: input.settlementDelayDays ?? null,
          ...(input.expectedFeeRule ? { expectedFeeRule: input.expectedFeeRule as Prisma.InputJsonValue } : {}),
          requiresReconciliation: input.requiresReconciliation ?? true,
          openingBalanceDate: input.openingBalanceDate ?? null,
          status: 'DRAFT',
          createdByUid: actorUid,
        },
      })) as unknown as AccountRow
    } catch (err) {
      throw uniqueViolation(err) ?? err
    }

    await tx.financialAccountRevision.create({
      data: {
        accountId: created.id, version: 1, action: 'created', changedByUid: actorUid, reason: null,
        changedFields: {
          category: input.category, displayName, providerName: provider.providerName,
          accountNumberLast4: maskAccountNumber(created.accountNumberLast4), ledgerAccountCode: ledgerCode, ledgerCreated,
        } as Prisma.InputJsonValue,
      },
    })
    await recordFinancial(tx, {
      action: 'financialAccount.created', entityType: 'FinancialAccount', entityId: created.id, actorUid,
      after: {
        accountCode: created.accountCode, category: input.category, displayName, providerName: provider.providerName,
        accountNumberLast4: created.accountNumberLast4, ledgerAccountCode: ledgerCode, ledgerCreated, status: 'DRAFT',
      },
    })
    return created.id
  })
  return getAccount(id)
}

// ─────────────────────────────────────────────────────────────────────────────
// EDIT
// ─────────────────────────────────────────────────────────────────────────────

interface EditPlan {
  /** Column → new value, for details that apply at once. */
  direct: Record<string, unknown>
  /** Column → new value, for sensitive details of a live account (they wait for approval). */
  sensitive: Record<string, unknown>
  /** Column → { from, to }, for the revision. Numbers are masked. */
  changed: Record<string, { from: unknown; to: unknown }>
  renamedTo: string | null
}

async function planEdit(tx: FinancialTx, row: AccountRow, patch: UpdateFinancialAccountInput): Promise<EditPlan> {
  const direct: Record<string, unknown> = {}
  const sensitive: Record<string, unknown> = {}
  const changed: Record<string, { from: unknown; to: unknown }> = {}
  const live = row.status !== 'DRAFT'
  const put = (column: string, from: unknown, to: unknown, isSensitive: boolean, target?: Record<string, unknown>) => {
    ;(target ?? (isSensitive && live ? sensitive : direct))[column] = to
    changed[column] = { from: maskedChange(column, from), to: maskedChange(column, to) }
  }
  const simple = <K extends keyof AccountRow>(column: K, next: AccountRow[K] | undefined) => {
    if (next === undefined) return
    if (JSON.stringify(next) !== JSON.stringify(row[column])) put(column as string, row[column], next, false)
  }

  let displayName: string | undefined
  if (patch.displayName !== undefined) {
    displayName = patch.displayName.trim()
    if (!displayName) throw new FinancialError('VALIDATION_ERROR', 400, 'The account needs a name.')
  }
  simple('displayName', displayName)
  if (patch.registeredName !== undefined) simple('registeredName', text(patch.registeredName))
  if (patch.branch !== undefined) simple('branch', text(patch.branch))
  if (patch.location !== undefined) simple('location', text(patch.location))
  if (patch.purpose !== undefined) simple('purpose', text(patch.purpose))
  if (patch.description !== undefined) simple('description', text(patch.description))
  if (patch.currency !== undefined) simple('currency', patch.currency)
  if (patch.requiresReconciliation !== undefined) simple('requiresReconciliation', patch.requiresReconciliation)
  if (patch.settlementDelayDays !== undefined) simple('settlementDelayDays', patch.settlementDelayDays)
  if (patch.expectedFeeRule !== undefined) simple('expectedFeeRule', patch.expectedFeeRule)
  if (patch.openingBalanceDate !== undefined) {
    const next = patch.openingBalanceDate
    if ((next?.getTime() ?? null) !== (row.openingBalanceDate?.getTime() ?? null)) {
      // [P2-06] Once the opening balance is posted, its date is part of the ledger.
      if (row.openingEntryId) {
        throw new FinancialError('STATE_CONFLICT', 409, 'The opening balance has been posted, so its date cannot be changed.')
      }
      put('openingBalanceDate', row.openingBalanceDate, next, false)
    }
  }
  if (patch.custodianStaffId !== undefined && patch.custodianStaffId !== row.custodianStaffId) {
    await assertCustodian(tx, patch.custodianStaffId)
    put('custodianStaffId', row.custodianStaffId, patch.custodianStaffId, false)
  }
  if (patch.settlementAccountId !== undefined && patch.settlementAccountId !== row.settlementAccountId) {
    await assertSettlementAccount(tx, patch.settlementAccountId, row.id)
    put('settlementAccountId', row.settlementAccountId, patch.settlementAccountId, false)
  }

  // Sensitive: methods, uses, provider, number, ledger link.
  const methods = patch.supportedMethods !== undefined ? unique(patch.supportedMethods) : row.supportedMethods
  const uses = patch.allowedUses !== undefined ? unique(patch.allowedUses) : row.allowedUses
  assertMethodsAndUses(row.category, methods, uses)
  if (patch.supportedMethods !== undefined && !sameSet(methods, row.supportedMethods)) put('supportedMethods', row.supportedMethods, methods, true)
  if (patch.allowedUses !== undefined && !sameSet(uses, row.allowedUses)) put('allowedUses', row.allowedUses, uses, true)

  let provider = { providerId: row.providerId, providerName: row.providerName }
  const providerTouched = patch.providerId !== undefined || patch.providerName !== undefined
  if (providerTouched) {
    if (!isNumberKind(row.category)) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Only bank and mobile money accounts have a provider.')
    }
    provider = await resolveProvider(
      tx, row.category,
      patch.providerId !== undefined ? patch.providerId : (patch.providerName !== undefined ? null : row.providerId),
      patch.providerName !== undefined ? patch.providerName : row.providerName,
    )
    if (provider.providerName !== row.providerName) put('providerName', row.providerName, provider.providerName, true)
    if (provider.providerId !== row.providerId) put('providerId', row.providerId, provider.providerId, true)
  }

  if (patch.accountNumber !== undefined && !isNumberKind(row.category)) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'Only bank and mobile money accounts have an account number.')
  }
  if (isNumberKind(row.category) && (patch.accountNumber !== undefined || (providerTouched && row.category === 'BANK' && row.accountNumberEnc))) {
    // The fingerprint depends on the bank, so a changed bank needs the number again: the new one, or the stored one.
    let rawNumber = patch.accountNumber
    if (rawNumber === undefined && row.accountNumberEnc) {
      try {
        rawNumber = decryptField(row.accountNumberEnc, ACCOUNT_NUMBER_CONTEXT)
      } catch (err) {
        return rethrowConfig(err)
      }
    }
    if (rawNumber !== undefined) {
      const sealed = sealNumber(row.category, provider.providerName, rawNumber)
      if (sealed.accountFingerprint !== row.accountFingerprint) {
        await assertNotDuplicate(tx, sealed.accountFingerprint, row.id)
        put('accountNumberLast4', row.accountNumberLast4, sealed.accountNumberLast4, true)
        const target = live ? sensitive : direct
        target.accountNumberEnc = sealed.accountNumberEnc
        target.accountFingerprint = sealed.accountFingerprint
      }
    }
  }

  if (patch.ledgerAccountId !== undefined && patch.ledgerAccountId !== row.ledgerAccountId) {
    await assertLedgerUsable(tx, patch.ledgerAccountId, row.id)
    await assertLedgerMovable(tx, row)
    put('ledgerAccountId', row.ledgerAccountId, patch.ledgerAccountId, true)
  }

  return { direct, sensitive, changed, renamedTo: displayName && displayName !== row.displayName ? displayName : null }
}

/** TRG-10 would refuse it anyway; this says why in words. */
async function assertLedgerMovable(tx: FinancialTx, row: AccountRow): Promise<void> {
  const postings = await tx.journalLine.count({ where: { accountId: row.ledgerAccountId } })
  if (postings > 0) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'The current ledger account already has postings, so the link cannot move. Use a reclassification entry to move the balance instead.',
    )
  }
}

export async function updateAccount(id: string, patch: UpdateFinancialAccountInput, actorUid: string): Promise<FinancialAccountView> {
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const row = await loadRow(tx, id)
    if (row.status === 'ARCHIVED') throw new FinancialError('STATE_CONFLICT', 409, 'An archived account is kept as it was and cannot be edited.')

    const plan = await planEdit(tx, row, patch)
    const hasSensitive = Object.keys(plan.sensitive).length > 0
    if (Object.keys(plan.changed).length === 0) throw new FinancialError('VALIDATION_ERROR', 400, 'Nothing to change.')

    let reason: string | null = text(patch.reason)
    if (hasSensitive) {
      reason = cleanReason(patch.reason, 'A reason for this change')
      if (row.pendingChange) {
        throw new FinancialError('STATE_CONFLICT', 409, 'Another change to this account is waiting for approval. Approve or reject it first.')
      }
    }

    const data: Record<string, unknown> = { ...plan.direct }
    // A draft edited after it was submitted goes back to being a draft: the approver sees what was submitted.
    if (row.status === 'DRAFT' && row.submittedAt) {
      data.submittedAt = null
      data.submittedByUid = null
    }
    if (hasSensitive) {
      data.pendingChange = plan.sensitive as Prisma.InputJsonValue
      data.pendingChangeByUid = actorUid
      data.pendingChangeAt = new Date()
      data.pendingChangeReason = reason
    }
    await claim(tx, row, data)

    // The ledger account keeps the payment account's name while it is one the registry made.
    let ledgerRenamed = false
    if (plan.renamedTo && row.ledgerAccount) {
      const ledger = await tx.chartOfAccount.findUnique({ where: { id: row.ledgerAccountId }, select: { code: true, isSystem: true } })
      if (ledger && !ledger.isSystem && isRegistryCode(ledger.code)) {
        await tx.chartOfAccount.update({ where: { id: row.ledgerAccountId }, data: { name: plan.renamedTo } })
        ledgerRenamed = true
      }
    }

    const marked = Object.fromEntries(
      Object.entries(plan.changed).map(([column, change]) => [column, SENSITIVE_COLUMNS.includes(column as SensitiveColumn) && hasSensitive ? { ...change, pending: true } : change]),
    )
    await addRevision(tx, row, hasSensitive ? 'change_proposed' : 'updated', { ...marked, ...(ledgerRenamed ? { ledgerRenamed: true } : {}) }, actorUid, reason)
    await recordFinancial(tx, {
      action: hasSensitive ? 'financialAccount.change_proposed' : 'financialAccount.updated',
      entityType: 'FinancialAccount', entityId: id, actorUid, reason: reason ?? undefined,
      before: { accountCode: row.accountCode, version: row.version },
      after: { accountCode: row.accountCode, version: row.version + 1, changed: marked },
    })
  })
  return getAccount(id)
}

/** Approve or reject a pending change to a live account. Not by the person who proposed it. */
export async function decidePendingChange(
  id: string, decision: 'APPROVE' | 'REJECT', note: string | null | undefined, actorUid: string,
): Promise<FinancialAccountView> {
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const row = await loadRow(tx, id)
    if (!row.pendingChange || !row.pendingChangeByUid) {
      throw new FinancialError('STATE_CONFLICT', 409, 'There is no change waiting for approval on this account.')
    }
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, row.pendingChangeByUid),
      'You proposed this change, so another approver must decide it.',
    )
    const why = decision === 'REJECT' ? cleanReason(note, 'A reason for rejecting') : text(note)
    const cleared = {
      pendingChange: Prisma.DbNull, pendingChangeByUid: null, pendingChangeAt: null, pendingChangeReason: null,
    }

    if (decision === 'REJECT') {
      await claim(tx, row, cleared, { pendingChangeByUid: row.pendingChangeByUid })
      await addRevision(tx, row, 'change_rejected', { rejected: Object.keys(row.pendingChange as object).filter((key) => key !== 'accountNumberEnc' && key !== 'accountFingerprint') }, actorUid, why)
      await recordFinancial(tx, {
        action: 'financialAccount.change_rejected', entityType: 'FinancialAccount', entityId: id, actorUid, reason: why ?? undefined,
        after: { accountCode: row.accountCode, version: row.version + 1 },
      })
      return
    }

    // The world may have moved since it was proposed: check the new values again.
    const pending = row.pendingChange as Partial<Record<SensitiveColumn, unknown>>
    const data: Record<string, unknown> = {}
    const changed: Record<string, unknown> = {}
    for (const column of SENSITIVE_COLUMNS) {
      if (!(column in pending)) continue
      data[column] = pending[column]
      changed[column] = maskedChange(column, pending[column])
    }
    if (typeof pending.accountFingerprint === 'string') await assertNotDuplicate(tx, pending.accountFingerprint, row.id)
    if (typeof pending.ledgerAccountId === 'string') {
      await assertLedgerUsable(tx, pending.ledgerAccountId, row.id)
      await assertLedgerMovable(tx, row)
    }
    if (pending.supportedMethods || pending.allowedUses) {
      assertMethodsAndUses(
        row.category,
        (pending.supportedMethods as string[] | undefined) ?? row.supportedMethods,
        (pending.allowedUses as string[] | undefined) ?? row.allowedUses,
      )
    }
    await claim(tx, row, { ...data, ...cleared }, { pendingChangeByUid: row.pendingChangeByUid })
    await addRevision(tx, row, 'change_approved', changed, actorUid, why)
    await recordFinancial(tx, {
      action: 'financialAccount.change_approved', entityType: 'FinancialAccount', entityId: id, actorUid, reason: why ?? undefined,
      before: { accountCode: row.accountCode, version: row.version },
      after: { accountCode: row.accountCode, version: row.version + 1, changed },
    })
  })
  return getAccount(id)
}

// ─────────────────────────────────────────────────────────────────────────────
// LIFECYCLE  (SM-18)
// ─────────────────────────────────────────────────────────────────────────────

async function lifecycleStep(
  id: string,
  actorUid: string,
  step: (tx: FinancialTx, row: AccountRow) => Promise<{
    data: Record<string, unknown>
    extraWhere?: Record<string, unknown>
    action: string
    revisionAction: string
    reason?: string | null
    after?: Record<string, unknown>
  }>,
): Promise<FinancialAccountView> {
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const row = await loadRow(tx, id)
    const done = await step(tx, row)
    await claim(tx, row, done.data, done.extraWhere)
    await addRevision(tx, row, done.revisionAction, { status: { from: row.status, to: (done.data.status as string | undefined) ?? row.status } }, actorUid, done.reason ?? null)
    await recordFinancial(tx, {
      action: done.action, entityType: 'FinancialAccount', entityId: id, actorUid, reason: done.reason ?? undefined,
      before: { accountCode: row.accountCode, status: row.status },
      after: { accountCode: row.accountCode, status: (done.data.status as string | undefined) ?? row.status, ...done.after },
    })
  })
  return getAccount(id)
}

/** The preparer sends a complete draft for approval. */
export function submitAccount(id: string, actorUid: string): Promise<FinancialAccountView> {
  return lifecycleStep(id, actorUid, async (tx, row) => {
    if (row.status !== 'DRAFT') throw new FinancialError('STATE_CONFLICT', 409, 'Only a draft can be submitted for approval.')
    if (row.submittedAt) throw new FinancialError('STATE_CONFLICT', 409, 'This account is already waiting for approval.')
    assertReady(row)
    await assertLedgerUsable(tx, row.ledgerAccountId, row.id)
    return {
      data: { submittedByUid: actorUid, submittedAt: new Date() },
      extraWhere: { status: 'DRAFT', submittedAt: null },
      action: 'financialAccount.submitted', revisionAction: 'submitted',
    }
  })
}

/** Approve (→ ACTIVE) or send a submitted draft back. Not by the person who created or submitted it (SoD-01). */
export function decideDraft(
  id: string, decision: 'APPROVE' | 'REJECT', note: string | null | undefined, actorUid: string,
): Promise<FinancialAccountView> {
  return lifecycleStep(id, actorUid, async (tx, row) => {
    if (row.status !== 'DRAFT' || !row.submittedAt) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This account is not waiting for approval.')
    }
    const actor = await resolvePerson(tx, actorUid)
    assertSegregation('SoD-01', actor, await resolvePerson(tx, row.createdByUid), 'You created this account, so another approver must approve it.')
    if (row.submittedByUid) {
      assertSegregation('SoD-01', actor, await resolvePerson(tx, row.submittedByUid), 'You submitted this account, so another approver must approve it.')
    }
    const why = decision === 'REJECT' ? cleanReason(note, 'A reason for sending it back') : text(note)

    if (decision === 'REJECT') {
      return {
        data: { submittedByUid: null, submittedAt: null },
        extraWhere: { status: 'DRAFT', submittedAt: { not: null } },
        action: 'financialAccount.rejected', revisionAction: 'rejected', reason: why,
      }
    }
    assertReady(row)
    await assertLedgerUsable(tx, row.ledgerAccountId, row.id)
    return {
      data: { status: 'ACTIVE', approvedByUid: actorUid, approvedAt: new Date() },
      extraWhere: { status: 'DRAFT', submittedAt: { not: null } },
      action: 'financialAccount.approved', revisionAction: 'approved', reason: why,
    }
  })
}

export function deactivateAccount(id: string, reason: string, actorUid: string): Promise<FinancialAccountView> {
  return lifecycleStep(id, actorUid, async (_tx, row) => {
    const why = cleanReason(reason, 'A reason')
    if (row.status !== 'ACTIVE') throw new FinancialError('STATE_CONFLICT', 409, 'Only an active account can be deactivated.')
    return {
      data: { status: 'INACTIVE', deactivatedAt: new Date(), deactivatedByUid: actorUid, deactivationReason: why },
      extraWhere: { status: 'ACTIVE' },
      action: 'financialAccount.deactivated', revisionAction: 'deactivated', reason: why,
    }
  })
}

/** Reopen an inactive account. This is an approval, so not the creator (SoD-01). */
export function activateAccount(id: string, reason: string | null | undefined, actorUid: string): Promise<FinancialAccountView> {
  return lifecycleStep(id, actorUid, async (tx, row) => {
    if (row.status !== 'INACTIVE') throw new FinancialError('STATE_CONFLICT', 409, 'Only an inactive account can be activated.')
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, row.createdByUid),
      'You created this account, so another approver must reactivate it.',
    )
    await assertLedgerUsable(tx, row.ledgerAccountId, row.id)
    return {
      data: { status: 'ACTIVE', deactivatedAt: null, deactivatedByUid: null, deactivationReason: null },
      extraWhere: { status: 'INACTIVE' },
      action: 'financialAccount.activated', revisionAction: 'activated', reason: text(reason),
    }
  })
}

/** Retire an account for good. Its record, its revisions and its ledger account stay. */
export function archiveAccount(id: string, reason: string, actorUid: string): Promise<FinancialAccountView> {
  return lifecycleStep(id, actorUid, async (tx, row) => {
    const why = cleanReason(reason, 'A reason')
    if (row.status === 'ARCHIVED') throw new FinancialError('STATE_CONFLICT', 409, 'This account is already archived.')
    if (row.status === 'ACTIVE') throw new FinancialError('STATE_CONFLICT', 409, 'Deactivate the account first, then archive it.')
    const blockers = await archiveBlockers(tx, row)
    if (blockers.length) {
      throw new FinancialError('ARCHIVE_BLOCKED', 409, `This account cannot be archived yet. ${blockers.join(' ')}`, { blockers })
    }
    return {
      data: { status: 'ARCHIVED', archivedAt: new Date(), archivedByUid: actorUid },
      extraWhere: { status: { in: ['DRAFT', 'INACTIVE'] } },
      action: 'financialAccount.archived', revisionAction: 'archived', reason: why,
    }
  })
}
