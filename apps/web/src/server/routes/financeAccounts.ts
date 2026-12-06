/**
 * apps/web/src/server/routes/financeAccounts.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-03 (payment-accounts registry).
 * [PURPOSE]: Routes for the school's bank, mobile-money, cash and clearing accounts. Mounted at
 *   /finances/financial-accounts (before /finances). Reading is open to the roles in FINANCE_GATES; every change needs
 *   `finance.v2.accountsRegistry` to be on. Account numbers are masked everywhere except `GET /:id/details`, which is
 *   gated separately and audited.
 *
 *   GET    /                       list (category, status, q)
 *   GET    /selectable             the pick-list for a payment screen (use, method, currency)
 *   GET    /providers              suggested banks and operators
 *   POST   /check-duplicate        is this number already registered?
 *   POST   /                       create a draft (with its ledger account)
 *   GET    /:id                    one account, masked
 *   GET    /:id/details            the full number (audited)
 *   GET    /:id/revisions          history
 *   GET    /:id/transactions       latest posted lines of its ledger account  [P2-04]
 *   PATCH  /:id                    edit (sensitive details of a live account become a pending change)
 *   POST   /:id/submit             send a draft for approval
 *   POST   /:id/decision           approve or send back a submitted draft
 *   POST   /:id/pending-change/decision   approve or reject a pending change
 *   POST   /:id/deactivate | /activate | /archive
 * [WHY NEW]: finances.ts is already the size of three routers; these routes have their own gates, tests and key handling.
 */
import 'server-only'
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import * as service from '@/server/services/financialAccountService'
import { assertRegistryOn } from '@/server/services/accountMappingService'
import { lookupNames } from '@/server/services/approvals/helpers'
import {
  CheckFinancialAccountDuplicateSchema,
  CreateFinancialAccountSchema,
  FinancialAccountCategorySchema,
  FinancialAccountDecisionSchema,
  FinancialAccountListQuerySchema,
  FinancialAccountReasonSchema,
  SelectableFinancialAccountsQuerySchema,
  UpdateFinancialAccountSchema,
} from '@shared/schemas/finance'

export const financeAccountsRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeAccounts', route } })

// ── READ ──────────────────────────────────────────────────────────────────────

financeAccountsRouter.get('/', verifyAuth, requireFinancePermission('financialAccount.view'), async (req, res) => {
  const parsed = FinancialAccountListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await service.listAccounts(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('list'))
  }
})

financeAccountsRouter.get('/selectable', verifyAuth, requireFinancePermission('financialAccount.select'), async (req, res) => {
  const parsed = SelectableFinancialAccountsQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await service.listSelectable(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('selectable'))
  }
})

financeAccountsRouter.get('/providers', verifyAuth, requireFinancePermission('financialAccount.view'), async (req, res) => {
  const parsed = FinancialAccountCategorySchema.optional().safeParse(req.query.category)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await service.listProviders(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('providers'))
  }
})

financeAccountsRouter.post('/check-duplicate', verifyAuth, requireFinancePermission('financialAccount.manage'), async (req, res) => {
  const parsed = CheckFinancialAccountDuplicateSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await service.checkDuplicate(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('check-duplicate'))
  }
})

financeAccountsRouter.get('/:id', verifyAuth, requireFinancePermission('financialAccount.view'), async (req, res) => {
  try {
    return res.json(await service.getAccount(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('get'))
  }
})

financeAccountsRouter.get('/:id/details', verifyAuth, requireFinancePermission('financialAccount.viewDetails'), async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store')
    return res.json(await service.getAccountDetails(String(req.params.id), req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('details'))
  }
})

financeAccountsRouter.get('/:id/revisions', verifyAuth, requireFinancePermission('financialAccount.view'), async (req, res) => {
  try {
    const revisions = await service.listRevisions(String(req.params.id))
    const names = await lookupNames(revisions.map((revision) => revision.changedByUid))
    return res.json(revisions.map((revision) => ({ ...revision, changedByName: names.get(revision.changedByUid) ?? null })))
  } catch (err) {
    return sendError(res, err, tag('revisions'))
  }
})

// [P2-04] The latest posted lines of the account's ledger account, for its detail panel.
financeAccountsRouter.get('/:id/transactions', verifyAuth, requireFinancePermission('financialAccount.view'), async (req, res) => {
  try {
    return res.json(await service.listTransactions(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('transactions'))
  }
})

// ── CHANGE ────────────────────────────────────────────────────────────────────

financeAccountsRouter.post('/', verifyAuth, requireFinancePermission('financialAccount.manage'), async (req, res) => {
  const parsed = CreateFinancialAccountSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.status(201).json(await service.createAccount(parsed.data, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('create'))
  }
})

financeAccountsRouter.patch('/:id', verifyAuth, requireFinancePermission('financialAccount.manage'), async (req, res) => {
  const parsed = UpdateFinancialAccountSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await service.updateAccount(String(req.params.id), parsed.data, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('update'))
  }
})

financeAccountsRouter.post('/:id/submit', verifyAuth, requireFinancePermission('financialAccount.manage'), async (req, res) => {
  try {
    await assertRegistryOn()
    return res.json(await service.submitAccount(String(req.params.id), req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('submit'))
  }
})

financeAccountsRouter.post('/:id/decision', verifyAuth, requireFinancePermission('financialAccount.approve'), async (req, res) => {
  const parsed = FinancialAccountDecisionSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await service.decideDraft(String(req.params.id), parsed.data.decision, parsed.data.note, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('decision'))
  }
})

financeAccountsRouter.post('/:id/pending-change/decision', verifyAuth, requireFinancePermission('financialAccount.approve'), async (req, res) => {
  const parsed = FinancialAccountDecisionSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await service.decidePendingChange(String(req.params.id), parsed.data.decision, parsed.data.note, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('pending-change-decision'))
  }
})

financeAccountsRouter.post('/:id/deactivate', verifyAuth, requireFinancePermission('financialAccount.manage'), async (req, res) => {
  const parsed = FinancialAccountReasonSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await service.deactivateAccount(String(req.params.id), parsed.data.reason, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('deactivate'))
  }
})

financeAccountsRouter.post('/:id/activate', verifyAuth, requireFinancePermission('financialAccount.approve'), async (req, res) => {
  const reason = FinancialAccountReasonSchema.partial().safeParse(req.body ?? {})
  if (!reason.success) return res.status(400).json({ errors: reason.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await service.activateAccount(String(req.params.id), reason.data.reason, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('activate'))
  }
})

financeAccountsRouter.post('/:id/archive', verifyAuth, requireFinancePermission('financialAccount.approve'), async (req, res) => {
  const parsed = FinancialAccountReasonSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await service.archiveAccount(String(req.params.id), parsed.data.reason, req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('archive'))
  }
})
