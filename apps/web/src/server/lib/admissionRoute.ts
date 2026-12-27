/**
 * apps/web/src/server/lib/admissionRoute.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-3 (docs/student-360, Part 4 §5).
 * [PURPOSE]: What the two conversion routes and POST /students share: reading the body, and answering a
 *   duplicate refusal with the matching records, cut to what the viewer may see.
 */
import type { Request, Response } from 'express'
import { sendError } from '@/server/lib/sendError'
import * as studentService from '@/server/services/studentService'
import { forViewer, type FeeViewer } from '@/server/services/studentDuplicateService'
import { hasPermission } from '@shared/types/permissions'
import { ConvertApplicationSchema } from '@shared/schemas/student'
import type { ApiDuplicateCode, ApiDuplicateMatch } from '@shared/types/api'

export function feeViewer(req: Request): FeeViewer {
  const allowed = (permission: 'student.viewFeeStatus' | 'finance.viewInvoices') =>
    hasPermission(req.user!.role, permission, req.user!.superUser === true)
  return { seesFeeStatus: allowed('student.viewFeeStatus'), seesAmounts: allowed('finance.viewInvoices') }
}

export function sendDuplicateAware(req: Request, res: Response, err: unknown): void {
  const { code, duplicates } = (err ?? {}) as { code?: ApiDuplicateCode; duplicates?: ApiDuplicateMatch[] }
  sendError(res, err, {
    tags: { module: 'students', route: 'admission' },
    ...(duplicates ? { extraFields: { code, duplicates: forViewer(duplicates, feeViewer(req)) } } : {}),
  })
}

export async function convertApplication(req: Request, res: Response, applicationId: string, body: unknown): Promise<void> {
  const parsed = ConvertApplicationSchema.safeParse(body ?? {})
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid admission details.' })
    return
  }
  const { classId, createLoginAccount, admissionType, resolution } = parsed.data
  try {
    const result = await studentService.createFromApplication({
      applicationId,
      actorUid:  req.user!.uid,
      actorRole: req.user!.role,
      ...(classId ? { classId } : {}),
      ...(admissionType ? { admissionType } : {}),
      ...(createLoginAccount !== undefined ? { createLoginAccount } : {}),
      ...(resolution ? { resolution } : {}),
    })
    // The temporary password is never returned: it is emailed to the applicant.
    res.status(201).json({
      student:                result.student,
      firebaseUid:            result.firebaseUid,
      firebaseAccountCreated: Boolean(result.firebaseUid),
      tempPasswordSet:        Boolean(result.tempPassword),
      reactivated:            result.reactivated,
    })
  } catch (err) {
    sendDuplicateAware(req, res, err)
  }
}
