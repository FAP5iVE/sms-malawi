/**
 * apps/web/src/server/routes/financeReports.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 4 §12.1; API catalogue §14.6; Part 5 §4.13).
 * [PURPOSE]: The statements read from the ledger, mounted at /finances/reports. All are reads and need
 *   `finance.viewReports` (High Rank and Finance; Admin holds none). Amounts are exact decimal text.
 *
 *     GET /trial-balance        asAt, or periodId, or from+to   opening, debits, credits, closing; INV-27 flag
 *     GET /income-statement     periodId, or from+to            revenue and expense by section
 *     GET /balance-sheet        asAt, or periodId (its last day) six owner tiles; INV-28 flag
 *     GET /cash-flow            periodId, or from+to            register movement against ledger cash
 *     GET /receivables-ageing   (today)                         who owes the school, by days past due
 *     GET /payables-ageing      (today)                         whom the school owes, by days since recorded
 *     GET /control-accounts     (today)                         each control account against its sub-ledger (INV-09)
 * [WHY NEW]: finances.ts is already the size of three routers; these routes have their own gate and tests.
 */
import 'server-only'
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { payablesAgeing, receivablesAgeing } from '@/server/services/ageingService'
import { cashFlow } from '@/server/services/cashFlowService'
import { controlAccountReport } from '@/server/services/controlAccountService'
import {
  balanceSheet, incomeStatement, resolveAsAt, resolveStatementPeriod, trialBalance,
} from '@/server/services/ledgerStatementService'
import { StatementAsAtQuerySchema, StatementPeriodQuerySchema } from '@shared/schemas/finance'

export const financeReportsRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeReports', route } })
const gate = requireFinancePermission('financeReport.view')

financeReportsRouter.get('/trial-balance', verifyAuth, gate, async (req, res) => {
  // As at a day, or a period (a period has an opening and a movement); a bare request means as at today.
  const asked = StatementPeriodQuerySchema.safeParse(req.query)
  try {
    if (asked.success) return res.json(await trialBalance(await resolveStatementPeriod(asked.data)))
    const asAt = StatementAsAtQuerySchema.safeParse(req.query)
    if (!asAt.success) return res.status(400).json({ errors: asAt.error.flatten() })
    return res.json(await trialBalance({ asAt: await resolveAsAt(asAt.data) }))
  } catch (err) {
    return sendError(res, err, tag('trial-balance'))
  }
})

financeReportsRouter.get('/income-statement', verifyAuth, gate, async (req, res) => {
  const parsed = StatementPeriodQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await incomeStatement(await resolveStatementPeriod(parsed.data)))
  } catch (err) {
    return sendError(res, err, tag('income-statement'))
  }
})

financeReportsRouter.get('/balance-sheet', verifyAuth, gate, async (req, res) => {
  const parsed = StatementAsAtQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await balanceSheet({ asAt: await resolveAsAt(parsed.data) }))
  } catch (err) {
    return sendError(res, err, tag('balance-sheet'))
  }
})

financeReportsRouter.get('/cash-flow', verifyAuth, gate, async (req, res) => {
  const parsed = StatementPeriodQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await cashFlow(await resolveStatementPeriod(parsed.data)))
  } catch (err) {
    return sendError(res, err, tag('cash-flow'))
  }
})

financeReportsRouter.get('/receivables-ageing', verifyAuth, gate, async (_req, res) => {
  try {
    return res.json(await receivablesAgeing())
  } catch (err) {
    return sendError(res, err, tag('receivables-ageing'))
  }
})

financeReportsRouter.get('/payables-ageing', verifyAuth, gate, async (_req, res) => {
  try {
    return res.json(await payablesAgeing())
  } catch (err) {
    return sendError(res, err, tag('payables-ageing'))
  }
})

financeReportsRouter.get('/control-accounts', verifyAuth, gate, async (_req, res) => {
  try {
    return res.json(await controlAccountReport())
  } catch (err) {
    return sendError(res, err, tag('control-accounts'))
  }
})
