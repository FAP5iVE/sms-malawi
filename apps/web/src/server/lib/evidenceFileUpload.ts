/**
 * apps/web/src/server/lib/evidenceFileUpload.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5 (the same upload rule as routes/openingBalances.ts).
 * [PURPOSE]: Express middleware that reads ONE file, in the field `file`, up to 4 MB, into memory. A refusal by the
 *   parser is the sender's mistake (400), not a server error.
 */
import 'server-only'
import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'

const MAX_BYTES = 4 * 1024 * 1024
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } })

export function evidenceFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next()
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    res.status(400).json({ error: tooLarge ? 'The file is larger than 4 MB.' : 'The upload could not be read.' })
  })
}

/** The request body plus a fingerprint of the file, so one Idempotency-Key cannot be reused with another document. */
export function bodyWithFileHash(body: unknown, file: { buffer: Buffer }): Record<string, unknown> {
  return { ...(body as Record<string, unknown>), file: crypto.createHash('sha256').update(file.buffer).digest('hex') }
}
