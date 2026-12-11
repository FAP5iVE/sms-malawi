// @vitest-environment node
/**
 * assetAdvanceService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-08 (A1-EV-B, OP-16/17; X-43; PR-14, PR-15; INV-18; SM-14; SoD-08).
 *
 * Prisma, storage and the register are mocked. These prove that an advance needs proof and a payment account, is capped against its
 * order, is booked Dr Advances / Cr the payment account, and that itemised closing steps (spent, returned, written off) book PR-15,
 * keep amount = spent + returned + written off + outstanding, move the status, and are never done by the person who paid it out.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), aggregate: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    assetRequest: model(), assetAdvance: model(), assetAdvanceReconciliation: model(), supplier: model(), purchaseOrder: model(),
    financialAccount: model(), financialEvidence: model(), expense: model(), staffProfile: model(), supplierInvoice: model(),
  }
  prisma.$transaction = vi.fn()
  return {
    prisma, v2: { expenses: true, registry: true }, cap: 100, audit: vi.fn(),
    uploadFile: vi.fn(), assertUploadAllowed: vi.fn(), recordAndPost: vi.fn(),
  }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' }, assertUploadAllowed: h.assertUploadAllowed, uploadFile: h.uploadFile,
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit, log: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn() }))
vi.mock('@/server/services/accountMappingService', () => ({
  assertRegistryOn: vi.fn(async () => {
    if (!h.v2.registry) throw Object.assign(new Error('registry off'), { code: 'NOT_CONFIGURED', status: 409 })
  }),
  createMappingResolver: () => ({
    code: async (key: string) => ({ 'ASSET.ADVANCES': '1160', 'LIAB.AP': '2000', 'EXPENSE.ADVANCE_WRITEOFF': '5920', 'EXPENSE.CATEGORY.PROCUREMENT': '5300' }[key] ?? '9999'),
  }),
}))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (module: string) => module === 'expenses' && h.v2.expenses),
  get: vi.fn(async () => h.cap),
}))

import { advanceBalance, reconcileAdvanceItems, recordAdvanceV2 } from '../assetAdvanceService'

const dec = (v: string | number) => new Decimal(v)
const file = { buffer: Buffer.from('slip'), originalname: 'slip.pdf', mimetype: 'application/pdf' }
const input = (over: Record<string, unknown> = {}) => ({
  supplierId: 's1', amount: 1000, financialAccountId: 'fa1', method: 'BANK_TRANSFER', paymentReference: 'TT 77', evidenceKind: 'BANK_SLIP', ...over,
}) as never

beforeEach(() => {
  vi.resetAllMocks()
  h.v2.expenses = true
  h.v2.registry = true
  h.cap = 100
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.staffProfile.findUnique.mockResolvedValue(null)
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('paying an advance (PR-14)', () => {
  beforeEach(() => {
    h.prisma.assetRequest.findUnique.mockResolvedValue({ id: 'r1', status: 'APPROVED' })
    h.prisma.supplier.findUnique.mockResolvedValue({ id: 's1', name: 'Zomba Builders', isActive: true })
    h.prisma.financialAccount.findUnique.mockResolvedValue({
      status: 'ACTIVE', currency: 'MWK', allowedUses: ['PAY_SUPPLIERS'], supportedMethods: ['BANK_TRANSFER'],
      displayName: 'Main bank', ledgerAccount: { code: '1010' },
    })
    h.prisma.assetAdvance.findFirst.mockResolvedValue(null)
    h.prisma.financialEvidence.create.mockResolvedValue({ id: 'ev1' })
    h.prisma.assetAdvance.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }))
    h.prisma.assetAdvance.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'x', ...data }))
    h.uploadFile.mockResolvedValue({ fileId: 'finance/evidence/slip.pdf' })
  })

  it('books Dr Advances / Cr the payment account, keeps the proof, and names the supplier and account', async () => {
    const saved = await recordAdvanceV2('r1', input(), file, 'clerk', 'finance')
    const data = h.prisma.assetAdvance.create.mock.calls[0]![0].data
    expect(data).toMatchObject({
      assetRequestId: 'r1', supplier: 'Zomba Builders', supplierId: 's1', advancedByUid: 'clerk', financialAccountId: 'fa1',
      method: 'BANK_TRANSFER', paymentReference: 'TT 77', referenceNormalized: 'TT77', evidenceId: 'ev1', purchaseOrderId: null,
    })
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ type: 'ADVANCE_PAYMENT', sourceType: 'ASSET_ADVANCE', eventKey: 'PAID', direction: 'OUT', financialAccountId: 'fa1' })
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['1160', 1000, 0], ['1010', 0, 1000]])
    expect(saved).toMatchObject({ financialTransactionId: 'ft1' })
    expect(h.prisma.financialEvidence.create.mock.calls[0]![0].data).toMatchObject({ ownerType: 'ASSET_ADVANCE', kind: 'BANK_SLIP', uploadedByUid: 'clerk' })
  })

  it('needs both flags, an approved request, proof, and a reference unless the payment is cash', async () => {
    h.v2.expenses = false
    await expect(recordAdvanceV2('r1', input(), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    h.v2.expenses = true
    await expect(recordAdvanceV2('r1', input(), undefined, 'clerk', 'finance')).rejects.toMatchObject({ code: 'EVIDENCE_MISSING' })
    await expect(recordAdvanceV2('r1', input({ paymentReference: undefined }), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.prisma.assetRequest.findUnique.mockResolvedValue({ id: 'r1', status: 'PENDING' })
    await expect(recordAdvanceV2('r1', input(), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.uploadFile).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses an account that is not active, in kwacha, or allowed to pay suppliers, and a reference already used', async () => {
    h.prisma.financialAccount.findUnique.mockResolvedValue({ status: 'ARCHIVED', currency: 'MWK', allowedUses: ['PAY_SUPPLIERS'], supportedMethods: ['BANK_TRANSFER'], ledgerAccount: { code: '1010' } })
    await expect(recordAdvanceV2('r1', input(), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.prisma.financialAccount.findUnique.mockResolvedValue({ status: 'ACTIVE', currency: 'MWK', allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], supportedMethods: ['BANK_TRANSFER'], ledgerAccount: { code: '1010' } })
    await expect(recordAdvanceV2('r1', input(), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.prisma.financialAccount.findUnique.mockResolvedValue({ status: 'ACTIVE', currency: 'USD', allowedUses: ['PAY_SUPPLIERS'], supportedMethods: ['BANK_TRANSFER'], ledgerAccount: { code: '1010' } })
    await expect(recordAdvanceV2('r1', input(), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.prisma.financialAccount.findUnique.mockResolvedValue({
      status: 'ACTIVE', currency: 'MWK', allowedUses: ['PAY_SUPPLIERS'], supportedMethods: ['BANK_TRANSFER'], displayName: 'Main bank', ledgerAccount: { code: '1010' },
    })
    h.prisma.assetAdvance.findFirst.mockResolvedValue({ id: 'other' })
    await expect(recordAdvanceV2('r1', input(), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'DUPLICATE' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  describe('the cap against the order', () => {
    beforeEach(() => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ supplierId: 's1', total: dec('10000'), status: 'SENT' })
    })

    it('advances on one order add up to at most the configured percent of its value', async () => {
      h.cap = 50
      h.prisma.assetAdvance.aggregate.mockResolvedValue({ _sum: { amount: dec('4000') } })
      // cap 5000, already 4000, room 1000
      await expect(recordAdvanceV2('r1', input({ purchaseOrderId: 'po1', amount: 1000.01 }), file, 'clerk', 'finance'))
        .rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { cap: 5000, alreadyAdvanced: 4000 } })
      await expect(recordAdvanceV2('r1', input({ purchaseOrderId: 'po1', amount: 1000 }), file, 'clerk', 'finance')).resolves.toBeDefined()
      expect(h.prisma.assetAdvance.create.mock.calls[0]![0].data.purchaseOrderId).toBe('po1')
    })

    it('the order must belong to the supplier and be approved', async () => {
      h.prisma.assetAdvance.aggregate.mockResolvedValue({ _sum: { amount: null } })
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ supplierId: 'other', total: dec('10000'), status: 'SENT' })
      await expect(recordAdvanceV2('r1', input({ purchaseOrderId: 'po1' }), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ supplierId: 's1', total: dec('10000'), status: 'DRAFT' })
      await expect(recordAdvanceV2('r1', input({ purchaseOrderId: 'po1' }), file, 'clerk', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('accounting for an advance (PR-15, INV-18, SoD-08)', () => {
  const advance = (over: Record<string, unknown> = {}) => ({
    id: 'a1234567890', amount: dec('1000'), expendedTotal: dec('0'), returnedTotal: dec('0'), writtenOffTotal: dec('0'),
    status: 'PENDING', version: 0, advancedByUid: 'clerk', financialAccountId: 'fa1', supplier: 'Zomba Builders', supplierId: 's1', ...over,
  })
  beforeEach(() => {
    h.prisma.assetAdvance.findUnique.mockResolvedValue(advance())
    h.prisma.assetAdvance.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.assetAdvance.findUniqueOrThrow.mockResolvedValue(advance({ status: 'PARTIALLY_RECONCILED' }))
    h.prisma.assetAdvanceReconciliation.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }))
    h.prisma.financialAccount.findUnique.mockResolvedValue({ status: 'ACTIVE', currency: 'MWK', displayName: 'Cash box', ledgerAccount: { code: '1000' } })
  })
  const lines = (call = 0) => (h.recordAndPost.mock.calls[call]![2].lines as Array<{ accountCode: string; debit?: number; credit?: number }>)
    .map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])

  it('spent with no expense: Dr procurement expense / Cr Advances; the advance is only part accounted for', async () => {
    await reconcileAdvanceItems('a1234567890', { actualExpenditure: 600 } as never, 'accountant', 'finance')
    expect(lines()).toEqual([['5300', 600, 0], ['1160', 0, 600]])
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ type: 'ADVANCE_RECONCILIATION', sourceType: 'ASSET_ADVANCE', direction: 'INTERNAL' })
    const claim = h.prisma.assetAdvance.updateMany.mock.calls[0]![0]
    expect(claim.where).toEqual({ id: 'a1234567890', status: 'PENDING', version: 0 })
    expect(claim.data).toMatchObject({ expendedTotal: dec('600'), returnedTotal: dec('0'), writtenOffTotal: dec('0'), status: 'PARTIALLY_RECONCILED' })
  })

  it('spent against an approved expense: Dr Accounts Payable / Cr Advances, and the expense is paid by that much', async () => {
    h.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'APPROVED', amount: dec('600'), paidTotal: dec('0'), heldTotal: dec('0'), supplierId: 's1' })
    h.prisma.expense.updateMany.mockResolvedValue({ count: 1 })
    await reconcileAdvanceItems('a1234567890', { actualExpenditure: 600, expenseId: 'e1' } as never, 'accountant', 'finance')
    expect(lines()).toEqual([['2000', 600, 0], ['1160', 0, 600]])
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({ paidTotal: dec('600'), paymentStatus: 'PAID' })
  })

  it('an expense of another supplier, or one that owes less than was spent, is refused', async () => {
    h.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'APPROVED', amount: dec('600'), paidTotal: dec('0'), heldTotal: dec('0'), supplierId: 'other' })
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 600, expenseId: 'e1' } as never, 'accountant', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'APPROVED', amount: dec('600'), paidTotal: dec('500'), heldTotal: dec('0'), supplierId: 's1' })
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 600, expenseId: 'e1' } as never, 'accountant', 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('returned money: Dr the payment account it went into / Cr Advances; it needs that account', async () => {
    await reconcileAdvanceItems('a1234567890', { returnedAmount: 400, returnAccountId: 'fa-box', returnReference: 'RCPT 5' } as never, 'accountant', 'finance')
    expect(lines()).toEqual([['1000', 400, 0], ['1160', 0, 400]])
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ type: 'ADVANCE_RETURN' })
    await expect(reconcileAdvanceItems('a1234567890', { returnedAmount: 400 } as never, 'accountant', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('the last of it makes the advance RECONCILED (amount = spent + returned + written off, nothing outstanding)', async () => {
    h.prisma.assetAdvance.findUnique.mockResolvedValue(advance({ status: 'PARTIALLY_RECONCILED', expendedTotal: dec('600'), version: 1 }))
    await reconcileAdvanceItems('a1234567890', { returnedAmount: 400, returnAccountId: 'fa-box' } as never, 'accountant', 'finance')
    expect(h.prisma.assetAdvance.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { status: 'PARTIALLY_RECONCILED', version: 1 },
      data: { expendedTotal: dec('600'), returnedTotal: dec('400'), status: 'RECONCILED', reconciledByUid: 'accountant' },
    })
  })

  it('a write-off is High Rank only, needs a reason, stands alone, and books Dr write-off expense / Cr Advances (PR-15)', async () => {
    await expect(reconcileAdvanceItems('a1234567890', { writtenOffAmount: 1000, writeOffReason: 'Supplier closed' } as never, 'accountant', 'finance'))
      .rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    await expect(reconcileAdvanceItems('a1234567890', { writtenOffAmount: 1000 } as never, 'boss', 'high_rank'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(reconcileAdvanceItems('a1234567890', { writtenOffAmount: 500, actualExpenditure: 100, writeOffReason: 'x' } as never, 'boss', 'high_rank'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
    await reconcileAdvanceItems('a1234567890', { writtenOffAmount: 1000, writeOffReason: ' Supplier closed ' } as never, 'boss', 'high_rank')
    expect(lines()).toEqual([['5920', 1000, 0], ['1160', 0, 1000]])
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ type: 'ADVANCE_WRITE_OFF', approvedByUid: 'boss' })
    expect(h.prisma.assetAdvanceReconciliation.create.mock.calls[0]![0].data).toMatchObject({ writtenOffAmount: dec('1000'), writeOffReason: 'Supplier closed', approvedByUid: 'boss' })
    expect(h.prisma.assetAdvance.updateMany.mock.calls[0]![0].data).toMatchObject({ status: 'WRITTEN_OFF', writtenOffTotal: dec('1000') })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'assetAdvance.writeOff', reason: 'Supplier closed' })
  })

  it('Finance cannot record spending without the advances permission', async () => {
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 10 } as never, 'u', 'library')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('SoD-08: whoever paid the advance out cannot account for it or write it off, also under another login', async () => {
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 10 } as never, 'clerk', 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    h.prisma.staffProfile.findUnique.mockImplementation(async ({ where }: { where: { uid: string } }) => ({ id: where.uid === 'boss' || where.uid === 'clerk' ? 's1' : 's2' }))
    await expect(reconcileAdvanceItems('a1234567890', { writtenOffAmount: 10, writeOffReason: 'x' } as never, 'boss', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('cannot account for more than is outstanding, nor for a closed advance, nor for one with no ledger entry', async () => {
    h.prisma.assetAdvance.findUnique.mockResolvedValue(advance({ expendedTotal: dec('900') }))
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 200 } as never, 'accountant', 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { outstanding: 100, entered: 200 } })
    h.prisma.assetAdvance.findUnique.mockResolvedValue(advance({ status: 'RECONCILED' }))
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 1 } as never, 'accountant', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    h.prisma.assetAdvance.findUnique.mockResolvedValue(advance({ financialAccountId: null }))
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 1 } as never, 'accountant', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('a lost claim is a conflict', async () => {
    h.prisma.assetAdvance.updateMany.mockResolvedValue({ count: 0 })
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 10 } as never, 'accountant', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('needs both flags and an amount', async () => {
    h.v2.expenses = false
    await expect(reconcileAdvanceItems('a1234567890', { actualExpenditure: 10 } as never, 'accountant', 'finance')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    h.v2.expenses = true
    await expect(reconcileAdvanceItems('a1234567890', {} as never, 'accountant', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})

describe('the balance identity (INV-18)', () => {
  it('amount = spent + returned + written off + outstanding', () => {
    const b = advanceBalance({ amount: dec('1000'), expendedTotal: dec('600'), returnedTotal: dec('150'), writtenOffTotal: dec('50') })
    expect(b).toEqual({ amount: 1000, spent: 600, returned: 150, writtenOff: 50, outstanding: 200 })
    expect(b.spent + b.returned + b.writtenOff + b.outstanding).toBe(b.amount)
  })
})
