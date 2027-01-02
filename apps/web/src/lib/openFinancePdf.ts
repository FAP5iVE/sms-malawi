/**
 * apps/web/src/lib/openFinancePdf.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-07 (refund voucher).
 * [PURPOSE]: Opens a PDF that an API route draws on demand (not a stored file, so openPdfPreview does not apply) in a new tab.
 *   The tab is opened first, while the click is fresh, so pop-up blockers allow it.
 */

import { getAuth } from 'firebase/auth'
import { buildApiUrl } from '@/lib/api-client'
import { notifyError } from '@/lib/feedback'

export async function openFinancePdf(path: string): Promise<void> {
  const tab = window.open('', '_blank')
  try {
    const user = getAuth().currentUser
    if (!user) throw new Error('Your session has expired. Please sign in again.')
    const res = await fetch(buildApiUrl(path), { headers: { Authorization: `Bearer ${await user.getIdToken()}` } })
    if (!res.ok) {
      let message = `The document could not be opened (${res.status}).`
      try {
        const body = (await res.json()) as { error?: string; message?: string }
        message = body.message ?? body.error ?? message
      } catch { /* keep the default */ }
      throw new Error(message)
    }
    const url = URL.createObjectURL(await res.blob())
    if (tab && !tab.closed) tab.location.replace(url)
    else window.open(url, '_blank', 'noopener,noreferrer')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (err) {
    tab?.close()
    throw err
  }
}

/** openFinancePdf for a button: says so on screen if the document cannot be opened. */
export async function openDocument(path: string, what: string): Promise<void> {
  try {
    await openFinancePdf(path)
  } catch (err) {
    notifyError(`Could not open ${what}`, err)
  }
}
