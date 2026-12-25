/**
 * apps/web/src/server/services/fixedAssetService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 (fixed assets).
 *
 * The policy, the register of capitalised assets, capitalisation by hand (opening balances and donations) and disposal.
 * Assets bought through a supplier invoice are capitalised by procurementPostingService when the invoice is approved;
 * monthly depreciation is depreciationService.
 *
 * WHO DOES WHAT (decisions I-715 to I-722):
 *  - Finance proposes a policy, requests a capitalisation, requests a disposal. High Rank approves each; the person who
 *    asked can never approve (SoD-01). Nothing posts to the ledger until the approval.
 *  - The policy is data. The migration seeds a labelled DEFAULT that the school must confirm.
 *  - An asset below the capitalisation threshold is never capitalised: it stays in the custody register (assets.*) and its
 *    cost was expensed with the invoice.
 *  - A posted capitalisation, depreciation run or disposal is changed only by a reversing entry, never edited.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/prisma'
import { MONEY_MAX, ZERO, gt, lt, money, round2, sub, toNumber } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { createMappingResolver } from '@/server/services/accountMappingService'
import * as auditService from '@/server/services/auditService'
import * as register from '@/server/services/financialRegisterService'
import { disposalLines, disposalOutcome, firstOfMonth, isFullyDepreciated, residualFor } from '@/server/services/depreciationMath'
import {
  depreciationRulesProblems, DISPOSAL_KINDS, FIXED_ASSET_CATEGORIES,
  type CapitalisationKind, type DepreciationRule, type DepreciationRules, type DisposalKind,
  type FixedAssetDisposalView, type FixedAssetPolicyView, type FixedAssetRecordView, type FixedAssetRegisterSummary,
  type FixedAssetCategory,
} from '@shared/types/finance-assets'

type Db = Pick<Prisma.TransactionClient, 'fixedAssetPolicy' | 'fixedAssetRecord' | 'depreciationRun'>

const amountText = (value: Prisma.Decimal | Decimal | string | number): string => money(value).toFixed(2)
const dateText = (value: Date): string => value.toISOString().slice(0, 10)
const today = (): Date => new Date()

function changed(count: number): void {
  if (count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This was changed by someone else. Refresh and try again.')
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002'
}

// ─────────────────────────────────────────────────────────────────────────────
// POLICY
// ─────────────────────────────────────────────────────────────────────────────

export interface ActivePolicy {
  id: string
  revision: number
  capitalisationThreshold: Decimal
  rules: DepreciationRules
}

export async function getActivePolicy(db: Db = prisma): Promise<ActivePolicy> {
  const row = await db.fixedAssetPolicy.findFirst({ where: { status: 'ACTIVE' } })
  if (!row) {
    throw new FinancialError('NOT_CONFIGURED', 409, 'There is no active fixed-asset policy. Finance proposes one and High Rank approves it.')
  }
  return { id: row.id, revision: row.revision, capitalisationThreshold: money(row.capitalisationThreshold), rules: row.rules as unknown as DepreciationRules }
}

const policyView = (p: Prisma.FixedAssetPolicyGetPayload<object>): FixedAssetPolicyView => ({
  id: p.id, revision: p.revision, label: p.label, status: p.status as FixedAssetPolicyView['status'],
  capitalisationThreshold: amountText(p.capitalisationThreshold), rules: p.rules as unknown as DepreciationRules,
  reason: p.reason, proposedByUid: p.proposedByUid, proposedAt: p.proposedAt.toISOString(),
  decidedByUid: p.decidedByUid, decidedAt: p.decidedAt?.toISOString() ?? null, decisionNote: p.decisionNote,
})

export async function listPolicies(): Promise<FixedAssetPolicyView[]> {
  const rows = await prisma.fixedAssetPolicy.findMany({ orderBy: { revision: 'desc' }, take: 50 })
  return rows.map(policyView)
}

export interface ProposePolicyInput {
  label: string
  capitalisationThreshold: string | number
  rules: unknown
  reason?: string
}

export async function proposePolicy(input: ProposePolicyInput, actorUid: string, actorRole: string): Promise<FixedAssetPolicyView> {
  const label = input.label?.trim()
  if (!label) throw new FinancialError('VALIDATION_ERROR', 400, 'Give the policy a short label.')
  let threshold: Decimal
  try { threshold = round2(money(input.capitalisationThreshold)) } catch {
    throw new FinancialError('VALIDATION_ERROR', 400, 'The capitalisation threshold must be an amount of money.')
  }
  if (lt(threshold, ZERO) || gt(threshold, MONEY_MAX)) throw new FinancialError('VALIDATION_ERROR', 400, 'The capitalisation threshold cannot be negative.')
  const problems = depreciationRulesProblems(input.rules)
  if (problems.length) throw new FinancialError('VALIDATION_ERROR', 400, problems.join(' '), { problems })

  return runFinancialTransaction({ actorUid }, async (tx) => {
    let created
    try {
      created = await tx.fixedAssetPolicy.create({
        data: {
          label, status: 'PROPOSED', capitalisationThreshold: threshold, rules: input.rules as Prisma.InputJsonValue,
          reason: input.reason?.trim() || null, proposedByUid: actorUid,
        },
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw new FinancialError('STATE_CONFLICT', 409, 'A policy is already waiting for approval. Decide it first.')
      throw err
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.fixed_asset_policy_proposed', entityType: 'FixedAssetPolicy', entityId: created.id, actorUid, actorRole,
      after: { revision: created.revision, label, threshold: amountText(threshold) }, reason: input.reason?.trim() || undefined,
    })
    return policyView(created)
  })
}

export async function decidePolicy(
  id: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, actorUid: string, actorRole: string,
): Promise<FixedAssetPolicyView> {
  if (decision === 'REJECT' && !note?.trim()) throw new FinancialError('REASON_REQUIRED', 400, 'Say why the policy is rejected.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const policy = await tx.fixedAssetPolicy.findUnique({ where: { id } })
    if (!policy) throw new FinancialError('NOT_FOUND', 404, 'Policy not found.')
    if (policy.status !== 'PROPOSED') throw new FinancialError('STATE_CONFLICT', 409, `This policy is already ${policy.status.toLowerCase()}.`)
    assertSegregation('SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, policy.proposedByUid),
      'You proposed this policy, so another approver must decide it.')
    const now = new Date()
    if (decision === 'APPROVE') {
      await tx.fixedAssetPolicy.updateMany({ where: { status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } })
    }
    const claim = await tx.fixedAssetPolicy.updateMany({
      where: { id, status: 'PROPOSED' },
      data: { status: decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', decidedByUid: actorUid, decidedAt: now, decisionNote: note?.trim() || null },
    })
    changed(claim.count)
    await auditService.recordFinancial(tx, {
      action: decision === 'APPROVE' ? 'finance.fixed_asset_policy_approved' : 'finance.fixed_asset_policy_rejected',
      entityType: 'FixedAssetPolicy', entityId: id, actorUid, actorRole,
      before: { status: 'PROPOSED' }, after: { status: decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', revision: policy.revision },
      reason: note?.trim() || undefined,
    })
    return policyView(await tx.fixedAssetPolicy.findUniqueOrThrow({ where: { id } }))
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// WHAT A RECORD IS BORN WITH
// ─────────────────────────────────────────────────────────────────────────────

/** The month depreciation starts for something capitalised on `capitalisedAt`: that month, or the first month with no posted run. */
export async function firstDepreciationMonth(db: Db, capitalisedAt: Date): Promise<Date> {
  const natural = firstOfMonth(capitalisedAt)
  const last = await db.depreciationRun.findFirst({ where: { status: 'POSTED' }, orderBy: { periodEnd: 'desc' }, select: { periodEnd: true } })
  if (!last) return natural
  const after = new Date(Date.UTC(last.periodEnd.getUTCFullYear(), last.periodEnd.getUTCMonth() + 1, 1))
  return after.getTime() > natural.getTime() ? after : natural
}

export interface RecordTerms {
  policyId: string
  policyRevision: number
  category: string
  method: DepreciationRule['method']
  usefulLifeMonths: number
  annualRatePercent: Decimal | null
  residualValue: Decimal
}

/** What the active policy says about an asset of this category and cost. */
export function termsFor(policy: ActivePolicy, category: string, cost: Decimal): RecordTerms {
  const known = (FIXED_ASSET_CATEGORIES as readonly string[]).includes(category)
  const rule = policy.rules[(known ? category : 'OTHER') as FixedAssetCategory]
  return {
    policyId: policy.id, policyRevision: policy.revision, category,
    method: rule.method, usefulLifeMonths: rule.usefulLifeMonths,
    annualRatePercent: rule.method === 'REDUCING_BALANCE' && rule.annualRatePercent !== undefined ? new Decimal(rule.annualRatePercent) : null,
    residualValue: residualFor(cost, rule),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

type RecordRow = Prisma.FixedAssetRecordGetPayload<{
  include: { asset: { select: { name: true; assetTag: true } }; disposals: true }
}>

function disposalView(d: Prisma.FixedAssetDisposalGetPayload<object>): FixedAssetDisposalView {
  return {
    id: d.id, recordId: d.recordId, kind: d.kind as DisposalKind, status: d.status as FixedAssetDisposalView['status'],
    disposalDate: dateText(d.disposalDate), proceeds: amountText(d.proceeds), financialAccountId: d.financialAccountId,
    reason: d.reason, carryingAmount: d.carryingAmount ? amountText(d.carryingAmount) : null,
    gainLoss: d.gainLoss ? amountText(d.gainLoss) : null, requestedByUid: d.requestedByUid, requestedAt: d.requestedAt.toISOString(),
    decidedByUid: d.decidedByUid, decidedAt: d.decidedAt?.toISOString() ?? null, decisionNote: d.decisionNote,
  }
}

function recordView(r: RecordRow): FixedAssetRecordView {
  const open = r.disposals.find((d) => d.status === 'REQUESTED') ?? r.disposals.find((d) => d.status === 'APPROVED') ?? null
  return {
    id: r.id, assetId: r.assetId, assetTag: r.asset.assetTag, assetName: r.asset.name, category: r.category,
    kind: r.kind as CapitalisationKind, status: r.status as FixedAssetRecordView['status'], method: r.method as FixedAssetRecordView['method'],
    usefulLifeMonths: r.usefulLifeMonths, annualRatePercent: r.annualRatePercent ? r.annualRatePercent.toFixed(4) : null,
    cost: amountText(r.cost), residualValue: amountText(r.residualValue), accumulatedDepreciation: amountText(r.accumulatedDepreciation),
    carryingAmount: amountText(sub(r.cost, r.accumulatedDepreciation)), capitalisedAt: dateText(r.capitalisedAt),
    depreciateFrom: dateText(r.depreciateFrom), policyRevision: r.policyRevision, requestedByUid: r.requestedByUid,
    decidedByUid: r.decidedByUid, disposal: open ? disposalView(open) : null,
  }
}

const RECORD_INCLUDE = { asset: { select: { name: true, assetTag: true } }, disposals: { orderBy: { requestedAt: 'desc' as const } } }

export async function listRecords(filters: { status?: string } = {}): Promise<FixedAssetRecordView[]> {
  const rows = await prisma.fixedAssetRecord.findMany({
    where: filters.status ? { status: filters.status } : {}, include: RECORD_INCLUDE, orderBy: { createdAt: 'desc' }, take: 500,
  })
  return rows.map(recordView)
}

export async function getRegisterSummary(): Promise<FixedAssetRegisterSummary> {
  const rows = await prisma.fixedAssetRecord.findMany({
    where: { status: { in: ['ACTIVE', 'FULLY_DEPRECIATED'] } }, select: { cost: true, accumulatedDepreciation: true },
  })
  let cost = ZERO
  let accumulated = ZERO
  for (const r of rows) { cost = cost.plus(r.cost); accumulated = accumulated.plus(r.accumulatedDepreciation) }
  return { count: rows.length, cost: amountText(cost), accumulatedDepreciation: amountText(accumulated), carryingAmount: amountText(sub(cost, accumulated)) }
}

/** Assets in the custody register that could be capitalised by hand: not disposed or lost, and not already on the register. */
export async function listCapitalisable(): Promise<Array<{ id: string; assetTag: string | null; name: string; category: string; acquisitionCost: string | null }>> {
  const rows = await prisma.asset.findMany({
    where: { status: { notIn: ['DISPOSED', 'LOST'] }, fixedAssetRecord: null },
    select: { id: true, assetTag: true, name: true, category: true, acquisitionCost: true },
    orderBy: { createdAt: 'desc' }, take: 500,
  })
  return rows.map((a) => ({ ...a, acquisitionCost: a.acquisitionCost ? amountText(a.acquisitionCost) : null }))
}

// ─────────────────────────────────────────────────────────────────────────────
// CAPITALISE BY HAND: opening balances and donations (procurement is capitalised with its invoice)
// ─────────────────────────────────────────────────────────────────────────────

export interface RequestCapitalisationInput {
  assetId: string
  kind: Exclude<CapitalisationKind, 'PROCUREMENT'>
  cost: string | number
  /** The date it joins the books. Not in the future. Defaults to today. */
  capitalisedAt?: string
  /** Depreciation it had already taken when it came to us (opening balances). */
  openingAccumulated?: string | number
  /** Months of life left (opening balances with depreciation already taken). Defaults to the policy life. */
  remainingLifeMonths?: number
  note?: string
}

export async function requestCapitalisation(input: RequestCapitalisationInput, actorUid: string, actorRole: string): Promise<FixedAssetRecordView> {
  if (input.kind !== 'OPENING' && input.kind !== 'DONATION') {
    throw new FinancialError('VALIDATION_ERROR', 400, 'Only opening balances and donations are capitalised by hand. Bought assets are capitalised with their supplier invoice.')
  }
  const cost = round2(money(input.cost))
  if (!gt(cost, ZERO) || gt(cost, MONEY_MAX)) throw new FinancialError('VALIDATION_ERROR', 400, 'The cost must be more than zero.')
  const opening = input.kind === 'OPENING' ? round2(money(input.openingAccumulated ?? 0)) : ZERO
  if (lt(opening, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, 'Depreciation already taken cannot be negative.')
  const capitalisedAt = input.capitalisedAt ? new Date(`${input.capitalisedAt}T00:00:00.000Z`) : firstOfDay(today())
  if (Number.isNaN(capitalisedAt.getTime())) throw new FinancialError('VALIDATION_ERROR', 400, 'The date is not valid.')
  if (capitalisedAt.getTime() > today().getTime()) throw new FinancialError('VALIDATION_ERROR', 400, 'The date cannot be in the future.')

  return runFinancialTransaction({ actorUid }, async (tx) => {
    const asset = await tx.asset.findUnique({ where: { id: input.assetId }, select: { id: true, status: true, category: true, fixedAssetRecord: { select: { id: true } } } })
    if (!asset) throw new FinancialError('NOT_FOUND', 404, 'Asset not found.')
    if (asset.status === 'DISPOSED' || asset.status === 'LOST') throw new FinancialError('STATE_CONFLICT', 409, 'This asset is no longer held.')
    if (asset.fixedAssetRecord) throw new FinancialError('STATE_CONFLICT', 409, 'This asset is already on the fixed-asset register.')

    const policy = await getActivePolicy(tx)
    const terms = termsFor(policy, asset.category, cost)
    if (gt(opening, sub(cost, terms.residualValue))) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'Depreciation already taken cannot be more than cost less the residual value.')
    }
    let life = terms.usefulLifeMonths
    if (input.remainingLifeMonths !== undefined) {
      if (!Number.isInteger(input.remainingLifeMonths) || input.remainingLifeMonths < 1 || input.remainingLifeMonths > 1200) {
        throw new FinancialError('VALIDATION_ERROR', 400, 'The remaining life must be a whole number of months.')
      }
      life = input.remainingLifeMonths
    }
    const record = await tx.fixedAssetRecord.create({
      data: {
        assetId: asset.id, policyId: terms.policyId, policyRevision: terms.policyRevision, category: terms.category,
        method: terms.method, usefulLifeMonths: life, annualRatePercent: terms.annualRatePercent,
        cost, residualValue: terms.residualValue, openingAccumulated: opening, accumulatedDepreciation: opening,
        capitalisedAt, depreciateFrom: await firstDepreciationMonth(tx, capitalisedAt),
        status: 'PENDING', kind: input.kind, requestedByUid: actorUid, decisionNote: input.note?.trim() || null,
      },
      include: RECORD_INCLUDE,
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.fixed_asset_capitalisation_requested', entityType: 'FixedAssetRecord', entityId: record.id, actorUid, actorRole,
      after: { assetId: asset.id, kind: input.kind, cost: amountText(cost), openingAccumulated: amountText(opening) },
      reason: input.note?.trim() || undefined,
    })
    return recordView(record)
  })
}

const firstOfDay = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))

export async function decideCapitalisation(
  recordId: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, actorUid: string, actorRole: string,
): Promise<FixedAssetRecordView> {
  if (decision === 'REJECT' && !note?.trim()) throw new FinancialError('REASON_REQUIRED', 400, 'Say why this is rejected.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "fixed_asset_records" WHERE "id" = ${recordId} FOR UPDATE`
    const record = await tx.fixedAssetRecord.findUnique({ where: { id: recordId } })
    if (!record) throw new FinancialError('NOT_FOUND', 404, 'Record not found.')
    if (record.status !== 'PENDING') throw new FinancialError('STATE_CONFLICT', 409, `This request is already ${record.status.toLowerCase().replace('_', ' ')}.`)
    assertSegregation('SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, record.requestedByUid),
      'You requested this capitalisation, so another approver must decide it.')
    const now = new Date()

    if (decision === 'REJECT') {
      const claim = await tx.fixedAssetRecord.updateMany({
        where: { id: recordId, status: 'PENDING' },
        data: { status: 'REJECTED', decidedByUid: actorUid, decidedAt: now, decisionNote: note?.trim() || null },
      })
      changed(claim.count)
      await auditService.recordFinancial(tx, {
        action: 'finance.fixed_asset_capitalisation_rejected', entityType: 'FixedAssetRecord', entityId: recordId, actorUid, actorRole,
        before: { status: 'PENDING' }, after: { status: 'REJECTED' }, reason: note?.trim() || undefined,
      })
    } else {
      const accounts = createMappingResolver(tx)
      const credit = record.kind === 'DONATION' ? 'REVENUE.DONATED_ASSETS' : 'EQUITY.OPENING'
      const description = `Capitalise ${record.kind === 'DONATION' ? 'donated' : 'opening-balance'} asset ${record.assetId.slice(-8)}`
      const opening = money(record.openingAccumulated)
      const lines = [
        { accountCode: await accounts.code('ASSET.FIXED_COST'), debit: toNumber(record.cost), description },
        ...(gt(opening, ZERO) ? [{ accountCode: await accounts.code('ASSET.ACCUM_DEPRECIATION'), credit: toNumber(opening), description: 'Depreciation already taken' }] : []),
        { accountCode: await accounts.code(credit), credit: toNumber(sub(record.cost, opening)), description },
      ]
      const posted = await register.recordAndPost(
        tx,
        {
          type: 'ASSET_CAPITALISATION', sourceType: 'FIXED_ASSET', sourceId: record.id, eventKey: 'CAPITALISATION', direction: 'NONE',
          amount: record.cost, occurredAt: record.capitalisedAt, actorUid, actorRole, approvedByUid: actorUid,
        },
        { reference: `FA-${record.id.slice(-8).toUpperCase()}`, description, lines },
      )
      const status = isFullyDepreciated(record) ? 'FULLY_DEPRECIATED' : 'ACTIVE'
      const claim = await tx.fixedAssetRecord.updateMany({
        where: { id: recordId, status: 'PENDING' },
        data: { status, decidedByUid: actorUid, decidedAt: now, decisionNote: note?.trim() || null, financialTransactionId: posted.transactionId },
      })
      changed(claim.count)
      await auditService.recordFinancial(tx, {
        action: 'finance.fixed_asset_capitalised', entityType: 'FixedAssetRecord', entityId: recordId, actorUid, actorRole,
        financialTransactionId: posted.transactionId, before: { status: 'PENDING' },
        after: { status, kind: record.kind, cost: amountText(record.cost), openingAccumulated: amountText(opening) }, reason: note?.trim() || undefined,
      })
    }
    return recordView(await tx.fixedAssetRecord.findUniqueOrThrow({ where: { id: recordId }, include: RECORD_INCLUDE }))
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// DISPOSAL
// ─────────────────────────────────────────────────────────────────────────────

export interface RequestDisposalInput {
  recordId: string
  kind: DisposalKind
  disposalDate: string
  proceeds?: string | number
  financialAccountId?: string
  reason: string
}

export async function requestDisposal(input: RequestDisposalInput, actorUid: string, actorRole: string): Promise<FixedAssetRecordView> {
  if (!(DISPOSAL_KINDS as readonly string[]).includes(input.kind)) throw new FinancialError('VALIDATION_ERROR', 400, 'A disposal is a sale, a write-off or a loss.')
  const reason = input.reason?.trim()
  if (!reason) throw new FinancialError('REASON_REQUIRED', 400, 'Say why this asset is being disposed of.')
  const proceeds = input.kind === 'SALE' ? round2(money(input.proceeds ?? 0)) : ZERO
  if (lt(proceeds, ZERO) || gt(proceeds, MONEY_MAX)) throw new FinancialError('VALIDATION_ERROR', 400, 'The sale proceeds cannot be negative.')
  if (input.kind !== 'SALE' && input.proceeds !== undefined && gt(money(input.proceeds), ZERO)) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'Only a sale has proceeds.')
  }
  if (gt(proceeds, ZERO) && !input.financialAccountId) throw new FinancialError('VALIDATION_ERROR', 400, 'Choose the payment account that received the money.')
  const disposalDate = new Date(`${input.disposalDate}T00:00:00.000Z`)
  if (Number.isNaN(disposalDate.getTime())) throw new FinancialError('VALIDATION_ERROR', 400, 'The disposal date is not valid.')
  if (disposalDate.getTime() > today().getTime()) throw new FinancialError('VALIDATION_ERROR', 400, 'The disposal date cannot be in the future.')

  return runFinancialTransaction({ actorUid }, async (tx) => {
    const record = await tx.fixedAssetRecord.findUnique({ where: { id: input.recordId } })
    if (!record) throw new FinancialError('NOT_FOUND', 404, 'Record not found.')
    if (record.status !== 'ACTIVE' && record.status !== 'FULLY_DEPRECIATED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'Only an asset on the register can be disposed of.')
    }
    if (disposalDate.getTime() < record.capitalisedAt.getTime()) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'The disposal date cannot be before the asset was capitalised.')
    }
    if (input.financialAccountId) {
      const account = await tx.financialAccount.findUnique({ where: { id: input.financialAccountId }, select: { status: true } })
      if (!account) throw new FinancialError('NOT_FOUND', 404, 'Payment account not found.')
      if (account.status !== 'ACTIVE') throw new FinancialError('ACCOUNT_INACTIVE', 409, 'That payment account is not active.')
    }
    try {
      await tx.fixedAssetDisposal.create({
        data: {
          recordId: record.id, kind: input.kind, disposalDate, proceeds, financialAccountId: gt(proceeds, ZERO) ? input.financialAccountId : null,
          reason, status: 'REQUESTED', requestedByUid: actorUid,
        },
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw new FinancialError('STATE_CONFLICT', 409, 'This asset already has a disposal waiting.')
      throw err
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.fixed_asset_disposal_requested', entityType: 'FixedAssetRecord', entityId: record.id, actorUid, actorRole,
      after: { kind: input.kind, proceeds: amountText(proceeds), disposalDate: input.disposalDate }, reason,
    })
    return recordView(await tx.fixedAssetRecord.findUniqueOrThrow({ where: { id: record.id }, include: RECORD_INCLUDE }))
  })
}

export async function decideDisposal(
  disposalId: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, actorUid: string, actorRole: string,
): Promise<FixedAssetRecordView> {
  if (decision === 'REJECT' && !note?.trim()) throw new FinancialError('REASON_REQUIRED', 400, 'Say why this is rejected.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const disposal = await tx.fixedAssetDisposal.findUnique({ where: { id: disposalId } })
    if (!disposal) throw new FinancialError('NOT_FOUND', 404, 'Disposal not found.')
    await tx.$queryRaw`SELECT "id" FROM "fixed_asset_records" WHERE "id" = ${disposal.recordId} FOR UPDATE`
    const fresh = await tx.fixedAssetDisposal.findUniqueOrThrow({ where: { id: disposalId } })
    if (fresh.status !== 'REQUESTED') throw new FinancialError('STATE_CONFLICT', 409, `This disposal is already ${fresh.status.toLowerCase()}.`)
    assertSegregation('SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, fresh.requestedByUid),
      'You requested this disposal, so another approver must decide it.')
    const record = await tx.fixedAssetRecord.findUniqueOrThrow({ where: { id: fresh.recordId }, include: { asset: { select: { id: true, name: true } } } })
    const now = new Date()

    if (decision === 'REJECT') {
      const claim = await tx.fixedAssetDisposal.updateMany({
        where: { id: disposalId, status: 'REQUESTED' },
        data: { status: 'REJECTED', decidedByUid: actorUid, decidedAt: now, decisionNote: note?.trim() || null },
      })
      changed(claim.count)
      await auditService.recordFinancial(tx, {
        action: 'finance.fixed_asset_disposal_rejected', entityType: 'FixedAssetRecord', entityId: record.id, actorUid, actorRole,
        before: { status: 'REQUESTED' }, after: { status: 'REJECTED' }, reason: note?.trim() || undefined,
      })
      return recordView(await tx.fixedAssetRecord.findUniqueOrThrow({ where: { id: record.id }, include: RECORD_INCLUDE }))
    }

    if (record.status !== 'ACTIVE' && record.status !== 'FULLY_DEPRECIATED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This asset is no longer on the register.')
    }
    const outcome = disposalOutcome(record.cost, record.accumulatedDepreciation, fresh.proceeds)
    const accounts = createMappingResolver(tx)
    const plan = disposalLines(record.cost, record.accumulatedDepreciation, fresh.proceeds)
    let proceedsCode: string | null = null
    if (gt(fresh.proceeds, ZERO)) {
      const fa = await tx.financialAccount.findUnique({ where: { id: fresh.financialAccountId ?? '' }, select: { ledgerAccount: { select: { code: true } } } })
      if (!fa) throw new FinancialError('NOT_FOUND', 404, 'The payment account for the proceeds was not found.')
      proceedsCode = fa.ledgerAccount.code
    }
    const keyOf: Record<string, Parameters<typeof accounts.code>[0]> = {
      ACCUMULATED: 'ASSET.ACCUM_DEPRECIATION', LOSS: 'EXPENSE.ASSET_DISPOSAL_LOSS', COST: 'ASSET.FIXED_COST', GAIN: 'REVENUE.ASSET_DISPOSAL_GAIN',
    }
    const description = `Dispose of ${record.asset.name} (${fresh.kind.toLowerCase().replace('_', ' ')})`
    const lines = []
    for (const line of plan) {
      const accountCode = line.key === 'PROCEEDS' ? proceedsCode! : await accounts.code(keyOf[line.key]!)
      lines.push({
        accountCode, description,
        ...(line.debit ? { debit: toNumber(line.debit) } : {}), ...(line.credit ? { credit: toNumber(line.credit) } : {}),
        ...(line.key === 'PROCEEDS' && fresh.financialAccountId ? { financialAccountId: fresh.financialAccountId } : {}),
      })
    }
    const sale = gt(fresh.proceeds, ZERO)
    const posted = await register.recordAndPost(
      tx,
      {
        type: 'ASSET_DISPOSAL', sourceType: 'FIXED_ASSET', sourceId: fresh.id, eventKey: 'DISPOSAL',
        direction: sale ? 'IN' : 'NONE', amount: sale ? fresh.proceeds : record.cost, occurredAt: fresh.disposalDate, actorUid, actorRole,
        approvedByUid: actorUid, ...(sale && fresh.financialAccountId ? { financialAccountId: fresh.financialAccountId } : {}),
      },
      { reference: `FAD-${fresh.id.slice(-8).toUpperCase()}`, description, lines },
    )
    const claimDisposal = await tx.fixedAssetDisposal.updateMany({
      where: { id: disposalId, status: 'REQUESTED' },
      data: {
        status: 'APPROVED', decidedByUid: actorUid, decidedAt: now, decisionNote: note?.trim() || null,
        carryingAmount: outcome.carryingAmount, gainLoss: outcome.gainLoss, financialTransactionId: posted.transactionId,
      },
    })
    changed(claimDisposal.count)
    const claimRecord = await tx.fixedAssetRecord.updateMany({
      where: { id: record.id, status: { in: ['ACTIVE', 'FULLY_DEPRECIATED'] } }, data: { status: 'DISPOSED' },
    })
    changed(claimRecord.count)
    // The custody register follows the books: the asset is no longer held.
    await tx.asset.update({ where: { id: record.assetId }, data: { status: fresh.kind === 'LOST' ? 'LOST' : 'DISPOSED' } })
    await auditService.recordFinancial(tx, {
      action: 'finance.fixed_asset_disposed', entityType: 'FixedAssetRecord', entityId: record.id, actorUid, actorRole,
      financialTransactionId: posted.transactionId, before: { status: record.status },
      after: {
        status: 'DISPOSED', kind: fresh.kind, proceeds: amountText(fresh.proceeds),
        carryingAmount: amountText(outcome.carryingAmount), gainLoss: amountText(outcome.gainLoss),
      },
      reason: note?.trim() || fresh.reason,
    })
    return recordView(await tx.fixedAssetRecord.findUniqueOrThrow({ where: { id: record.id }, include: RECORD_INCLUDE }))
  })
}

export async function listOpenDisposals(): Promise<Array<FixedAssetDisposalView & { assetName: string; assetTag: string | null }>> {
  const rows = await prisma.fixedAssetDisposal.findMany({
    where: { status: 'REQUESTED' }, orderBy: { requestedAt: 'asc' }, take: 200,
    include: { record: { select: { asset: { select: { name: true, assetTag: true } } } } },
  })
  return rows.map((d) => ({ ...disposalView(d), assetName: d.record.asset.name, assetTag: d.record.asset.assetTag }))
}

export async function listPendingCapitalisations(): Promise<FixedAssetRecordView[]> {
  const rows = await prisma.fixedAssetRecord.findMany({ where: { status: 'PENDING' }, include: RECORD_INCLUDE, orderBy: { createdAt: 'asc' }, take: 200 })
  return rows.map(recordView)
}

// Kept for the invoice path: the shared way to turn a bought asset into a register row.
export async function createProcurementRecord(
  tx: FinancialTx,
  input: { assetId: string; category: string; cost: Decimal; capitalisedAt: Date; supplierInvoiceId: string; transactionId: string; actorUid: string; policy: ActivePolicy },
): Promise<string> {
  const terms = termsFor(input.policy, input.category, input.cost)
  const record = await tx.fixedAssetRecord.create({
    data: {
      assetId: input.assetId, policyId: terms.policyId, policyRevision: terms.policyRevision, category: terms.category,
      method: terms.method, usefulLifeMonths: terms.usefulLifeMonths, annualRatePercent: terms.annualRatePercent,
      cost: input.cost, residualValue: terms.residualValue, openingAccumulated: 0, accumulatedDepreciation: 0,
      capitalisedAt: input.capitalisedAt, depreciateFrom: await firstDepreciationMonth(tx, input.capitalisedAt),
      status: 'ACTIVE', kind: 'PROCUREMENT', supplierInvoiceId: input.supplierInvoiceId, financialTransactionId: input.transactionId,
      requestedByUid: input.actorUid, decidedByUid: input.actorUid, decidedAt: new Date(),
    },
    select: { id: true },
  })
  return record.id
}
