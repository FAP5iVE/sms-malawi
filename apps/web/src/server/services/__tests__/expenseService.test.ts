// @vitest-environment node
/**
 * expenseService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-02 (A1-F8, EV-A; X-08, X-32).
 *
 * Prisma and storage are mocked. These prove what an expense is built from, which rules apply while finance.v2.expenses is on
 * (and that they do not apply while it is off), and that a replacement file is a NEW evidence row that supersedes the old one.
 * That the database refuses to change or delete evidence (TRG-06) is tested on real Postgres in financialRegister.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    expense: model(), budget: model(), supplier: model(), goodsReceipt: model(), purchaseOrder: model(), financialEvidence: model(),
  }
  prisma.$transaction = vi.fn()
  return { prisma, v2: { expenses: true }, audit: vi.fn(), uploadFile: vi.fn(), assertUploadAllowed: vi.fn(), getSignedViewUrl: vi.fn() }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' },
  assertUploadAllowed: h.assertUploadAllowed, uploadFile: h.uploadFile, getSignedViewUrl: h.getSignedViewUrl,
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit, log: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (module: string) => module === 'expenses' && h.v2.expenses),
}))

import { attachExpenseEvidence, createExpense, getExpenseEvidenceUrl, listExpenseEvidence } from '../expenseService'

const input = {
  category: 'PROCUREMENT', description: 'Chalk', amount: 1000, academicYear: '2026/2027', term: 1, incurredAt: '2026-11-20',
} as const

const line = (over: Record<string, unknown> = {}) => ({
  id: 'b1', academicYear: '2026/2027', term: null, category: 'PROCUREMENT', approvalStatus: 'APPROVED', ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
  h.v2.expenses = true
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.expense.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'e1', ...data }))
})

describe('recording an expense', () => {
  it('builds the row from named fields only and records who recorded it', async () => {
    const created = await createExpense({ ...input, payeeName: 'Mr Banda' }, 'maker', 'finance')
    expect(h.prisma.expense.create.mock.calls[0]![0].data).toEqual({
      category: 'PROCUREMENT', description: 'Chalk', amount: 1000, academicYear: '2026/2027', term: 1,
      incurredAt: new Date('2026-11-20'), recordedByUid: 'maker', budgetId: null, supplierId: null, payeeName: 'Mr Banda',
      purchaseOrderId: null, goodsReceiptId: null, supplierInvoiceNumber: null, emergency: false, emergencyReason: null,
    })
    expect(created).toMatchObject({ id: 'e1', recordedByUid: 'maker' })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.expense_created', entityId: 'e1' })
  })

  it('refuses the category SALARIES while finance.v2.expenses is on, and allows it while off (version 1)', async () => {
    await expect(createExpense({ ...input, category: 'SALARIES' }, 'maker', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 })
    expect(h.prisma.expense.create).not.toHaveBeenCalled()
    h.v2.expenses = false
    await expect(createExpense({ ...input, category: 'SALARIES' }, 'maker', 'finance')).resolves.toBeDefined()
  })

  describe('the budget line', () => {
    it('must exist and cover the expense\'s year, category and term', async () => {
      h.prisma.budget.findUnique.mockResolvedValue(null)
      await expect(createExpense({ ...input, budgetId: 'b1' }, 'maker', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      h.prisma.budget.findUnique.mockResolvedValue(line({ category: 'UTILITIES' }))
      await expect(createExpense({ ...input, budgetId: 'b1' }, 'maker', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      h.prisma.budget.findUnique.mockResolvedValue(line({ term: 2 }))
      await expect(createExpense({ ...input, budgetId: 'b1' }, 'maker', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(h.prisma.expense.create).not.toHaveBeenCalled()
    })

    it('must be approved while the flag is on; any line is accepted while it is off', async () => {
      h.prisma.budget.findUnique.mockResolvedValue(line({ approvalStatus: 'DRAFT' }))
      await expect(createExpense({ ...input, budgetId: 'b1' }, 'maker', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
      h.v2.expenses = false
      await expect(createExpense({ ...input, budgetId: 'b1' }, 'maker', 'finance')).resolves.toMatchObject({ budgetId: 'b1' })
    })

    it('a full-year line covers any term', async () => {
      h.prisma.budget.findUnique.mockResolvedValue(line({ term: null }))
      await expect(createExpense({ ...input, term: 3, budgetId: 'b1' }, 'maker', 'finance')).resolves.toMatchObject({ budgetId: 'b1' })
    })
  })

  describe('suppliers, purchase orders and goods receipts', () => {
    it('an unknown or inactive supplier is refused', async () => {
      h.prisma.supplier.findUnique.mockResolvedValue(null)
      await expect(createExpense({ ...input, supplierId: 's1' }, 'maker', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      h.prisma.supplier.findUnique.mockResolvedValue({ id: 's1', isActive: false })
      await expect(createExpense({ ...input, supplierId: 's1' }, 'maker', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    })

    it('a purchase order needs its goods receipt, or an emergency flag with a reason', async () => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1' })
      await expect(createExpense({ ...input, purchaseOrderId: 'po1' }, 'maker', 'finance'))
        .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(createExpense({ ...input, purchaseOrderId: 'po1', emergency: true, emergencyReason: 'Burst pipe' }, 'maker', 'finance'))
        .resolves.toMatchObject({ emergency: true, emergencyReason: 'Burst pipe' })
      // Version 1 did not ask for it.
      h.v2.expenses = false
      await expect(createExpense({ ...input, purchaseOrderId: 'po1' }, 'maker', 'finance')).resolves.toBeDefined()
    })

    it('the goods receipt must belong to that purchase order and be complete', async () => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1' })
      h.prisma.goodsReceipt.findUnique.mockResolvedValue({ id: 'g1', purchaseOrderId: 'other', status: 'COMPLETED' })
      await expect(createExpense({ ...input, purchaseOrderId: 'po1', goodsReceiptId: 'g1' }, 'maker', 'finance'))
        .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      h.prisma.goodsReceipt.findUnique.mockResolvedValue({ id: 'g1', purchaseOrderId: 'po1', status: 'DRAFT' })
      await expect(createExpense({ ...input, purchaseOrderId: 'po1', goodsReceiptId: 'g1' }, 'maker', 'finance'))
        .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
      h.prisma.goodsReceipt.findUnique.mockResolvedValue({ id: 'g1', purchaseOrderId: 'po1', status: 'COMPLETED' })
      await expect(createExpense({ ...input, purchaseOrderId: 'po1', goodsReceiptId: 'g1' }, 'maker', 'finance'))
        .resolves.toMatchObject({ purchaseOrderId: 'po1', goodsReceiptId: 'g1' })
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('attaching evidence (X-08)', () => {
  const file = { buffer: Buffer.from('receipt'), originalname: 'receipt.pdf', mimetype: 'application/pdf' }
  beforeEach(() => {
    h.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'APPROVED' })
    h.uploadFile.mockResolvedValue({ fileId: 'finance/evidence/new.pdf' })
    h.prisma.financialEvidence.create.mockResolvedValue({ id: 'ev-new' })
    h.prisma.financialEvidence.findMany.mockResolvedValue([])
  })

  it('the first file becomes a current evidence row and the pointer the older receipt screen reads', async () => {
    const saved = await attachExpenseEvidence('e1', file, 'RECEIPT', 'maker', 'finance')
    expect(saved).toEqual({ id: 'ev-new', receiptKey: 'finance/evidence/new.pdf', supersededCount: 0 })
    const data = h.prisma.financialEvidence.create.mock.calls[0]![0].data
    expect(data).toMatchObject({
      ownerType: 'EXPENSE', ownerId: 'e1', kind: 'RECEIPT', fileKey: 'finance/evidence/new.pdf', fileName: 'receipt.pdf',
      mimeType: 'application/pdf', sizeBytes: 7, uploadedByUid: 'maker',
    })
    expect(data.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(h.prisma.financialEvidence.update).not.toHaveBeenCalled()
    expect(h.prisma.expense.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { receiptKey: 'finance/evidence/new.pdf' } })
  })

  it('a replacement is a new row; the old one is marked superseded, never overwritten or deleted, also after approval', async () => {
    h.prisma.financialEvidence.findMany.mockResolvedValue([{ id: 'ev-old' }])
    const saved = await attachExpenseEvidence('e1', file, 'SUPPLIER_INVOICE', 'maker', 'finance')
    expect(saved.supersededCount).toBe(1)
    expect(h.prisma.financialEvidence.findMany.mock.calls[0]![0].where).toEqual({ ownerType: 'EXPENSE', ownerId: 'e1', supersededById: null })
    expect(h.prisma.financialEvidence.update).toHaveBeenCalledTimes(1)
    expect(h.prisma.financialEvidence.update).toHaveBeenCalledWith({ where: { id: 'ev-old' }, data: { supersededById: 'ev-new' } })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({
      action: 'finance.expense_evidence_added', before: { supersedes: ['ev-old'] }, after: { evidenceId: 'ev-new', expenseStatus: 'APPROVED' },
    })
  })

  it('the expense row is locked first, so two uploads at once supersede each other in order', async () => {
    await attachExpenseEvidence('e1', file, 'RECEIPT', 'maker', 'finance')
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(1)
    expect(h.prisma.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(h.prisma.financialEvidence.create.mock.invocationCallOrder[0]!)
  })

  it('an unknown or rejected expense takes no file, and nothing is uploaded for it', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(null)
    await expect(attachExpenseEvidence('e1', file, 'RECEIPT', 'maker', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    h.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'REJECTED' })
    await expect(attachExpenseEvidence('e1', file, 'RECEIPT', 'maker', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.uploadFile).not.toHaveBeenCalled()
  })

  it('a file the storage policy refuses is not uploaded', async () => {
    h.assertUploadAllowed.mockImplementation(() => { throw new Error('File type not allowed') })
    await expect(attachExpenseEvidence('e1', file, 'RECEIPT', 'maker', 'finance')).rejects.toThrow('File type not allowed')
    expect(h.uploadFile).not.toHaveBeenCalled()
    expect(h.prisma.financialEvidence.create).not.toHaveBeenCalled()
  })
})

describe('reading evidence', () => {
  it('lists every file, current and superseded', async () => {
    h.prisma.financialEvidence.findMany.mockResolvedValue([
      { id: 'ev2', supersededById: null }, { id: 'ev1', supersededById: 'ev2' },
    ])
    const rows = await listExpenseEvidence('e1')
    expect(rows.map((r) => [r.id, r.current])).toEqual([['ev2', true], ['ev1', false]])
  })

  it('gives the current file, a named file, or an older receipt that has no evidence row', async () => {
    h.getSignedViewUrl.mockImplementation(async (key: string) => `https://files/${key}`)
    h.prisma.financialEvidence.findFirst.mockResolvedValue({ fileKey: 'k-current' })
    await expect(getExpenseEvidenceUrl('e1')).resolves.toBe('https://files/k-current')
    expect(h.prisma.financialEvidence.findFirst.mock.calls[0]![0].where).toEqual({ ownerType: 'EXPENSE', ownerId: 'e1', supersededById: null })

    await getExpenseEvidenceUrl('e1', 'ev1')
    expect(h.prisma.financialEvidence.findFirst.mock.calls[1]![0].where).toEqual({ id: 'ev1', ownerType: 'EXPENSE', ownerId: 'e1' })

    h.prisma.financialEvidence.findFirst.mockResolvedValue(null)
    h.prisma.expense.findUnique.mockResolvedValue({ receiptKey: 'old/receipt.pdf' })
    await expect(getExpenseEvidenceUrl('e1')).resolves.toBe('https://files/old/receipt.pdf')
    await expect(getExpenseEvidenceUrl('e1', 'ev-missing')).resolves.toBeNull()
  })
})
