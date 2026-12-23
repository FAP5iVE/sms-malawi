/**
 * apps/web/src/server/routes/financeInventoryValue.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-06 (inventory valuation), mounted at /finance-stock-value.
 * [PURPOSE]: Stock value, the costing policy, goods received not invoiced and the opening valuation. Stock movements
 *   themselves are valued inside the stock and goods-receipt routes that record them; nothing here moves stock.
 *
 *     GET  /report                       stockValue.view     stock value per item, against what the ledger holds
 *     GET  /grni                         stockValue.view     goods received and not yet invoiced
 *     GET  /unvalued                     stockValue.view     stock on hand that has no value yet
 *     GET  /policies                     stockValue.view     every revision of the costing policy
 *     POST /policies                     stockValue.manage   propose a revision
 *     POST /policies/:id/approve|reject  stockValue.approve  decide it (never the proposer)
 *     POST /opening                      stockValue.approve  post the opening valuation of unvalued stock (High Rank)
 */
import 'server-only'
import { Router, type Response } from 'express'
import type { ZodType } from 'zod'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import * as inventoryValue from '@/server/services/inventoryValuationService'
import { DecisionSchema, PostOpeningValuationSchema, ProposeInventoryPolicySchema, RejectSchema } from '@shared/schemas/finance-assets'

export const financeInventoryValueRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeInventoryValue', route } })

function parse<T>(schema: ZodType<T>, input: unknown, res: Response): T | null {
  const parsed = schema.safeParse(input ?? {})
  if (!parsed.success) { res.status(400).json({ errors: parsed.error.flatten() }); return null }
  return parsed.data
}

financeInventoryValueRouter.get('/report', verifyAuth, requireFinancePermission('stockValue.view'), async (_req, res) => {
  try {
    return res.json(await inventoryValue.getStockValueReport())
  } catch (err) {
    return sendError(res, err, tag('report'))
  }
})

financeInventoryValueRouter.get('/grni', verifyAuth, requireFinancePermission('stockValue.view'), async (_req, res) => {
  try {
    return res.json(await inventoryValue.getGrniSummary())
  } catch (err) {
    return sendError(res, err, tag('grni'))
  }
})

financeInventoryValueRouter.get('/policies', verifyAuth, requireFinancePermission('stockValue.view'), async (_req, res) => {
  try {
    return res.json(await inventoryValue.listPolicies())
  } catch (err) {
    return sendError(res, err, tag('policies'))
  }
})

financeInventoryValueRouter.get('/unvalued', verifyAuth, requireFinancePermission('stockValue.view'), async (_req, res) => {
  try {
    return res.json(await inventoryValue.listUnvalued())
  } catch (err) {
    return sendError(res, err, tag('unvalued'))
  }
})

financeInventoryValueRouter.post('/policies', verifyAuth, requireFinancePermission('stockValue.manage'), async (req, res) => {
  const body = parse(ProposeInventoryPolicySchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(201).json(await inventoryValue.proposePolicy(body, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('policy-propose'))
  }
})

financeInventoryValueRouter.post('/policies/:id/approve', verifyAuth, requireFinancePermission('stockValue.approve'), async (req, res) => {
  const body = parse(DecisionSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await inventoryValue.decidePolicy(String(req.params.id), 'APPROVE', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('policy-approve'))
  }
})

financeInventoryValueRouter.post('/policies/:id/reject', verifyAuth, requireFinancePermission('stockValue.approve'), async (req, res) => {
  const body = parse(RejectSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await inventoryValue.decidePolicy(String(req.params.id), 'REJECT', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('policy-reject'))
  }
})

financeInventoryValueRouter.post('/opening', verifyAuth, requireFinancePermission('stockValue.approve'), async (req, res) => {
  const body = parse(PostOpeningValuationSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(201).json(await inventoryValue.postOpeningValuation(body.lines, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('opening-post'))
  }
})
