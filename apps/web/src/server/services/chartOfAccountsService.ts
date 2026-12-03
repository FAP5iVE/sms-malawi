/**
 * apps/web/src/server/services/chartOfAccountsService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-01 (D-13; Part 3 §5.1).
 * [PURPOSE]: Reading and maintaining the chart of accounts: list with the parent, section and use of each account,
 *   create, edit, switch off and back on. The ledger itself (journal entries, balances) stays in accountingService.
 *
 * Rules kept here:
 *   - A code is four digits and its first digit says the type (1 asset … 5 expense). A code never changes.
 *   - The type of an account never changes after it is created. A wrong type is fixed with a new account.
 *   - An account in the payment-account ranges (cash, bank, mobile money, clearing) is made by registering a payment
 *     account (P2-03), never by hand here.
 *   - An account the posting rules depend on (isSystem) cannot be renamed or switched off.
 *   - An account with postings keeps its section, and only a heading can be a parent.
 *   - Switching an account off needs a zero balance, no draft entries on it, nothing mapped to it and no live child.
 *
 * Every change is one transaction that ends with its financial audit row, so a change to the chart is on the record.
 */

import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { recordFinancial } from '@/server/services/auditService'
import { isZero } from '@/lib/money'
import {
  ACCOUNT_CODE_PATTERN,
  CODE_FIRST_DIGIT,
  SECTIONS_BY_TYPE,
  STATEMENT_SECTIONS,
  isRegistryCode,
  type LedgerAccountType,
  type StatementSection,
} from '@shared/constants/chartOfAccounts'

const NAME_MAX = 120
const CATEGORY_MAX = 80

export interface ChartAccountView {
  id: string
  code: string
  name: string
  type: LedgerAccountType
  category: string | null
  statementSection: StatementSection | null
  isActive: boolean
  isSystem: boolean
  isPostable: boolean
  parentId: string | null
  parentCode: string | null
  balance: string
  deactivatedAt: string | null
  /** True when at least one journal line uses the account. */
  hasPostings: boolean
  /** Posting-map keys that point to the account. */
  mappedKeys: string[]
}

export interface ListAccountsFilter {
  type?: LedgerAccountType
  section?: StatementSection
  includeInactive?: boolean
  search?: string
}

export interface CreateAccountInput {
  code: string
  name: string
  type: LedgerAccountType
  statementSection: StatementSection
  category?: string | null
  isPostable?: boolean
  parentId?: string | null
}

export interface UpdateAccountInput {
  name?: string
  category?: string | null
  statementSection?: StatementSection
  isPostable?: boolean
  parentId?: string | null
}

type AccountRow = Prisma.ChartOfAccountGetPayload<{ include: { parent: { select: { code: true } } } }>

function view(row: AccountRow, usage: { hasPostings: boolean; mappedKeys: string[] }): ChartAccountView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    category: row.category,
    statementSection: row.statementSection,
    isActive: row.isActive,
    isSystem: row.isSystem,
    isPostable: row.isPostable,
    parentId: row.parentId,
    parentCode: row.parent?.code ?? null,
    balance: row.balance.toString(),
    deactivatedAt: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    hasPostings: usage.hasPostings,
    mappedKeys: usage.mappedKeys,
  }
}

function clean(value: string | null | undefined, max: number, label: string): string {
  const text = (value ?? '').trim().replace(/\s+/g, ' ')
  if (!text) throw new FinancialError('VALIDATION_ERROR', 400, `${label} is required.`)
  if (text.length > max) throw new FinancialError('VALIDATION_ERROR', 400, `${label} must be at most ${max} characters.`)
  return text
}

function assertSectionFits(type: LedgerAccountType, section: StatementSection): void {
  if (!(STATEMENT_SECTIONS as readonly string[]).includes(section) || !SECTIONS_BY_TYPE[type].includes(section)) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `A ${type.toLowerCase()} account cannot be reported as "${section}".`,
    )
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

export async function listAccounts(filter: ListAccountsFilter = {}): Promise<ChartAccountView[]> {
  const search = filter.search?.trim()
  const rows = await prisma.chartOfAccount.findMany({
    where: {
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.section ? { statementSection: filter.section } : {}),
      ...(filter.includeInactive ? {} : { isActive: true }),
      ...(search
        ? { OR: [{ code: { contains: search } }, { name: { contains: search, mode: 'insensitive' as const } }] }
        : {}),
    },
    include: { parent: { select: { code: true } } },
    orderBy: { code: 'asc' },
  })
  if (rows.length === 0) return []

  const ids = rows.map((r) => r.id)
  const [used, mapped] = await Promise.all([
    prisma.journalLine.groupBy({ by: ['accountId'], where: { accountId: { in: ids } } }),
    prisma.accountMapping.findMany({
      where: { accountId: { in: ids }, status: 'ACTIVE' },
      select: { key: true, accountId: true },
    }),
  ])
  const usedIds = new Set(used.map((u) => u.accountId))
  const keysByAccount = new Map<string, string[]>()
  for (const m of mapped) keysByAccount.set(m.accountId, [...(keysByAccount.get(m.accountId) ?? []), m.key])

  return rows.map((r) => view(r, { hasPostings: usedIds.has(r.id), mappedKeys: keysByAccount.get(r.id) ?? [] }))
}

export async function getAccount(id: string): Promise<ChartAccountView> {
  const row = await prisma.chartOfAccount.findUnique({ where: { id }, include: { parent: { select: { code: true } } } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'Account not found.')
  const [lines, mapped] = await Promise.all([
    prisma.journalLine.count({ where: { accountId: id } }),
    prisma.accountMapping.findMany({ where: { accountId: id, status: 'ACTIVE' }, select: { key: true } }),
  ])
  return view(row, { hasPostings: lines > 0, mappedKeys: mapped.map((m) => m.key) })
}

// ─────────────────────────────────────────────────────────────────────────────
// WRITE
// ─────────────────────────────────────────────────────────────────────────────

/** Fields of an account that go on the audit row. */
function auditShape(row: { code: string; name: string; type: string; category: string | null; statementSection: string | null; isActive: boolean; isPostable: boolean; parentId: string | null }) {
  return {
    code: row.code, name: row.name, type: row.type, category: row.category, statementSection: row.statementSection,
    isActive: row.isActive, isPostable: row.isPostable, parentId: row.parentId,
  }
}

async function assertValidParent(
  tx: FinancialTx,
  parentId: string,
  type: LedgerAccountType,
  selfId: string | null,
): Promise<void> {
  const parent = await tx.chartOfAccount.findUnique({ where: { id: parentId } })
  if (!parent) throw new FinancialError('VALIDATION_ERROR', 422, 'The parent account does not exist.')
  if (selfId && parent.id === selfId) throw new FinancialError('VALIDATION_ERROR', 422, 'An account cannot be its own parent.')
  if (parent.isPostable) {
    throw new FinancialError('VALIDATION_ERROR', 422, `Account ${parent.code} takes postings, so it cannot be a heading for other accounts.`)
  }
  if (parent.type !== type) {
    throw new FinancialError('VALIDATION_ERROR', 422, `Account ${parent.code} is a ${parent.type.toLowerCase()} account; the child must be the same type.`)
  }
  if (parent.parentId) {
    throw new FinancialError('VALIDATION_ERROR', 422, `Account ${parent.code} already sits under another heading; only one level of headings is kept.`)
  }
  if (!parent.isActive) throw new FinancialError('VALIDATION_ERROR', 422, `Account ${parent.code} is not active.`)
}

/**
 * Create an account. With `existingTx` (used when a payment account creates its ledger account) the work joins the
 * caller's transaction and the result is the new id, and NO audit row is written (the caller writes the last, single
 * one); otherwise it is its own transaction and the result is the view.
 */
export async function createAccount(input: CreateAccountInput, actorUid: string): Promise<ChartAccountView>
export async function createAccount(
  input: CreateAccountInput, actorUid: string, options: { viaRegistry?: boolean }, existingTx: FinancialTx,
): Promise<{ id: string }>
export async function createAccount(
  input: CreateAccountInput,
  actorUid: string,
  options: { viaRegistry?: boolean } = {},
  existingTx?: FinancialTx,
): Promise<ChartAccountView | { id: string }> {
  const code = (input.code ?? '').trim()
  if (!ACCOUNT_CODE_PATTERN.test(code)) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'An account code is four digits, starting 1 to 5.')
  }
  if (CODE_FIRST_DIGIT[input.type] !== code[0]) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `Codes for ${input.type.toLowerCase()} accounts start with ${CODE_FIRST_DIGIT[input.type]}.`,
    )
  }
  if (isRegistryCode(code) && !options.viaRegistry) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `Codes ${code[0]}0xx and 13xx in the cash, bank, mobile-money and clearing ranges belong to payment accounts. Register a payment account instead.`,
    )
  }
  const name = clean(input.name, NAME_MAX, 'Name')
  const category = input.category ? clean(input.category, CATEGORY_MAX, 'Group') : null
  assertSectionFits(input.type, input.statementSection)
  const isPostable = input.isPostable ?? true

  const work = async (tx: FinancialTx): Promise<string> => {
    if (await tx.chartOfAccount.findUnique({ where: { code }, select: { id: true } })) {
      throw new FinancialError('DUPLICATE', 409, `Account ${code} already exists.`)
    }
    if (input.parentId) await assertValidParent(tx, input.parentId, input.type, null)
    let created
    try {
      created = await tx.chartOfAccount.create({
        data: {
          code, name, type: input.type, category, statementSection: input.statementSection,
          isPostable, parentId: input.parentId ?? null, isSystem: false,
        },
      })
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new FinancialError('DUPLICATE', 409, `Account ${code} already exists.`)
      }
      throw err
    }
    // Joined into a caller's transaction, the caller writes the one audit row (it is the last write of the transaction,
    // and this one would take the audit lock early). The payment-account audit row names the ledger account it made.
    if (!existingTx) {
      await recordFinancial(tx, {
        action: 'chart.account.created', entityType: 'ChartOfAccount', entityId: created.id, actorUid,
        after: auditShape(created),
      })
    }
    return created.id
  }
  if (existingTx) return { id: await work(existingTx) }
  return getAccount(await runFinancialTransaction({ actorUid }, work))
}

export async function updateAccount(id: string, patch: UpdateAccountInput, actorUid: string): Promise<ChartAccountView> {
  if (Object.values(patch).every((v) => v === undefined)) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'Nothing to change.')
  }

  await runFinancialTransaction({ actorUid }, async (tx) => {
    const current = await tx.chartOfAccount.findUnique({ where: { id } })
    if (!current) throw new FinancialError('NOT_FOUND', 404, 'Account not found.')

    const data: Prisma.ChartOfAccountUncheckedUpdateInput = {}

    if (patch.name !== undefined && patch.name.trim() !== current.name) {
      if (current.isSystem) {
        throw new FinancialError('STATE_CONFLICT', 409, `Account ${current.code} is used by the posting rules and cannot be renamed.`)
      }
      data.name = clean(patch.name, NAME_MAX, 'Name')
    }
    if (patch.category !== undefined) {
      data.category = patch.category ? clean(patch.category, CATEGORY_MAX, 'Group') : null
    }

    const hasPostings = (await tx.journalLine.count({ where: { accountId: id } })) > 0

    if (patch.statementSection !== undefined && patch.statementSection !== current.statementSection) {
      assertSectionFits(current.type as LedgerAccountType, patch.statementSection)
      if (hasPostings || current.isSystem) {
        throw new FinancialError(
          'STATE_CONFLICT', 409,
          `Account ${current.code} already has postings or is wired into the posting rules, so its place in the statements cannot change.`,
        )
      }
      data.statementSection = patch.statementSection
    }

    if (patch.isPostable !== undefined && patch.isPostable !== current.isPostable) {
      if (!patch.isPostable) {
        if (hasPostings || !isZero(current.balance) || current.isSystem) {
          throw new FinancialError(
            'STATE_CONFLICT', 409,
            `Account ${current.code} has postings, a balance, or is used by the posting rules, so it cannot become a heading.`,
          )
        }
      } else {
        const children = await tx.chartOfAccount.count({ where: { parentId: id } })
        if (children > 0) {
          throw new FinancialError('STATE_CONFLICT', 409, `Account ${current.code} is a heading for other accounts and cannot take postings.`)
        }
      }
      data.isPostable = patch.isPostable
    }

    if (patch.parentId !== undefined && patch.parentId !== current.parentId) {
      if (patch.parentId) {
        const children = await tx.chartOfAccount.count({ where: { parentId: id } })
        if (children > 0) {
          throw new FinancialError('VALIDATION_ERROR', 422, `Account ${current.code} is itself a heading; only one level of headings is kept.`)
        }
        await assertValidParent(tx, patch.parentId, current.type as LedgerAccountType, id)
      }
      data.parentId = patch.parentId
    }

    if (Object.keys(data).length === 0) return
    const updated = await tx.chartOfAccount.update({ where: { id }, data })
    await recordFinancial(tx, {
      action: 'chart.account.updated', entityType: 'ChartOfAccount', entityId: id, actorUid,
      before: auditShape(current), after: auditShape(updated),
    })
  })
  return getAccount(id)
}

/** Why an account cannot be switched off right now (empty when it can). Read inside the transaction that acts on it. */
export async function deactivationBlockers(tx: FinancialTx, account: { id: string; code: string; isSystem: boolean; balance: Prisma.Decimal }): Promise<string[]> {
  const blockers: string[] = []
  if (account.isSystem) blockers.push('It is used by the posting rules.')
  if (!isZero(account.balance)) blockers.push(`Its balance is ${account.balance.toString()}, not zero.`)
  const [drafts, children, mappings, linked] = await Promise.all([
    tx.journalLine.count({ where: { accountId: account.id, journalEntry: { status: 'DRAFT' } } }),
    tx.chartOfAccount.count({ where: { parentId: account.id, isActive: true } }),
    tx.accountMapping.count({ where: { accountId: account.id, status: { in: ['ACTIVE', 'PENDING'] } } }),
    tx.financialAccount.count({ where: { ledgerAccountId: account.id, status: { not: 'ARCHIVED' } } }),
  ])
  if (drafts > 0) blockers.push(`${drafts} draft journal ${drafts === 1 ? 'line uses' : 'lines use'} it.`)
  if (children > 0) blockers.push(`${children} active ${children === 1 ? 'account sits' : 'accounts sit'} under it.`)
  if (mappings > 0) blockers.push('A posting-map key points to it (or a change to one is waiting for approval).')
  if (linked > 0) blockers.push('A payment account uses it as its ledger account.')
  return blockers
}

export async function deactivateAccount(id: string, reason: string, actorUid: string): Promise<ChartAccountView> {
  const why = clean(reason, 500, 'A reason')
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const current = await tx.chartOfAccount.findUnique({ where: { id } })
    if (!current) throw new FinancialError('NOT_FOUND', 404, 'Account not found.')
    if (!current.isActive) throw new FinancialError('STATE_CONFLICT', 409, `Account ${current.code} is already switched off.`)
    const blockers = await deactivationBlockers(tx, current)
    if (blockers.length > 0) {
      throw new FinancialError('ARCHIVE_BLOCKED', 409, `Account ${current.code} cannot be switched off. ${blockers.join(' ')}`, { blockers })
    }
    // Claim: only an active row can be switched off, so two clicks cannot both succeed.
    const claim = await tx.chartOfAccount.updateMany({
      where: { id, isActive: true },
      data: { isActive: false, deactivatedAt: new Date() },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, `Account ${current.code} is already switched off.`)
    await recordFinancial(tx, {
      action: 'chart.account.deactivated', entityType: 'ChartOfAccount', entityId: id, actorUid, reason: why,
      before: { isActive: true }, after: { isActive: false },
    })
  })
  return getAccount(id)
}

export async function reactivateAccount(id: string, reason: string, actorUid: string): Promise<ChartAccountView> {
  const why = clean(reason, 500, 'A reason')
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const current = await tx.chartOfAccount.findUnique({ where: { id } })
    if (!current) throw new FinancialError('NOT_FOUND', 404, 'Account not found.')
    if (current.isActive) throw new FinancialError('STATE_CONFLICT', 409, `Account ${current.code} is already active.`)
    if (current.parentId) {
      const parent = await tx.chartOfAccount.findUnique({ where: { id: current.parentId }, select: { isActive: true, code: true } })
      if (parent && !parent.isActive) {
        throw new FinancialError('STATE_CONFLICT', 409, `Switch account ${parent.code} back on first: it is the heading for this account.`)
      }
    }
    const claim = await tx.chartOfAccount.updateMany({ where: { id, isActive: false }, data: { isActive: true, deactivatedAt: null } })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, `Account ${current.code} is already active.`)
    await recordFinancial(tx, {
      action: 'chart.account.reactivated', entityType: 'ChartOfAccount', entityId: id, actorUid, reason: why,
      before: { isActive: false }, after: { isActive: true },
    })
  })
  return getAccount(id)
}
