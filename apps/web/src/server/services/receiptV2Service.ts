/**
 * apps/web/src/server/services/receiptV2Service.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-10 (X-25, A1-F5; Part 4 §3.4).
 * [PURPOSE]: The receipt of a payment recorded under finance.v2.receivables, drawn after the money has committed.
 *   - The number is RCT-YYYY-000000, taken with the payment. A payment from before has no such number: while its receipt
 *     has never been drawn it is given one when first drawn; once it has been drawn it keeps the number it printed.
 *   - The receipt prints the name and last four digits of the account the money went into, as they were when it was
 *     recorded (snapshot on the payment), never the full number.
 *   - A payment that has been reversed has a second, stamped receipt ("REVERSED on …"), kept apart from the original,
 *     which is never overwritten.
 *   - Drawing the file never changes the money: a failure leaves the payment as it is and the file is drawn the next time
 *     someone opens it.
 */

import 'server-only'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { formatReceiptNumber, legacyReceiptNumber, receiptAccountLabel, RECEIPT_COUNTER_KEY } from '@/lib/receiptNumber'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { generateReceipt } from '@/server/services/receiptService'
import { getSchoolBranding } from '@/server/services/notificationService'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'

/** The number to print for a payment, and whether it still has to be given one. */
export function receiptNumberFor(
  payment: { receiptNumber: string | null; receiptKey: string | null; id: string },
  prefix: string,
): { number: string; needsAssigning: boolean } {
  if (payment.receiptNumber) return { number: payment.receiptNumber, needsAssigning: false }
  // A receipt already drawn before the new numbering keeps what it printed.
  if (payment.receiptKey) return { number: legacyReceiptNumber(prefix, payment.id), needsAssigning: false }
  return { number: '', needsAssigning: true }
}

async function assignReceiptNumber(paymentId: string, paidAt: Date): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const fresh = await tx.payment.findUnique({ where: { id: paymentId }, select: { receiptNumber: true } })
    if (fresh?.receiptNumber) return fresh.receiptNumber
    const year = paidAt.getUTCFullYear()
    const number = formatReceiptNumber(year, await nextNumber(tx, RECEIPT_COUNTER_KEY, year))
    const claimed = await tx.payment.updateMany({ where: { id: paymentId, receiptNumber: null }, data: { receiptNumber: number } })
    if (claimed.count !== 1) throw new Error('The receipt number was taken by another request.')
    return number
  })
}

/**
 * The file id of the payment's receipt (the stamped one when the payment is reversed), drawing and keeping it if it is not
 * there yet. Null only when the student can no longer be found.
 */
export async function ensureReceiptV2(paymentId: string): Promise<string | null> {
  const payment = await prisma.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: {
      invoice: { select: { id: true, studentId: true, academicYear: true, term: true } },
      financialAccount: { select: { displayName: true, accountNumberLast4: true } },
    },
  })
  const reversed = payment.status === 'REVERSED'
  const existing = reversed ? payment.reversedReceiptKey : payment.receiptKey
  if (existing) return existing

  const student = await prisma.student.findUnique({
    where: { id: payment.invoice.studentId },
    select: { firstName: true, lastName: true, registrationNo: true },
  })
  if (!student) return null

  const [branding, prefix] = await Promise.all([getSchoolBranding(), settingsService.get(SETTING_KEYS.RECEIPT_PREFIX)])
  const decided = receiptNumberFor(payment, String(prefix ?? 'RCT'))
  const number = decided.needsAssigning ? await assignReceiptNumber(payment.id, payment.paidAt) : decided.number

  const accountLabel = receiptAccountLabel(
    payment.receiptAccountName ?? payment.financialAccount?.displayName ?? null,
    payment.receiptAccountLast4 ?? payment.financialAccount?.accountNumberLast4 ?? null,
  )

  const fileId = await generateReceipt(
    payment.id,
    payment.invoice,
    { amount: Number(payment.amount), method: String(payment.method), reference: payment.reference ?? null, recordedAt: payment.paidAt },
    student,
    { schoolName: branding.schoolName, schoolAddress: branding.schoolAddress, schoolPhone: branding.schoolPhone, schoolEmail: branding.schoolEmail },
    String(prefix ?? 'RCT'),
    {
      receiptNumber: number,
      accountLabel,
      reversal: reversed ? { reversedAt: payment.reversedAt ?? new Date(), reason: payment.reversalReason ?? null } : null,
    },
  )

  // Keep the file only if nobody else did first; the loser's file is simply unused.
  const claimed = await prisma.payment.updateMany({
    where: reversed ? { id: payment.id, reversedReceiptKey: null } : { id: payment.id, receiptKey: null },
    data: reversed ? { reversedReceiptKey: fileId } : { receiptKey: fileId },
  })
  if (claimed.count !== 1) {
    const again = await prisma.payment.findUnique({ where: { id: payment.id }, select: { receiptKey: true, reversedReceiptKey: true } })
    const kept = reversed ? again?.reversedReceiptKey : again?.receiptKey
    if (kept) return kept
    logger.warn({ event: 'receipt.key_not_saved', paymentId: payment.id })
  }
  return fileId
}
