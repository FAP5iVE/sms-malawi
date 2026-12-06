/**
 * apps/web/src/components/settings/finance/PaymentAccountsFormModel.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: category-adaptive add/edit form).
 * [PURPOSE]: The form's state and what it sends, with no React in it so it can be tested:
 *   which fields each kind of account shows, the create payload (only visible fields), the edit payload (only what
 *   changed), and whether an edit needs a reason (a sensitive detail of an account that is no longer a draft).
 *   The server checks everything again; nothing here is a security rule.
 */

import {
  METHODS_BY_FINANCIAL_CATEGORY,
  type CreateFinancialAccountInput,
  type FinancialAccountCategory,
  type FinancialAccountUse,
  type UpdateFinancialAccountInput,
} from '@shared/schemas/finance'
import type { FinancialAccount, FinancialProviderOption } from '@/hooks/useFinancialAccounts'

export interface AccountFormState {
  category: FinancialAccountCategory
  displayName: string
  providerName: string
  registeredName: string
  /** Only ever what was typed now: a stored number is never put back into the form. */
  accountNumber: string
  branch: string
  custodianStaffId: string
  location: string
  currency: string
  purpose: string
  description: string
  supportedMethods: string[]
  allowedUses: FinancialAccountUse[]
  ledgerMode: 'create' | 'existing'
  ledgerAccountId: string
  settlementAccountId: string
  settlementDelayDays: string
  feePercent: string
  feeFlat: string
  feeNote: string
  requiresReconciliation: boolean
  openingBalanceDate: string
  reason: string
}

export type AccountField =
  | 'provider' | 'registeredName' | 'accountNumber' | 'branch' | 'custodian' | 'location'
  | 'settlement' | 'reconciliationToggle' | 'openingBalanceDate'

const FIELDS: Record<FinancialAccountCategory, readonly AccountField[]> = {
  BANK: ['provider', 'registeredName', 'accountNumber', 'branch', 'openingBalanceDate'],
  MOBILE_MONEY: ['provider', 'registeredName', 'accountNumber', 'settlement', 'openingBalanceDate'],
  CASH: ['location', 'custodian', 'reconciliationToggle', 'openingBalanceDate'],
  CLEARING: ['provider', 'settlement'],
}

export const showsField = (category: FinancialAccountCategory, field: AccountField): boolean => FIELDS[category].includes(field)

export const hasAccountNumber = (category: FinancialAccountCategory): category is 'BANK' | 'MOBILE_MONEY' =>
  category === 'BANK' || category === 'MOBILE_MONEY'

export function blankAccountForm(category: FinancialAccountCategory = 'BANK'): AccountFormState {
  const methods = METHODS_BY_FINANCIAL_CATEGORY[category]
  return {
    category, displayName: '', providerName: '', registeredName: '', accountNumber: '', branch: '', custodianStaffId: '',
    location: '', currency: 'MWK', purpose: '', description: '',
    // A cash box takes one method only; asking would be a question with one answer.
    supportedMethods: methods.length === 1 ? [...methods] : [],
    allowedUses: [], ledgerMode: 'create', ledgerAccountId: '', settlementAccountId: '', settlementDelayDays: '',
    feePercent: '', feeFlat: '', feeNote: '', requiresReconciliation: true, openingBalanceDate: '', reason: '',
  }
}

export function formFromAccount(account: FinancialAccount): AccountFormState {
  const fee = account.expectedFeeRule
  return {
    ...blankAccountForm(account.category),
    displayName: account.displayName,
    providerName: account.providerName ?? '',
    registeredName: account.registeredName ?? '',
    branch: account.branch ?? '',
    custodianStaffId: account.custodianStaffId ?? '',
    location: account.location ?? '',
    currency: account.currency,
    purpose: account.purpose ?? '',
    description: account.description ?? '',
    supportedMethods: [...account.supportedMethods],
    allowedUses: [...account.allowedUses],
    ledgerMode: 'existing',
    ledgerAccountId: account.ledgerAccountId,
    settlementAccountId: account.settlementAccountId ?? '',
    settlementDelayDays: account.settlementDelayDays === null ? '' : String(account.settlementDelayDays),
    feePercent: fee?.percent === undefined ? '' : String(fee.percent),
    feeFlat: fee?.flatAmount === undefined ? '' : String(fee.flatAmount),
    feeNote: fee?.note ?? '',
    requiresReconciliation: account.requiresReconciliation,
    openingBalanceDate: account.openingBalanceDate ? account.openingBalanceDate.slice(0, 10) : '',
  }
}

const orNull = (value: string): string | null => value.trim() || null
const numberOrNull = (value: string): number | null => (value.trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value))

function feeRule(form: AccountFormState): { percent?: number; flatAmount?: number; note?: string } | null {
  const percent = numberOrNull(form.feePercent)
  const flatAmount = numberOrNull(form.feeFlat)
  const note = form.feeNote.trim()
  if (percent === null && flatAmount === null && !note) return null
  return { ...(percent !== null ? { percent } : {}), ...(flatAmount !== null ? { flatAmount } : {}), ...(note ? { note } : {}) }
}

/** A name that matches a suggested bank or operator is sent as that provider, so spelling stays consistent. */
export function providerChoice(name: string, category: FinancialAccountCategory, providers: readonly FinancialProviderOption[]) {
  const typed = name.trim()
  const known = providers.find((p) => p.category === category && p.name.toLowerCase() === typed.toLowerCase())
  if (known) return { providerId: known.id, providerName: known.name }
  return { providerName: typed || null }
}

export function toCreatePayload(form: AccountFormState, providers: readonly FinancialProviderOption[]): CreateFinancialAccountInput {
  const shows = (field: AccountField) => showsField(form.category, field)
  return {
    category: form.category,
    displayName: form.displayName.trim(),
    currency: form.currency.trim().toUpperCase() || 'MWK',
    purpose: orNull(form.purpose),
    description: orNull(form.description),
    supportedMethods: form.supportedMethods as CreateFinancialAccountInput['supportedMethods'],
    allowedUses: form.allowedUses,
    ...(shows('provider') ? providerChoice(form.providerName, form.category, providers) : {}),
    ...(shows('registeredName') ? { registeredName: orNull(form.registeredName) } : {}),
    ...(shows('accountNumber') && form.accountNumber.trim() ? { accountNumber: form.accountNumber.trim() } : {}),
    ...(shows('branch') ? { branch: orNull(form.branch) } : {}),
    ...(shows('custodian') ? { custodianStaffId: orNull(form.custodianStaffId) } : {}),
    ...(shows('location') ? { location: orNull(form.location) } : {}),
    ...(shows('settlement')
      ? { settlementAccountId: orNull(form.settlementAccountId), settlementDelayDays: numberOrNull(form.settlementDelayDays), expectedFeeRule: feeRule(form) }
      : {}),
    ...(shows('reconciliationToggle') ? { requiresReconciliation: form.requiresReconciliation } : {}),
    ...(shows('openingBalanceDate') && form.openingBalanceDate ? { openingBalanceDate: new Date(form.openingBalanceDate) } : {}),
    ledger: form.ledgerMode === 'existing'
      ? { mode: 'existing', ledgerAccountId: form.ledgerAccountId }
      : { mode: 'create' },
  }
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value))

/** Only the fields that differ from the account as it is. */
export function toUpdatePayload(
  form: AccountFormState, account: FinancialAccount, providers: readonly FinancialProviderOption[],
): UpdateFinancialAccountInput {
  const before = formFromAccount(account)
  const patch: Record<string, unknown> = {}
  const shows = (field: AccountField) => showsField(account.category, field)
  const changed = (key: keyof AccountFormState) => String(form[key]).trim() !== String(before[key]).trim()

  if (changed('displayName')) patch.displayName = form.displayName.trim()
  if (changed('currency')) patch.currency = form.currency.trim().toUpperCase()
  if (changed('purpose')) patch.purpose = orNull(form.purpose)
  if (changed('description')) patch.description = orNull(form.description)
  if (!sameSet(form.supportedMethods, before.supportedMethods)) patch.supportedMethods = form.supportedMethods
  if (!sameSet(form.allowedUses, before.allowedUses)) patch.allowedUses = form.allowedUses
  // The server only changes the provider of bank and mobile money accounts.
  if (hasAccountNumber(account.category) && changed('providerName')) {
    Object.assign(patch, providerChoice(form.providerName, account.category, providers))
  }
  if (shows('registeredName') && changed('registeredName')) patch.registeredName = orNull(form.registeredName)
  if (shows('accountNumber') && form.accountNumber.trim()) patch.accountNumber = form.accountNumber.trim()
  if (shows('branch') && changed('branch')) patch.branch = orNull(form.branch)
  if (shows('custodian') && changed('custodianStaffId')) patch.custodianStaffId = orNull(form.custodianStaffId)
  if (shows('location') && changed('location')) patch.location = orNull(form.location)
  if (shows('settlement')) {
    if (changed('settlementAccountId')) patch.settlementAccountId = orNull(form.settlementAccountId)
    if (changed('settlementDelayDays')) patch.settlementDelayDays = numberOrNull(form.settlementDelayDays)
    if (changed('feePercent') || changed('feeFlat') || changed('feeNote')) patch.expectedFeeRule = feeRule(form)
  }
  if (shows('reconciliationToggle') && form.requiresReconciliation !== before.requiresReconciliation) {
    patch.requiresReconciliation = form.requiresReconciliation
  }
  if (shows('openingBalanceDate') && !account.openingEntryId && changed('openingBalanceDate')) {
    patch.openingBalanceDate = form.openingBalanceDate ? new Date(form.openingBalanceDate) : null
  }
  if (form.ledgerMode === 'existing' && form.ledgerAccountId && form.ledgerAccountId !== account.ledgerAccountId) {
    patch.ledgerAccountId = form.ledgerAccountId
  }
  if (Object.keys(patch).length && form.reason.trim()) patch.reason = form.reason.trim()
  return patch as UpdateFinancialAccountInput
}

const SENSITIVE = ['accountNumber', 'providerName', 'providerId', 'supportedMethods', 'allowedUses', 'ledgerAccountId']

/** A change to bank details of an account that has left draft waits for an approver, who is told why. */
export function needsReason(patch: UpdateFinancialAccountInput, account: FinancialAccount): boolean {
  return account.status !== 'DRAFT' && SENSITIVE.some((key) => key in patch)
}
