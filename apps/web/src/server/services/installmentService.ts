import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import * as auditService from '@/server/services/auditService'
import { addMonths, addWeeks } from 'date-fns'
import * as settingsService from '@/server/services/settingsService'
import { splitPlan } from '@/server/services/installmentReconciliationService' // [P3-09]

export type InstallmentFrequency = 'MONTHLY' | 'TERM_WISE'

// Create an installment plan for an invoice
export async function createInstallmentPlan(
  invoiceId: string,
  frequency: InstallmentFrequency,
  count: number, // number of installments e.g. 3 for term-wise, 6 for bi-monthly
  startDate: Date,
  actorUid: string
): Promise<string> {
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
  })

  if (invoice.status === 'PAID') {
    throw new Error('Cannot create installment plan for a fully paid invoice')
  }

  // Check no plan already exists
  const existing = await prisma.installmentPlan.findUnique({ where: { invoiceId } })
  if (existing) throw new Error('Installment plan already exists for this invoice')

  // [P3-09] With finance.v2.receivables on: not for a void invoice, and the amounts add up to the balance to the cent (INV-23).
  const receivablesV2 = await settingsService.isFinanceV2('receivables')
  if (receivablesV2 && invoice.status === 'VOID') {
    throw new Error('Cannot create an installment plan for a void invoice')
  }
  const totalAmount = Number(invoice.balance)
  const v2Parts = receivablesV2 ? splitPlan(invoice.balance.toString(), count).map((p) => p.toNumber()) : null
  const baseAmount = v2Parts ? (v2Parts[0] ?? 0) : Math.floor((totalAmount / count) * 100) / 100
  const lastAmount = v2Parts ? (v2Parts[count - 1] ?? 0) : totalAmount - baseAmount * (count - 1) // absorb rounding diff

  // [P1-11] The plan, its instalments and the audit row are saved together, or not at all.
  const plan = await prisma.$transaction(async (tx) => {
    const created = await tx.installmentPlan.create({
      data: { invoiceId, totalAmount, createdByUid: actorUid },
    })

    const installmentData = Array.from({ length: count }, (_, i) => {
      const dueDate = frequency === 'MONTHLY' ? addMonths(startDate, i) : addWeeks(startDate, i * 16) // ~term length

      return {
        planId: created.id,
        dueDate,
        amount: i === count - 1 ? lastAmount : baseAmount,
        status: 'PENDING' as const,
      }
    })

    await tx.installment.createMany({ data: installmentData })
    await auditService.recordFinancial(tx, {
      action: 'finance.installment_plan_created', entityType: 'InstallmentPlan', entityId: created.id, actorUid,
      after: { invoiceId, totalAmount, frequency, installments: installmentData },
    })
    return created
  })

  logger.info({
    event: 'installment_plan.created',
    planId: plan.id,
    invoiceId,
    count,
    frequency,
    actorUid,
  })

  return plan.id
}

export async function getInstallmentPlan(invoiceId: string) {
  return prisma.installmentPlan.findUnique({
    where: { invoiceId },
    include: { installments: { orderBy: { dueDate: 'asc' } } },
  })
}

// Mark overdue installments — called by Cloud Scheduler daily
export async function markOverdueInstallments(): Promise<number> {
  // [P3-09] With finance.v2.receivables on, what counts is what is still owed on the instalment, and an instalment of an
  // invoice that is paid or void is never overdue. A part-paid instalment past its day is OVERDUE too.
  if (await settingsService.isFinanceV2('receivables')) {
    const now = new Date()
    const count = await prisma.$executeRaw`
      UPDATE "installments" i SET "status" = 'OVERDUE'::"InstallmentStatus"
        FROM "installment_plans" p JOIN "invoices" v ON v."id" = p."invoiceId"
       WHERE i."planId" = p."id" AND i."status" IN ('PENDING', 'PARTIAL') AND i."dueDate" < ${now}
         AND i."paidAmount" < i."amount" AND v."status" NOT IN ('PAID', 'VOID')`
    logger.info({ event: 'installments.overdue_marked', count, v2: true })
    return count
  }
  const result = await prisma.installment.updateMany({
    where: {
      status: 'PENDING',
      dueDate: { lt: new Date() },
    },
    data: { status: 'OVERDUE' },
  })
  logger.info({ event: 'installments.overdue_marked', count: result.count })
  return result.count
}