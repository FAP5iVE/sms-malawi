'use client'

/**
 * apps/web/src/components/history/EndSupportNeedDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.5; Part 4 §3, parity row B6.
 * [PURPOSE]: "End this need": asks why, and says that the need stays on record.
 */
import { useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal } from '@/components/shared/Modal'
import { useEndSupportNeed } from '@/components/history/useSupportNeeds'
import { SUPPORT_NEED_LABELS, type SupportNeedTypeValue } from '@shared/constants/malawi'
import { EndSupportNeedSchema, SUPPORT_NEED_END_REASON_MAX } from '@shared/schemas/history'

interface Props {
  studentId: string
  need: { id: string; type: SupportNeedTypeValue }
  onClose: () => void
}

export function EndSupportNeedDialog({ studentId, need, onClose }: Props) {
  const end = useEndSupportNeed(studentId)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const parsed = EndSupportNeedSchema.safeParse({ endedReason: reason })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Say why this need is ending.')
      return
    }
    setError(null)
    end.mutate(
      { needId: need.id, ...parsed.data },
      { onSuccess: onClose, onError: (err) => setError(err instanceof Error ? err.message : 'Could not save.') },
    )
  }

  return (
    <Modal
      title="End this need"
      description={`${SUPPORT_NEED_LABELS[need.type]} will no longer count as a current need. Past needs stay on record.`}
      onClose={onClose}
      busy={end.isPending}
      onSubmit={submit}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className="min-h-[44px] px-4 rounded-xl border border-base text-sm font-semibold" disabled={end.isPending} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="min-h-[44px] px-4 rounded-xl bg-brand-deep text-white text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-1.5" disabled={end.isPending}>
            {end.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} End need
          </button>
        </>
      }
    >
      <div>
        <label className="block text-xs font-heading font-semibold text-muted mb-1.5" htmlFor="n-end-reason">Reason for ending</label>
        <textarea
          id="n-end-reason"
          rows={3}
          maxLength={SUPPORT_NEED_END_REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25 focus:border-brand-teal"
        />
      </div>
      {error && <p className="text-sm text-tone-coral" role="alert">{error}</p>}
    </Modal>
  )
}
