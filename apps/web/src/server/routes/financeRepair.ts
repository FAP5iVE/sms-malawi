/**
 * apps/web/src/server/routes/financeRepair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5; Part 5 §1.3 repair permissions).
 * [PURPOSE]: The historical-repair scan, mounted at /finance-repair. A scan only reads the books and keeps its own report;
 *   there is no route here that changes money. Applying a repair arrives with P9-02 and P9-03.
 *
 *     GET  /scans      repair.view   the scans so far, newest first (no report bodies)
 *     GET  /scans/:id  repair.view   one scan with its full report, and whether the stored report still matches its hash
 *     POST /scans      repair.scan   run a scan and keep the report (Finance only; High Rank reads and, later, approves)
 */
import 'server-only'
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { getRepairScan, listRepairScans, runRepairScan } from '@/server/services/repairService'

export const financeRepairRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeRepair', route } })

financeRepairRouter.get('/scans', verifyAuth, requireFinancePermission('repair.view'), async (_req, res) => {
  try {
    return res.json(await listRepairScans())
  } catch (err) {
    return sendError(res, err, tag('scans'))
  }
})

financeRepairRouter.get('/scans/:id', verifyAuth, requireFinancePermission('repair.view'), async (req, res) => {
  try {
    return res.json(await getRepairScan(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('scan'))
  }
})

financeRepairRouter.post('/scans', verifyAuth, requireFinancePermission('repair.scan'), async (req, res) => {
  try {
    return res.status(201).json(await runRepairScan({ uid: req.user!.uid, role: req.user!.role }))
  } catch (err) {
    return sendError(res, err, tag('scan-run'))
  }
})
