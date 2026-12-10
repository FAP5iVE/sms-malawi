// @vitest-environment node
/**
 * scholarshipService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-08 (SM-21, D-16, X-24, SoD-01; Part 4 §4.3).
 * In-memory rows. UQ-15, CHK-13 and the SoD CHECKs are proven by the migration run; here the service's own rules are.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ audit: vi.fn(), runTx: vi.fn(), upload: vi.fn(), prisma: {} as Record<string, unknown> }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' }, assertUploadAllowed: vi.fn(), uploadFile: h.upload, getSignedViewUrl: vi.fn(async (id: string) => `/api/files/${id}`),
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => h.runTx(fn) }
})

import {
  approveScholarship, attachAgreement, createScholarship, endScholarship, rejectScholarship, submitScholarship, withdrawScholarship,
} from '../scholarshipService'

interface Award {
  id: string; name: string; studentId: string; academicYear: string; fundingType: string; sponsorId: string | null; approvalStatus: string
  isActive: boolean; createdByUid: string | null; decisionNotes?: string | null
}
interface World { awards: Award[]; evidence: Array<{ id: string; ownerId: string; supersededById: string | null }>; sponsorActive: boolean; sponsorMissing?: boolean; uniqueHit?: boolean }

const award = (over: Partial<Award> = {}): Award => ({
  id: 'sch-1', name: 'Bursary', studentId: 'stu-1', academicYear: '2026/2027', fundingType: 'SCHOOL', sponsorId: null, approvalStatus: 'DRAFT', isActive: true, createdByUid: 'fin-1', ...over,
})

function makeTx(w: World) {
  return {
    student: { findUnique: vi.fn(async () => ({ id: 'stu-1' })) },
    sponsor: { findUnique: vi.fn(async () => (w.sponsorMissing ? null : { id: 'sp-1', name: 'CDSS', type: 'NGO', isActive: w.sponsorActive })) },
    scholarship: {
      findFirst: vi.fn(async ({ where }: { where: { studentId: string; academicYear: string; isActive: boolean } }) =>
        w.awards.find((a) => a.studentId === where.studentId && a.academicYear === where.academicYear && a.isActive === where.isActive) ?? null),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => w.awards.find((a) => a.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => w.awards.find((a) => a.id === where.id)!),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (w.uniqueHit) throw Object.assign(new Error('dup'), { code: 'P2002' })
        const a = { id: `sch-${w.awards.length + 1}`, ...data } as unknown as Award
        w.awards.push(a)
        return a
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; approvalStatus?: string | { in: string[] }; isActive?: boolean }; data: Record<string, unknown> }) => {
        const a = w.awards.find((x) => x.id === where.id)
        const ok = a && (where.approvalStatus === undefined
          || (typeof where.approvalStatus === 'string' ? a.approvalStatus === where.approvalStatus : where.approvalStatus.in.includes(a.approvalStatus)))
          && (where.isActive === undefined || a.isActive === where.isActive)
        if (!a || !ok) return { count: 0 }
        const { version: _v, ...rest } = data
        Object.assign(a, rest)
        return { count: 1 }
      }),
    },
    financialEvidence: {
      count: vi.fn(async ({ where }: { where: { ownerId: string } }) => w.evidence.filter((e) => e.ownerId === where.ownerId && !e.supersededById).length),
      findMany: vi.fn(async ({ where }: { where: { ownerId: string } }) => w.evidence.filter((e) => e.ownerId === where.ownerId && !e.supersededById)),
      create: vi.fn(async ({ data }: { data: { ownerId: string; fileName: string } }) => {
        const row = { id: `ev-${w.evidence.length + 1}`, ownerId: data.ownerId, supersededById: null, fileName: data.fileName, uploadedAt: new Date() }
        w.evidence.push(row)
        return row
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: { in: string[] } }; data: { supersededById: string } }) => {
        w.evidence.filter((e) => where.id.in.includes(e.id)).forEach((e) => { e.supersededById = data.supersededById })
        return { count: where.id.in.length }
      }),
    },
  }
}

let w: World
beforeEach(() => {
  vi.clearAllMocks()
  w = { awards: [], evidence: [], sponsorActive: true }
  const tx = makeTx(w)
  Object.assign(h.prisma, tx)
  h.runTx.mockImplementation((fn: (tx: unknown) => unknown) => fn(tx))
  h.upload.mockResolvedValue({ fileId: 'finance_evidence_1' })
})

const base = { name: 'Bursary', studentId: 'stu-1', discountType: 'PERCENTAGE', value: 50, academicYear: '2026/2027', fundingType: 'SCHOOL' } as never
const sponsored = { ...(base as object), fundingType: 'SPONSOR', sponsorId: 'sp-1' } as never

describe('createScholarship', () => {
  it('starts as an active draft prepared by the caller', async () => {
    const a = await createScholarship(base, 'fin-1', 'finance')
    expect(a).toMatchObject({ approvalStatus: 'DRAFT', isActive: true, createdByUid: 'fin-1', fundingType: 'SCHOOL' })
  })
  it('refuses a second active award in the same year, naming the first (D-16)', async () => {
    w.awards.push(award({ approvalStatus: 'APPROVED' }))
    await expect(createScholarship(base, 'fin-1', 'finance')).rejects.toThrow(/already has an active award.*"Bursary" \(approved\)/)
  })
  it('allows one after the first was rejected or ended', async () => {
    w.awards.push(award({ approvalStatus: 'REJECTED', isActive: false }))
    await expect(createScholarship(base, 'fin-1', 'finance')).resolves.toBeTruthy()
  })
  it('turns a concurrent duplicate (unique index) into the same answer', async () => {
    w.uniqueHit = true
    await expect(createScholarship(base, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'DUPLICATE' })
  })
  it('a sponsor-funded award copies the sponsor and needs it active', async () => {
    const a = await createScholarship(sponsored, 'fin-1', 'finance')
    expect(a).toMatchObject({ fundingType: 'SPONSOR', sponsorId: 'sp-1', sponsorName: 'CDSS' })
    w.awards = []
    w.sponsorActive = false
    await expect(createScholarship(sponsored, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    w.sponsorMissing = true
    await expect(createScholarship(sponsored, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('submit / approve / reject / withdraw / end', () => {
  it('a school-funded draft goes to pending, then a different person approves it', async () => {
    w.awards.push(award())
    expect((await submitScholarship('sch-1', 'fin-1', 'finance')).approvalStatus).toBe('PENDING')
    await expect(approveScholarship('sch-1', 'fin-1', 'admin')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const done = await approveScholarship('sch-1', 'hr-1', 'high_rank', 'Fine', new Date('2026-12-08T10:00:00Z'))
    expect(done).toMatchObject({ approvalStatus: 'APPROVED', approvedByUid: 'hr-1' })
  })
  it('a sponsor-funded award cannot be submitted without its agreement', async () => {
    w.awards.push(award({ fundingType: 'SPONSOR', sponsorId: 'sp-1' }))
    await expect(submitScholarship('sch-1', 'fin-1', 'finance')).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' })
    await attachAgreement('sch-1', { buffer: Buffer.from('pdf'), originalname: 'agreement.pdf', mimetype: 'application/pdf' }, 'fin-1', 'finance')
    expect((await submitScholarship('sch-1', 'fin-1', 'finance')).approvalStatus).toBe('PENDING')
  })
  it('replacing the agreement supersedes the old file and deletes nothing', async () => {
    w.awards.push(award({ fundingType: 'SPONSOR', sponsorId: 'sp-1' }))
    const file = { buffer: Buffer.from('x'), originalname: 'a.pdf', mimetype: 'application/pdf' }
    await attachAgreement('sch-1', file, 'fin-1', 'finance')
    await attachAgreement('sch-1', { ...file, originalname: 'b.pdf' }, 'fin-1', 'finance')
    expect(w.evidence).toHaveLength(2)
    expect(w.evidence.filter((e) => !e.supersededById)).toHaveLength(1)
  })
  it('the agreement is for sponsor-funded drafts only', async () => {
    w.awards.push(award())
    await expect(attachAgreement('sch-1', { buffer: Buffer.from('x'), originalname: 'a.pdf', mimetype: 'application/pdf' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    w.awards = [award({ fundingType: 'SPONSOR', sponsorId: 'sp-1', approvalStatus: 'PENDING' })]
    await expect(attachAgreement('sch-1', { buffer: Buffer.from('x'), originalname: 'a.pdf', mimetype: 'application/pdf' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('only a pending award can be approved, and only once', async () => {
    w.awards.push(award())
    await expect(approveScholarship('sch-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    w.awards[0]!.approvalStatus = 'PENDING'
    await approveScholarship('sch-1', 'hr-1', 'high_rank')
    await expect(approveScholarship('sch-1', 'hr-2', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('rejecting needs a reason and a different person, and frees the student for another award', async () => {
    w.awards.push(award({ approvalStatus: 'PENDING' }))
    await expect(rejectScholarship('sch-1', 'hr-1', 'high_rank', ' ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(rejectScholarship('sch-1', 'fin-1', 'admin', 'no')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(await rejectScholarship('sch-1', 'hr-1', 'high_rank', 'Not eligible')).toMatchObject({ approvalStatus: 'REJECTED', isActive: false })
  })
  it('the preparer can withdraw a draft or pending award, nobody else can', async () => {
    w.awards.push(award())
    await expect(withdrawScholarship('sch-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await withdrawScholarship('sch-1', 'fin-1', 'finance')).toMatchObject({ approvalStatus: 'REJECTED', isActive: false })
    w.awards = [award({ approvalStatus: 'APPROVED' })]
    await expect(withdrawScholarship('sch-1', 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('ends an approved award with a reason; nothing else can be ended', async () => {
    w.awards.push(award({ approvalStatus: 'APPROVED' }))
    await expect(endScholarship('sch-1', 'fin-1', 'finance', 'no')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await endScholarship('sch-1', 'fin-1', 'finance', 'Student left the sponsor programme')).toMatchObject({ isActive: false })
    await expect(endScholarship('sch-1', 'fin-1', 'finance', 'Student left again')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})
