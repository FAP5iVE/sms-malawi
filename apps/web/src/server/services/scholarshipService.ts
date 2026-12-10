/**
 * apps/web/src/server/services/scholarshipService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-08 (SM-21, D-16, X-24, SoD-01; Part 4 §4.3).
 * [PURPOSE]: The life of a scholarship award, behind finance.v2.receivables.
 *
 *   DRAFT      Finance prepares it: student, year, kind and size (a percentage is at most 100), who funds it. One active
 *              award per student and year (D-16): a second is refused with the name of the first.
 *   PENDING    Submitted. A sponsor-funded award needs its agreement file first.
 *   APPROVED   A High Rank person who did not prepare it approves. Only now can it reach an invoice.
 *   REJECTED   Refused with a reason (or withdrawn by its preparer). It is no longer active, so the student can be given another.
 *
 * Awards that existed before this are APPROVED and school-funded; nothing here changes how they work.
 * Invoices already raised keep the discount they were raised with; ending an award only stops it reaching later ones.
 */

import 'server-only'
import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, assertUploadAllowed, getSignedViewUrl, uploadFile } from '@/lib/storage'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import * as auditService from '@/server/services/auditService'
import type { CreateScholarshipV2Input } from '@shared/schemas/finance'

const EVIDENCE_OWNER = 'Scholarship'
export const AGREEMENT_KIND = 'SPONSOR_AGREEMENT'

export interface AgreementUpload { buffer: Buffer; originalname: string; mimetype: string }

const dayDate = (day: string) => new Date(`${day}T12:00:00.000Z`)

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === 'P2002'

function duplicateAward(existing: { name: string; approvalStatus: string } | null, academicYear: string): FinancialError {
  return new FinancialError(
    'DUPLICATE', 409,
    existing
      ? `This student already has an active award for ${academicYear}: "${existing.name}" (${existing.approvalStatus.toLowerCase()}). End that one first, or change it instead.`
      : `This student already has an active award for ${academicYear}.`,
  )
}

// ─── CREATE ──────────────────────────────────────────────────────────────────

export async function createScholarship(data: CreateScholarshipV2Input, actorUid: string, actorRole: string) {
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const student = await tx.student.findUnique({ where: { id: data.studentId }, select: { id: true } })
    if (!student) throw new FinancialError('NOT_FOUND', 404, 'That student does not exist.')

    let sponsorType: string | null = null
    let sponsorName: string | null = null
    if (data.fundingType === 'SPONSOR') {
      const sponsor = await tx.sponsor.findUnique({ where: { id: data.sponsorId ?? '' } })
      if (!sponsor) throw new FinancialError('NOT_FOUND', 404, 'That sponsor does not exist.')
      if (!sponsor.isActive) throw new FinancialError('STATE_CONFLICT', 409, `${sponsor.name} is not active, so it cannot fund a new award.`)
      sponsorType = sponsor.type
      sponsorName = sponsor.name
    }

    const existing = await tx.scholarship.findFirst({
      where: { studentId: data.studentId, academicYear: data.academicYear, isActive: true },
      select: { name: true, approvalStatus: true },
    })
    if (existing) throw duplicateAward(existing, data.academicYear)

    try {
      const created = await tx.scholarship.create({
        data: {
          name: data.name.trim(),
          studentId: data.studentId,
          discountType: data.discountType,
          value: data.value,
          academicYear: data.academicYear,
          notes: data.notes ?? null,
          fundingType: data.fundingType,
          sponsorId: data.fundingType === 'SPONSOR' ? data.sponsorId ?? null : null,
          sponsorType: sponsorType as never,
          sponsorName,
          endsAt: data.endsAt ? dayDate(data.endsAt) : null,
          approvalStatus: 'DRAFT',
          isActive: true,
          createdByUid: actorUid,
        },
      })
      await auditService.recordFinancial(tx, {
        action: 'finance.scholarship_created', entityType: 'Scholarship', entityId: created.id, actorUid, actorRole,
        after: { name: created.name, studentId: created.studentId, fundingType: created.fundingType, sponsorId: created.sponsorId, approvalStatus: 'DRAFT' },
      })
      return created
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateAward(null, data.academicYear)
      throw err
    }
  })
}

// ─── AGREEMENT (evidence) ────────────────────────────────────────────────────

/** The newest agreement file of an award, if any. Replacing it adds a row and marks the old one superseded; nothing is deleted. */
export async function currentAgreement(scholarshipId: string) {
  return prisma.financialEvidence.findFirst({
    where: { ownerType: EVIDENCE_OWNER, ownerId: scholarshipId, kind: AGREEMENT_KIND as never, supersededById: null },
    orderBy: { uploadedAt: 'desc' },
  })
}

export async function agreementView(scholarshipId: string) {
  const file = await currentAgreement(scholarshipId)
  if (!file) return null
  return { fileName: file.fileName, uploadedAt: file.uploadedAt, url: await getSignedViewUrl(file.fileKey) }
}

export async function attachAgreement(scholarshipId: string, file: AgreementUpload, actorUid: string, actorRole: string) {
  const award = await prisma.scholarship.findUnique({ where: { id: scholarshipId } })
  if (!award) throw new FinancialError('NOT_FOUND', 404, 'That award does not exist.')
  if (award.fundingType !== 'SPONSOR') throw new FinancialError('STATE_CONFLICT', 409, 'Only a sponsor-funded award has an agreement.')
  if (award.approvalStatus !== 'DRAFT') {
    throw new FinancialError('STATE_CONFLICT', 409, 'The agreement can only be added or replaced while the award is still a draft.')
  }
  assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
  // The file goes to storage first, so no database transaction waits on the network.
  const stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex')

  return runFinancialTransaction({ actorUid }, async (tx) => {
    const previous = await tx.financialEvidence.findMany({
      where: { ownerType: EVIDENCE_OWNER, ownerId: scholarshipId, kind: AGREEMENT_KIND as never, supersededById: null }, select: { id: true },
    })
    const row = await tx.financialEvidence.create({
      data: {
        ownerType: EVIDENCE_OWNER, ownerId: scholarshipId, kind: AGREEMENT_KIND as never, fileKey: stored.fileId, fileName: file.originalname,
        mimeType: file.mimetype, sizeBytes: file.buffer.length, sha256, uploadedByUid: actorUid,
      },
    })
    if (previous.length) {
      await tx.financialEvidence.updateMany({ where: { id: { in: previous.map((p) => p.id) } }, data: { supersededById: row.id } })
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.scholarship_agreement_attached', entityType: 'Scholarship', entityId: scholarshipId, actorUid, actorRole,
      after: { fileName: file.originalname, evidenceSha256: sha256, replaced: previous.length },
    })
    return { id: row.id, fileName: row.fileName, uploadedAt: row.uploadedAt }
  })
}

// ─── SUBMIT / APPROVE / REJECT / END ─────────────────────────────────────────

export async function submitScholarship(id: string, actorUid: string, actorRole: string, now: Date = new Date()) {
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const award = await tx.scholarship.findUnique({ where: { id } })
    if (!award) throw new FinancialError('NOT_FOUND', 404, 'That award does not exist.')
    if (award.approvalStatus !== 'DRAFT') throw new FinancialError('STATE_CONFLICT', 409, 'Only a draft can be sent for approval.')
    if (award.fundingType === 'SPONSOR') {
      const agreement = await tx.financialEvidence.count({
        where: { ownerType: EVIDENCE_OWNER, ownerId: id, kind: AGREEMENT_KIND as never, supersededById: null },
      })
      if (agreement === 0) {
        throw new FinancialError('EVIDENCE_REQUIRED', 422, 'A sponsor-funded award needs the sponsor\'s agreement file before it can be sent for approval.')
      }
    }
    const claim = await tx.scholarship.updateMany({
      where: { id, approvalStatus: 'DRAFT' }, data: { approvalStatus: 'PENDING', submittedAt: now, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This award has already been sent for approval.')
    await auditService.recordFinancial(tx, {
      action: 'finance.scholarship_submitted', entityType: 'Scholarship', entityId: id, actorUid, actorRole,
    })
    return tx.scholarship.findUniqueOrThrow({ where: { id } })
  })
}

export async function approveScholarship(id: string, approverUid: string, approverRole: string, notes?: string, now: Date = new Date()) {
  return runFinancialTransaction({ actorUid: approverUid }, async (tx) => {
    const award = await tx.scholarship.findUnique({ where: { id } })
    if (!award) throw new FinancialError('NOT_FOUND', 404, 'That award does not exist.')
    if (award.createdByUid && award.createdByUid === approverUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You prepared this award, so someone else must approve it.')
    }
    const claim = await tx.scholarship.updateMany({
      where: { id, approvalStatus: 'PENDING', isActive: true },
      data: { approvalStatus: 'APPROVED', approvedByUid: approverUid, approvedAt: now, decisionNotes: notes?.trim() || null, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This award is not waiting for approval.')
    await auditService.recordFinancial(tx, {
      action: 'finance.scholarship_approved', entityType: 'Scholarship', entityId: id, actorUid: approverUid, actorRole: approverRole,
      after: { name: award.name, studentId: award.studentId, preparedByUid: award.createdByUid }, reason: notes?.trim() || undefined,
    })
    return tx.scholarship.findUniqueOrThrow({ where: { id } })
  })
}

/** Reject (someone else, with a reason) or withdraw (the preparer). Either way the award stops being active. */
async function closeAward(id: string, uid: string, role: string, how: 'REJECT' | 'WITHDRAW', notes: string | undefined, now: Date) {
  return runFinancialTransaction({ actorUid: uid }, async (tx) => {
    const award = await tx.scholarship.findUnique({ where: { id } })
    if (!award) throw new FinancialError('NOT_FOUND', 404, 'That award does not exist.')
    if (how === 'REJECT') {
      if (award.createdByUid && award.createdByUid === uid) {
        throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You prepared this award, so someone else must decide it.')
      }
      if (!notes?.trim()) throw new FinancialError('VALIDATION_ERROR', 422, 'Say why it is being rejected.')
    } else if (award.createdByUid !== uid) {
      throw new FinancialError('FORBIDDEN', 403, 'Only the person who prepared an award can withdraw it.')
    }
    const claim = await tx.scholarship.updateMany({
      where: { id, approvalStatus: how === 'REJECT' ? 'PENDING' : { in: ['DRAFT', 'PENDING'] } },
      data: {
        approvalStatus: 'REJECTED', isActive: false, decisionNotes: how === 'REJECT' ? notes!.trim() : `Withdrawn by the preparer${notes?.trim() ? `: ${notes.trim()}` : ''}`,
        ...(how === 'REJECT' ? { rejectedByUid: uid, rejectedAt: now } : {}), version: { increment: 1 },
      },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This award has already moved on, so it can no longer be changed.')
    await auditService.recordFinancial(tx, {
      action: how === 'REJECT' ? 'finance.scholarship_rejected' : 'finance.scholarship_withdrawn', entityType: 'Scholarship', entityId: id,
      actorUid: uid, actorRole: role, reason: notes?.trim() || undefined,
    })
    return tx.scholarship.findUniqueOrThrow({ where: { id } })
  })
}

export const rejectScholarship = (id: string, uid: string, role: string, notes: string, now: Date = new Date()) =>
  closeAward(id, uid, role, 'REJECT', notes, now)
export const withdrawScholarship = (id: string, uid: string, role: string, now: Date = new Date()) =>
  closeAward(id, uid, role, 'WITHDRAW', undefined, now)

/** Stop an approved award reaching later invoices. Invoices already raised keep what they were raised with. */
export async function endScholarship(id: string, actorUid: string, actorRole: string, reason: string, now: Date = new Date()) {
  const why = reason.trim()
  if (why.length < 5) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 5 characters.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const claim = await tx.scholarship.updateMany({
      where: { id, approvalStatus: 'APPROVED', isActive: true }, data: { isActive: false, endsAt: now, decisionNotes: why, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'Only an approved award that is still active can be ended.')
    await auditService.recordFinancial(tx, {
      action: 'finance.scholarship_ended', entityType: 'Scholarship', entityId: id, actorUid, actorRole, reason: why,
    })
    return tx.scholarship.findUniqueOrThrow({ where: { id } })
  })
}

// ─── READ ────────────────────────────────────────────────────────────────────

export async function listScholarships() {
  const rows = await prisma.scholarship.findMany({
    orderBy: { createdAt: 'desc' },
    include: { student: { select: { id: true, firstName: true, lastName: true } }, sponsor: { select: { id: true, name: true } } },
  })
  const agreements = await prisma.financialEvidence.findMany({
    where: { ownerType: EVIDENCE_OWNER, kind: AGREEMENT_KIND as never, supersededById: null, ownerId: { in: rows.map((r) => r.id) } },
    select: { ownerId: true, fileName: true },
  })
  const byAward = new Map(agreements.map((a) => [a.ownerId, a.fileName]))
  return rows.map((r) => ({ ...r, agreementFileName: byAward.get(r.id) ?? null }))
}
