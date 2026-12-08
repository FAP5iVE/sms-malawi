/**
 * apps/web/src/server/services/fineDeductionService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-08 (D-23, OQ-12). BUILT, OFF BY DEFAULT.
 * [PURPOSE]: Taking a staff member's library fine from their salary, with their recorded consent and HR approval.
 *   The owner decided (2026-12-06) that this channel stays OFF. It works only when ALL of these are on:
 *     - the setting `library_fines_staff_payroll_deduction_enabled`,
 *     - `finance.v2.payroll` (the P5 payroll calculation and lock), and
 *     - `finance.v2.fines` (fines kept on the receivable ledger, so the fine has a receivable for payroll to clear).
 *   Until then every function that records, approves or plans refuses, and payroll calls none of them.
 *
 *   recordConsent      Finance records the signed consent for one PENDING fine (evidence file; the amount may not be lower than
 *                      the fine, because a fine is taken whole: the library fine record has no part payments).
 *   approveConsent     HR approves (not the person who recorded it, not the borrower; the database also refuses the first).
 *   revokeConsent      withdraws a consent that has not been used.
 *   planFor            for payroll generation: the fine each consenting staff member would lose this month, never more than
 *                      the consent, the unpaid fine, or the school's cap on a share of net pay; zero when it does not fit.
 *   applyAtLock        inside the lock transaction: the fine becomes PAID (cleared by "payroll:<run>"), the consent USED.
 *   undoAtRollback     inside the rollback transaction: the fine is PENDING again and the consent APPROVED.
 *   The credit to "Fines receivable" for the amount is already in the lock entry (payrollLockService).
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { gt, sub, sum, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
import type { Prisma } from '@prisma/client'
import type { Decimal } from '@prisma/client/runtime/library'

export async function isEnabled(): Promise<boolean> {
  return (await settingsService.get(SETTING_KEYS.LIBRARY_FINES_STAFF_PAYROLL_DEDUCTION_ENABLED)) === true
}

/** The setting is on AND the modules it depends on are on. Anything less and the channel is shut. */
export async function isActive(): Promise<boolean> {
  if (!(await isEnabled())) return false
  const [payroll, fines] = await Promise.all([settingsService.isFinanceV2('payroll'), settingsService.isFinanceV2('fines')])
  return payroll && fines
}

export async function assertActive(): Promise<void> {
  if (!(await isEnabled())) {
    throw new FinancialError('NOT_CONFIGURED', 409, 'Taking library fines from salary is switched off at this school.')
  }
  if (!(await isActive())) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Taking library fines from salary also needs "Payroll" and "Fines" turned on under Settings → Finance → Rollout.',
    )
  }
}

/** The most that library fines may take from one month's net pay, as a share of it, in whole currency units rounded down. */
export function capDeduction(consentMax: MoneyLike, fineOutstanding: MoneyLike, netBeforeFine: MoneyLike, maxPercentOfNet: number) {
  const share = sub(netBeforeFine, 0).mul(maxPercentOfNet).div(100).toDecimalPlaces(2, 1 /* ROUND_DOWN */)
  const smallest = [consentMax, fineOutstanding, share]
    .map((x) => sub(x, 0))
    .reduce((a, b) => (gt(a, b) ? b : a))
  return gt(smallest, ZERO) ? smallest : ZERO
}

export interface RecordConsentInput {
  fineId: string
  consentedAt: Date
  consentEvidenceKey: string
  maxAmount: string
}

export async function recordConsent(input: RecordConsentInput, actorUid: string) {
  await assertActive()
  if (!input.consentEvidenceKey.trim()) throw new FinancialError('VALIDATION_ERROR', 400, 'Attach the signed consent.')
  const fine = await prisma.libraryFine.findUnique({ where: { id: input.fineId } })
  if (!fine || !fine.staffId) throw new FinancialError('NOT_FOUND', 404, 'That is not a fine charged to a staff member.')
  if (fine.status !== 'PENDING') throw new FinancialError('STATE_CONFLICT', 409, `This fine is ${fine.status.toLowerCase()}, so it cannot be taken from salary.`)
  if (!gt(sum([input.maxAmount]), sub(fine.amount, 0).minus(0.0001))) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'A fine is taken whole: the consent must cover the full amount of the fine.')
  }
  const actor = await resolvePerson(prisma, actorUid)
  assertSegregation('SoD-14', actor, { staffId: fine.staffId }, 'You cannot record the consent for your own fine.')
  try {
    return await prisma.fineDeductionConsent.create({
      data: {
        fineId: fine.id, staffId: fine.staffId, consentedAt: input.consentedAt,
        consentEvidenceKey: input.consentEvidenceKey, maxAmount: input.maxAmount, recordedByUid: actorUid,
      },
    })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This fine already has a consent waiting or approved.')
    }
    throw err
  }
}

/** HR approves a consent. Not the person who recorded it, and not the borrower. */
export async function approveConsent(consentId: string, actorUid: string) {
  await assertActive()
  const consent = await prisma.fineDeductionConsent.findUnique({ where: { id: consentId } })
  if (!consent) throw new FinancialError('NOT_FOUND', 404, 'Consent not found.')
  if (consent.recordedByUid === actorUid) {
    throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You recorded this consent, so another person in HR must approve it.')
  }
  const actor = await resolvePerson(prisma, actorUid)
  assertSegregation('SoD-14', actor, { staffId: consent.staffId }, 'You cannot approve a deduction from your own pay.')
  const claim = await prisma.fineDeductionConsent.updateMany({
    where: { id: consentId, status: 'REQUESTED' },
    data: { status: 'APPROVED', approvedByHrUid: actorUid, approvedAt: new Date() },
  })
  if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This consent was already decided.')
  return prisma.fineDeductionConsent.findUniqueOrThrow({ where: { id: consentId } })
}

export async function revokeConsent(consentId: string) {
  const claim = await prisma.fineDeductionConsent.updateMany({
    where: { id: consentId, status: { in: ['REQUESTED', 'APPROVED'] } },
    data: { status: 'REVOKED', revokedAt: new Date() },
  })
  if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This consent can no longer be revoked.')
}

export async function listConsents(filter: { status?: 'REQUESTED' | 'APPROVED' | 'REVOKED' | 'USED' } = {}) {
  const rows = await prisma.fineDeductionConsent.findMany({
    where: { status: filter.status }, orderBy: { createdAt: 'desc' }, take: 200,
  })
  const fines = await prisma.libraryFine.findMany({
    where: { id: { in: rows.map((r) => r.fineId) } }, select: { id: true, amount: true, bookTitle: true, status: true },
  })
  const staff = await prisma.staffProfile.findMany({
    where: { id: { in: rows.map((r) => r.staffId) } }, select: { id: true, firstName: true, lastName: true },
  })
  const fineById = new Map(fines.map((f) => [f.id, f]))
  const staffById = new Map(staff.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))
  return rows.map((r) => ({
    ...r,
    staffName: staffById.get(r.staffId) ?? 'Unknown staff',
    fine: fineById.get(r.fineId) ?? null,
  }))
}

export interface PlannedFine {
  amount: Decimal
  consentId: string
}

/**
 * For payroll generation: the fine each consenting staff member would lose this month. `netBeforeFine` is the pay left
 * after tax, pension and the loan. Returns an empty map while the channel is off. A fine that does not fit inside the cap
 * this month is left for a later one (it is not part-paid).
 */
export async function planFor(netBeforeFine: ReadonlyMap<string, MoneyLike>): Promise<Map<string, PlannedFine>> {
  const planned = new Map<string, PlannedFine>()
  if (netBeforeFine.size === 0 || !(await isActive())) return planned
  const maxPercent = await settingsService.get(SETTING_KEYS.LIBRARY_FINES_MAX_DEDUCTION_PERCENT_OF_NET)
  const consents = await prisma.fineDeductionConsent.findMany({
    where: { status: 'APPROVED', staffId: { in: [...netBeforeFine.keys()] } }, orderBy: { createdAt: 'asc' },
  })
  const fines = await prisma.libraryFine.findMany({
    where: { id: { in: consents.map((c) => c.fineId) }, status: 'PENDING' }, select: { id: true, amount: true },
  })
  const fineById = new Map(fines.map((f) => [f.id, f]))
  for (const c of consents) {
    if (planned.has(c.staffId)) continue
    const fine = fineById.get(c.fineId)
    const net = netBeforeFine.get(c.staffId)
    if (!fine || net === undefined) continue
    const amount = capDeduction(c.maxAmount, fine.amount, net, maxPercent)
    if (gt(amount, ZERO) && amount.equals(sub(fine.amount, 0))) planned.set(c.staffId, { amount, consentId: c.id })
  }
  return planned
}

/** Inside the lock transaction: each payslip that lost a fine settles it. */
export async function applyAtLock(
  tx: FinancialTx,
  runId: string,
  payslips: ReadonlyArray<{ id: string; staffId: string | null; staffName: string; fineDeduction: Prisma.Decimal }>,
): Promise<void> {
  for (const p of payslips) {
    if (!gt(p.fineDeduction, ZERO)) continue
    if (!p.staffId) throw new FinancialError('STATE_CONFLICT', 409, `${p.staffName} has no staff record, so the fine on their payslip cannot be settled.`)
    const consent = await tx.fineDeductionConsent.findFirst({ where: { staffId: p.staffId, status: 'APPROVED' }, orderBy: { createdAt: 'asc' } })
    const fine = consent ? await tx.libraryFine.findUnique({ where: { id: consent.fineId } }) : null
    if (!consent || !fine || fine.status !== 'PENDING' || !fine.amount.equals(p.fineDeduction)) {
      throw new FinancialError('STATE_CONFLICT', 409,
        `${p.staffName}'s fine or consent changed since this run was made. Void the run and generate it again.`)
    }
    const settled = await tx.libraryFine.updateMany({
      where: { id: fine.id, status: 'PENDING' }, data: { status: 'PAID', paidAt: new Date(), clearedByUid: `payroll:${runId}` },
    })
    const used = await tx.fineDeductionConsent.updateMany({
      where: { id: consent.id, status: 'APPROVED' },
      data: { status: 'USED', appliedPayrollRunId: runId, appliedPayslipId: p.id, appliedAt: new Date() },
    })
    if (settled.count !== 1 || used.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, `${p.staffName}'s fine was settled by someone else just now. Reload and try again.`)
    }
  }
}

/** Inside the rollback transaction: a fine that payroll settled for this run becomes unpaid again. */
export async function undoAtRollback(tx: FinancialTx, runId: string): Promise<void> {
  const used = await tx.fineDeductionConsent.findMany({ where: { appliedPayrollRunId: runId, status: 'USED' } })
  for (const c of used) {
    await tx.libraryFine.updateMany({
      where: { id: c.fineId, status: 'PAID', clearedByUid: `payroll:${runId}` },
      data: { status: 'PENDING', paidAt: null, clearedByUid: null },
    })
    await tx.fineDeductionConsent.update({
      where: { id: c.id }, data: { status: 'APPROVED', appliedPayrollRunId: null, appliedPayslipId: null, appliedAt: null },
    })
  }
}
