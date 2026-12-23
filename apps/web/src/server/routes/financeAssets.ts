/**
 * apps/web/src/server/routes/financeAssets.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-05 (fixed assets), mounted at /finance-assets.
 * [PURPOSE]: The fixed-asset policy, register, capitalisation by hand, depreciation runs and disposals.
 *
 *     GET  /summary                       fixedAsset.view     counts and totals of the register
 *     GET  /records                       fixedAsset.view     the register (?status=)
 *     GET  /records/pending               fixedAsset.view     capitalisations waiting for approval
 *     GET  /records/capitalisable         fixedAsset.manage   custody assets not yet on the register
 *     POST /records                       fixedAsset.manage   request a capitalisation (opening balance or donation)
 *     POST /records/:id/approve|reject    fixedAsset.approve  decide a capitalisation (never the requester)
 *     GET  /disposals/open                fixedAsset.view     disposals waiting for approval
 *     POST /disposals                     fixedAsset.manage   request a disposal
 *     POST /disposals/:id/approve|reject  fixedAsset.approve  decide a disposal (never the requester)
 *     GET  /policies                      fixedAsset.view     every revision of the policy
 *     POST /policies                      fixedAsset.manage   propose a new revision
 *     POST /policies/:id/approve|reject   fixedAsset.approve  decide it (never the proposer)
 *     GET  /depreciation/periods          fixedAsset.view     months that have ended, and whether each has a run
 *     GET  /depreciation/preview          fixedAsset.view     what a run would post (?periodId=); writes nothing
 *     GET  /depreciation/runs[/:id]       fixedAsset.view     posted runs
 *     POST /depreciation/runs             fixedAsset.manage   post a month's depreciation
 *     POST /depreciation/runs/:id/reverse fixedAsset.approve  reverse the latest run (never its poster)
 */
import 'server-only'
import { Router, type Response } from 'express'
import type { ZodType } from 'zod'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import * as assets from '@/server/services/fixedAssetService'
import * as depreciation from '@/server/services/depreciationService'
import {
  DecisionSchema, PostDepreciationSchema, ProposeFixedAssetPolicySchema, ReasonOnlySchema, RejectSchema,
  RequestCapitalisationSchema, RequestDisposalSchema,
} from '@shared/schemas/finance-assets'

export const financeAssetsRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeAssets', route } })

function parse<T>(schema: ZodType<T>, input: unknown, res: Response): T | null {
  const parsed = schema.safeParse(input ?? {})
  if (!parsed.success) { res.status(400).json({ errors: parsed.error.flatten() }); return null }
  return parsed.data
}

financeAssetsRouter.get('/summary', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await assets.getRegisterSummary())
  } catch (err) {
    return sendError(res, err, tag('summary'))
  }
})

financeAssetsRouter.get('/records', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await assets.listRecords({ status: typeof req.query.status === 'string' ? req.query.status : undefined }))
  } catch (err) {
    return sendError(res, err, tag('records'))
  }
})

financeAssetsRouter.get('/records/pending', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await assets.listPendingCapitalisations())
  } catch (err) {
    return sendError(res, err, tag('records-pending'))
  }
})

financeAssetsRouter.get('/records/capitalisable', verifyAuth, requireFinancePermission('fixedAsset.manage'), async (req, res) => {
  try {
    return res.json(await assets.listCapitalisable())
  } catch (err) {
    return sendError(res, err, tag('records-capitalisable'))
  }
})

financeAssetsRouter.get('/disposals/open', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await assets.listOpenDisposals())
  } catch (err) {
    return sendError(res, err, tag('disposals-open'))
  }
})

financeAssetsRouter.get('/policies', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await assets.listPolicies())
  } catch (err) {
    return sendError(res, err, tag('policies'))
  }
})

financeAssetsRouter.get('/depreciation/periods', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await depreciation.listRunnablePeriods())
  } catch (err) {
    return sendError(res, err, tag('depreciation-periods'))
  }
})

financeAssetsRouter.get('/depreciation/preview', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await depreciation.previewRun(String(req.query.periodId ?? '')))
  } catch (err) {
    return sendError(res, err, tag('depreciation-preview'))
  }
})

financeAssetsRouter.get('/depreciation/runs', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await depreciation.listRuns())
  } catch (err) {
    return sendError(res, err, tag('depreciation-runs'))
  }
})

financeAssetsRouter.get('/depreciation/runs/:id', verifyAuth, requireFinancePermission('fixedAsset.view'), async (req, res) => {
  try {
    return res.json(await depreciation.getRun(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('depreciation-run'))
  }
})

financeAssetsRouter.post('/records', verifyAuth, requireFinancePermission('fixedAsset.manage'), async (req, res) => {
  const body = parse(RequestCapitalisationSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(201).json(await assets.requestCapitalisation(body, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('capitalisation-request'))
  }
})

financeAssetsRouter.post('/records/:id/approve', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(DecisionSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await assets.decideCapitalisation(String(req.params.id), 'APPROVE', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('capitalisation-approve'))
  }
})

financeAssetsRouter.post('/records/:id/reject', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(RejectSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await assets.decideCapitalisation(String(req.params.id), 'REJECT', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('capitalisation-reject'))
  }
})

financeAssetsRouter.post('/disposals', verifyAuth, requireFinancePermission('fixedAsset.manage'), async (req, res) => {
  const body = parse(RequestDisposalSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(201).json(await assets.requestDisposal(body, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('disposal-request'))
  }
})

financeAssetsRouter.post('/disposals/:id/approve', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(DecisionSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await assets.decideDisposal(String(req.params.id), 'APPROVE', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('disposal-approve'))
  }
})

financeAssetsRouter.post('/disposals/:id/reject', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(RejectSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await assets.decideDisposal(String(req.params.id), 'REJECT', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('disposal-reject'))
  }
})

financeAssetsRouter.post('/policies', verifyAuth, requireFinancePermission('fixedAsset.manage'), async (req, res) => {
  const body = parse(ProposeFixedAssetPolicySchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(201).json(await assets.proposePolicy(body, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('policy-propose'))
  }
})

financeAssetsRouter.post('/policies/:id/approve', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(DecisionSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await assets.decidePolicy(String(req.params.id), 'APPROVE', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('policy-approve'))
  }
})

financeAssetsRouter.post('/policies/:id/reject', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(RejectSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await assets.decidePolicy(String(req.params.id), 'REJECT', body.note, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('policy-reject'))
  }
})

financeAssetsRouter.post('/depreciation/runs', verifyAuth, requireFinancePermission('fixedAsset.manage'), async (req, res) => {
  const body = parse(PostDepreciationSchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(201).json(await depreciation.postRun(body.periodId, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('depreciation-post'))
  }
})

financeAssetsRouter.post('/depreciation/runs/:id/reverse', verifyAuth, requireFinancePermission('fixedAsset.approve'), async (req, res) => {
  const body = parse(ReasonOnlySchema, req.body, res)
  if (body === null) return undefined
  try {
    return res.status(200).json(await depreciation.reverseRun(String(req.params.id), body.reason, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('depreciation-reverse'))
  }
})
