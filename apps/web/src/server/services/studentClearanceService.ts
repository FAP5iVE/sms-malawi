/**
 * apps/web/src/server/services/studentClearanceService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.1 (docs/student-360, Part 4 §4, decision D-08).
 * [PURPOSE]: What a student still has open when they leave: fees, credit, scholarships, loans and fines.
 *   Read-only, composed from the finance and library records; it computes no new money and never blocks an exit.
 *   The result is stored on the closing enrollment row and in the audit entry (lifecycleService), and
 *   read back from the audit entry for the profile's Exit record card.
 */
import 'server-only'

import { prisma } from '@/lib/prisma'
import { round2, sub, sum } from '@/lib/money'
import * as settingsService from '@/server/services/settingsService'
import * as studentCreditService from '@/server/services/studentCreditService'
import { SETTING_KEYS } from '@shared/types/settings'
import { OPEN_FINE_STATUSES } from '@shared/schemas/finance'
import { formatMWK } from '@shared/constants/malawi'
import type { ApiExitRecord, ClearanceRecord, ClearanceSnapshot } from '@shared/types/clearance'

const fail = (status: number, message: string) => Object.assign(new Error(message), { status })

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const money = (text: string) => formatMWK(Number(text))

function holdsFor(s: Pick<ClearanceSnapshot, 'fees' | 'schol' | 'library'>): string[] {
  const holds: string[] = []
  if (Number(s.fees.outstanding) > 0) {
    holds.push(`${money(s.fees.outstanding)} in unpaid fees (${plural(s.fees.openInvoices, 'invoice')})`)
  }
  if (Number(s.fees.unappliedCredit) > 0) holds.push(`${money(s.fees.unappliedCredit)} of credit not yet used or refunded`)
  if (s.schol.activeScholarships > 0) holds.push(plural(s.schol.activeScholarships, 'active scholarship'))
  if (s.library.activeLoans.length > 0) {
    holds.push(`${plural(s.library.activeLoans.length, 'library book')} not returned`)
  }
  if (s.library.unpaidFines > 0) {
    holds.push(`${money(s.library.unpaidFineAmount)} in unpaid library fines (${plural(s.library.unpaidFines, 'fine')})`)
  }
  return holds
}

function activeScholarshipWhere(studentId: string, academicYear: string, now: Date) {
  return {
    studentId,
    approvalStatus: 'APPROVED' as const,
    isActive:       true,
    academicYear:   { gte: academicYear },
    OR:             [{ endsAt: null }, { endsAt: { gt: now } }],
  }
}

/** Which of these students still owe fees, by the same rule the clearance uses (SIS-7.1 retention review). */
export async function studentsOwingFees(studentIds: string[]): Promise<Set<string>> {
  if (studentIds.length === 0) return new Set()
  const rows = await prisma.invoice.findMany({
    where:    { studentId: { in: studentIds }, status: { not: 'VOID' }, balance: { gt: 0 } },
    select:   { studentId: true },
    distinct: ['studentId'],
  })
  return new Set(rows.map((r) => r.studentId))
}

/** The scholarships counted as active above, named (SIS-6.3, the Accounts tab). */
export async function listActiveScholarships(studentId: string, academicYear: string) {
  return prisma.scholarship.findMany({
    where:   activeScholarshipWhere(studentId, academicYear, new Date()),
    select:  { id: true, name: true, academicYear: true, sponsorName: true },
    orderBy: [{ academicYear: 'asc' }, { name: 'asc' }],
  })
}

export async function compute(studentId: string): Promise<ClearanceSnapshot> {
  const student = await prisma.student.findUnique({ where: { id: studentId }, select: { id: true } })
  if (!student) throw fail(404, 'Student not found.')

  const now = new Date()
  const [academicYear, term] = await Promise.all([
    settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR),
    settingsService.get(SETTING_KEYS.CURRENT_TERM),
  ])
  const [invoices, unappliedCredit, activeScholarships, charges, loans, fines] = await Promise.all([
    prisma.invoice.findMany({
      where:  { studentId, status: { not: 'VOID' }, balance: { gt: 0 } },
      select: { balance: true },
    }),
    studentCreditService.openCreditTotal(prisma, studentId),
    prisma.scholarship.count({ where: activeScholarshipWhere(studentId, academicYear, now) }),
    prisma.sponsorCharge.findMany({
      where:  { studentId, status: { in: ['OPEN', 'PARTIAL'] } },
      select: { amount: true, paidAmount: true },
    }),
    prisma.borrowing.findMany({
      where:   { studentId, status: { in: ['ACTIVE', 'OVERDUE'] } },
      select:  { dueDate: true, status: true, book: { select: { title: true } } },
      orderBy: { dueDate: 'asc' },
    }),
    prisma.libraryFine.findMany({
      where:  { studentId, status: { in: [...OPEN_FINE_STATUSES] } },
      select: { amount: true, amountPaid: true },
    }),
  ])

  const parts = {
    fees: {
      outstanding:     sum(invoices.map((i) => round2(i.balance))).toFixed(2),
      openInvoices:    invoices.length,
      unappliedCredit: round2(unappliedCredit).toFixed(2),
    },
    schol: {
      activeScholarships,
      sponsorBalances: sum(charges.map((c) => sub(round2(c.amount), round2(c.paidAmount)))).toFixed(2),
    },
    library: {
      activeLoans: loans.map((l) => ({
        bookTitle: l.book.title,
        dueDate:   l.dueDate.toISOString().slice(0, 10),
        overdue:   l.status === 'OVERDUE' || l.dueDate.getTime() < now.getTime(),
      })),
      unpaidFines:      fines.length,
      unpaidFineAmount: sum(fines.map((f) => sub(round2(f.amount), round2(f.amountPaid)))).toFixed(2),
    },
  }
  const holds = holdsFor(parts)

  return { asOf: now.toISOString(), academicYear, term, ...parts, holds, clear: holds.length === 0 }
}

export interface ExitViewer {
  seesFees: boolean
  seesLibrary: boolean
  seesNote: boolean
}

/** A stored value is JSON: only the parts that have their shape are shown. */
function recordFor(stored: unknown, viewer: ExitViewer): ClearanceRecord | null {
  const s = stored as Partial<ClearanceSnapshot> | null | undefined
  if (!s || typeof s !== 'object' || typeof s.asOf !== 'string') return null
  const record: ClearanceRecord = {
    asOf: s.asOf,
    ...(viewer.seesFees && s.fees ? { fees: s.fees } : {}),
    ...(viewer.seesFees && s.schol ? { schol: s.schol } : {}),
    ...(viewer.seesLibrary && s.library ? { library: s.library } : {}),
  }
  return record.fees || record.schol || record.library ? record : null
}

/**
 * The current exit of an archived student. The clearance comes from the audit entry of that exit: a student
 * with no class has no enrollment row, and an older row would belong to an earlier exit.
 */
export async function exitRecord(studentId: string, viewer: ExitViewer): Promise<ApiExitRecord | null> {
  const student = await prisma.student.findUnique({
    where:  { id: studentId },
    select: { status: true, exitReason: true, exitDate: true, exitNote: true },
  })
  if (!student || student.status !== 'ARCHIVED') return null

  const entries = await prisma.auditLog.findMany({
    where:   { entityType: 'Student', entityId: studentId, action: { in: ['student.archive', 'student.status_changed'] } },
    orderBy: { createdAt: 'desc' },
    take:    1,
    select:  { metadata: true },
  })
  const metadata = entries[0]?.metadata as { context?: { clearance?: unknown } } | null | undefined

  return {
    reason:    student.exitReason,
    date:      student.exitDate ? student.exitDate.toISOString() : null,
    ...(viewer.seesNote ? { note: student.exitNote } : {}),
    clearance: recordFor(metadata?.context?.clearance, viewer),
  }
}
