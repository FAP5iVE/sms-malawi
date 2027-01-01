/**
 * apps/web/src/server/services/payrollSupport.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5 (shared by P5-03 to P5-07).
 * [PURPOSE]: Small helpers the payroll, remittance and loan services share:
 *   - the flag checks (payroll v2 and loans v2 need the accounts registry too);
 *   - choosing the paying account from the registry and refusing one that is not open for the use or the method;
 *   - saving an evidence file before the transaction and attaching it inside it (the same pattern as opening balances).
 * It owns no money rule of its own.
 */
import 'server-only'
import crypto from 'node:crypto'
import type { FinancialAccountUse, PaymentMethod } from '@prisma/client'
import { FILE_PREFIX, assertUploadAllowed, uploadFile } from '@/lib/storage'
import { prisma } from '@/lib/prisma'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { isFinanceV2 } from '@/server/services/settingsService'
import type { EvidenceUpload } from '@/server/services/openingBalanceService'

export type { EvidenceUpload }

/** Source of the register rows of a payroll run's later events (disbursement, remittance). */
export const EVIDENCE_OWNER = {
  PAYROLL_DISBURSEMENT: 'PayrollDisbursement',
  STATUTORY_REMITTANCE_PAYMENT: 'StatutoryRemittancePayment',
  STAFF_LOAN_DISBURSEMENT: 'StaffLoanDisbursement',
  STAFF_LOAN_REPAYMENT: 'StaffLoanRepayment',
} as const
export type EvidenceOwner = (typeof EVIDENCE_OWNER)[keyof typeof EVIDENCE_OWNER]

/** Counter keys for `nextNumber` (decision I-300): PD = salary disbursement, REM = statutory remittance. */
export const COUNTER_KEY = { PAYROLL_DISBURSEMENT: 'PD', STATUTORY_REMITTANCE: 'REM' } as const

export async function assertPayrollV2(): Promise<void> {
  const [payroll, registry] = await Promise.all([isFinanceV2('payroll'), isFinanceV2('accountsRegistry')])
  if (!payroll || !registry) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Payroll payments are not switched on yet. Ask the owner to turn on "Payroll" and "Accounts registry" under Settings → Finance → Rollout.',
    )
  }
}

export async function assertLoansV2(): Promise<void> {
  const [loans, payroll, registry] = await Promise.all([isFinanceV2('loans'), isFinanceV2('payroll'), isFinanceV2('accountsRegistry')])
  if (!loans || !payroll || !registry) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Staff loan payments are not switched on yet. Ask the owner to turn on "Loans", "Payroll" and "Accounts registry" under Settings → Finance → Rollout.',
    )
  }
}

export interface PayingAccount {
  id: string
  accountCode: string
  displayName: string
  /** The ledger account code the posting uses. */
  ledgerCode: string
  category: string
}

/**
 * The registry account a payment goes through. It must be ACTIVE, open for this use, take this method and hold MWK.
 * A draft, inactive or archived account, or one set up for another purpose, is refused, never guessed around.
 */
export async function resolvePayingAccount(
  db: Pick<FinancialTx, 'financialAccount'>,
  financialAccountId: string,
  use: FinancialAccountUse | readonly FinancialAccountUse[],
  method: PaymentMethod,
): Promise<PayingAccount> {
  const uses: readonly FinancialAccountUse[] = typeof use === 'string' ? [use] : use
  const row = await db.financialAccount.findUnique({
    where: { id: financialAccountId },
    select: {
      id: true, accountCode: true, displayName: true, status: true, currency: true, category: true, allowedUses: true, supportedMethods: true,
      ledgerAccount: { select: { code: true, isActive: true, isPostable: true } },
    },
  })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
  if (row.status !== 'ACTIVE') {
    throw new FinancialError('VALIDATION_ERROR', 400, `Payment account ${row.accountCode} is not active, so it cannot be used.`)
  }
  if (row.currency !== 'MWK') {
    throw new FinancialError('VALIDATION_ERROR', 400, `Payment account ${row.accountCode} does not hold Malawi kwacha.`)
  }
  if (!uses.some((u) => row.allowedUses.includes(u))) {
    throw new FinancialError('VALIDATION_ERROR', 400, `Payment account ${row.accountCode} is not open for this kind of payment (${uses.join(', ')}).`)
  }
  if (!row.supportedMethods.includes(method)) {
    throw new FinancialError('VALIDATION_ERROR', 400, `Payment account ${row.accountCode} does not take the method ${method}.`)
  }
  if (!row.ledgerAccount.isActive || !row.ledgerAccount.isPostable) {
    throw new FinancialError('VALIDATION_ERROR', 400, `The ledger account behind ${row.accountCode} cannot take postings.`)
  }
  return { id: row.id, accountCode: row.accountCode, displayName: row.displayName, ledgerCode: row.ledgerAccount.code, category: row.category }
}

export interface StoredEvidence {
  fileId: string
  sha256: string
  file: EvidenceUpload
}

/**
 * Check and save an evidence file BEFORE the transaction starts (no database transaction is held open over the
 * network). If the transaction then fails, the file is left unreferenced in the private bucket.
 */
export async function storeEvidence(file: EvidenceUpload): Promise<StoredEvidence> {
  assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
  const stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  return { fileId: stored.fileId, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'), file }
}

/** Attach a saved evidence file to its owner, inside the transaction. */
export async function attachEvidence(
  tx: Pick<FinancialTx, 'financialEvidence'>,
  owner: { type: EvidenceOwner; id: string },
  kind: 'BANK_SLIP' | 'MOBILE_MONEY_SMS' | 'RECEIPT' | 'OTHER' | 'STATEMENT' | 'APPROVAL_DOC',
  evidence: StoredEvidence,
  uploadedByUid: string,
): Promise<void> {
  await tx.financialEvidence.create({
    data: {
      ownerType: owner.type,
      ownerId: owner.id,
      kind,
      fileKey: evidence.fileId,
      fileName: evidence.file.originalname,
      mimeType: evidence.file.mimetype,
      sizeBytes: evidence.file.buffer.length,
      sha256: evidence.sha256,
      uploadedByUid,
    },
  })
}

/** The evidence kind that fits how the money moved. */
export function evidenceKindFor(method: PaymentMethod): 'BANK_SLIP' | 'MOBILE_MONEY_SMS' | 'RECEIPT' | 'OTHER' {
  if (method === 'BANK_TRANSFER' || method === 'CHEQUE') return 'BANK_SLIP'
  if (method === 'AIRTEL_MONEY' || method === 'TNM_MPAMBA' || method === 'MOBILE_MONEY') return 'MOBILE_MONEY_SMS'
  if (method === 'CASH') return 'RECEIPT'
  return 'OTHER'
}

/** Did a repeated request already complete? Then it is answered from the stored result and nothing is uploaded again. */
export async function isRepeat(idempotency: { scope: string; key: string } | undefined): Promise<boolean> {
  if (!idempotency) return false
  const row = await prisma.idempotencyRecord.findUnique({
    where: { scope_key: { scope: idempotency.scope, key: idempotency.key } }, select: { key: true },
  })
  return !!row
}
