/**
 * apps/web/src/server/routes/financeLedger.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-01 (chart of accounts), P2-02 (posting map) and P2-05 (financial periods).
 * [PURPOSE]: The setup routes for the ledger: the chart of accounts and the posting map. Mounted at /finance-ledger.
 *   Reading is always open to the roles in FINANCE_GATES. Changing anything needs `finance.v2.accountsRegistry` to be
 *   on, so the old behaviour is untouched until the owner turns the registry on.
 *   Generating periods is the exception: it is done BEFORE the flag is switched on, and changes nothing until then.
 * [WHY NEW]: finances.ts is already the size of three routers; these routes have their own gates, tests and flag.
 */
import 'server-only'
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import * as chartService from '@/server/services/chartOfAccountsService'
import * as mappingService from '@/server/services/accountMappingService'
import * as periodService from '@/server/services/financialPeriodService'
import { assertRegistryOn } from '@/server/services/accountMappingService'
import {
  ChartAccountQuerySchema,
  ChartAccountReasonSchema,
  CreateChartAccountSchema,
  DecideAccountMappingSchema,
  GeneratePeriodsSchema,
  ProposeAccountMappingSchema,
  UpdateChartAccountSchema,
} from '@shared/schemas/finance'

export const financeLedgerRouter: Router = Router()

// ── CHART OF ACCOUNTS ─────────────────────────────────────────────────────────

financeLedgerRouter.get('/chart', verifyAuth, requireFinancePermission('chart.view'), async (req, res) => {
  const parsed = ChartAccountQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const { includeInactive, ...rest } = parsed.data
    const accounts = await chartService.listAccounts({ ...rest, includeInactive: includeInactive === 'true' })
    return res.json({ accounts })
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'chart-list' } })
  }
})

financeLedgerRouter.get('/chart/:id', verifyAuth, requireFinancePermission('chart.view'), async (req, res) => {
  try {
    return res.json(await chartService.getAccount(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'chart-get' } })
  }
})

financeLedgerRouter.post('/chart', verifyAuth, requireFinancePermission('chart.manage'), async (req, res) => {
  const parsed = CreateChartAccountSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.status(201).json(await chartService.createAccount(parsed.data, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'chart-create' } })
  }
})

financeLedgerRouter.patch('/chart/:id', verifyAuth, requireFinancePermission('chart.manage'), async (req, res) => {
  const parsed = UpdateChartAccountSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await chartService.updateAccount(String(req.params.id), parsed.data, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'chart-update' } })
  }
})

financeLedgerRouter.post('/chart/:id/deactivate', verifyAuth, requireFinancePermission('chart.manage'), async (req, res) => {
  const parsed = ChartAccountReasonSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await chartService.deactivateAccount(String(req.params.id), parsed.data.reason, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'chart-deactivate' } })
  }
})

financeLedgerRouter.post('/chart/:id/reactivate', verifyAuth, requireFinancePermission('chart.manage'), async (req, res) => {
  const parsed = ChartAccountReasonSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await chartService.reactivateAccount(String(req.params.id), parsed.data.reason, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'chart-reactivate' } })
  }
})

// ── POSTING MAP ───────────────────────────────────────────────────────────────

financeLedgerRouter.get('/mappings', verifyAuth, requireFinancePermission('mapping.view'), async (_req, res) => {
  try {
    return res.json({ mappings: await mappingService.listMappings() })
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'mapping-list' } })
  }
})

financeLedgerRouter.get('/mappings/:key/history', verifyAuth, requireFinancePermission('mapping.view'), async (req, res) => {
  try {
    return res.json({ history: await mappingService.getMappingHistory(String(req.params.key)) })
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'mapping-history' } })
  }
})

financeLedgerRouter.get('/mappings/:key/candidates', verifyAuth, requireFinancePermission('mapping.view'), async (req, res) => {
  try {
    return res.json({ accounts: await mappingService.listCandidates(String(req.params.key)) })
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'mapping-candidates' } })
  }
})

financeLedgerRouter.post('/mappings/proposals', verifyAuth, requireFinancePermission('mapping.propose'), async (req, res) => {
  const parsed = ProposeAccountMappingSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.status(201).json(await mappingService.proposeMapping(parsed.data, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'mapping-propose' } })
  }
})

financeLedgerRouter.post('/mappings/proposals/:id/decision', verifyAuth, requireFinancePermission('mapping.decide'), async (req, res) => {
  const parsed = DecideAccountMappingSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    return res.json(await mappingService.decideMapping(String(req.params.id), parsed.data.decision, parsed.data.note, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'mapping-decide' } })
  }
})

// ── FINANCIAL PERIODS  [P2-05] ────────────────────────────────────────────────

financeLedgerRouter.get('/periods', verifyAuth, requireFinancePermission('period.view'), async (_req, res) => {
  try {
    return res.json(await periodService.getPeriodOverview())
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'periods-list' } })
  }
})

financeLedgerRouter.post('/periods/generate', verifyAuth, requireFinancePermission('period.generate'), async (req, res) => {
  const parsed = GeneratePeriodsSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.status(201).json(await periodService.generatePeriods(parsed.data, req.user!.uid))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'financeLedger', route: 'periods-generate' } })
  }
})
