'use client'

/**
 * apps/web/src/components/finances/EvidencePicker.tsx
 *
 * An optional file that proves a payment, and what kind of file it is.
 */
export type EvidenceKind = 'RECEIPT' | 'BANK_SLIP' | 'MOBILE_MONEY_SMS' | 'OTHER'
export interface PickedEvidence { file: File | null; kind: EvidenceKind }

export const NO_EVIDENCE: PickedEvidence = { file: null, kind: 'BANK_SLIP' }

const KINDS: Array<{ value: EvidenceKind; label: string }> = [
  { value: 'BANK_SLIP', label: 'Bank slip' },
  { value: 'MOBILE_MONEY_SMS', label: 'Mobile money message' },
  { value: 'RECEIPT', label: 'Receipt' },
  { value: 'OTHER', label: 'Other' },
]

export function EvidencePicker({
  value, onChange, label = 'Proof of payment (optional)',
}: {
  value: PickedEvidence
  onChange: (next: PickedEvidence) => void
  label?: string
}) {
  const input = 'mt-1 w-full border border-base rounded-lg px-2 py-1.5 text-sm bg-surface text-body min-h-11'
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      <label className="block text-xs text-muted">
        {label}
        <input
          // A cleared value has to clear the file input too.
          key={value.file ? 'picked' : 'empty'}
          type="file"
          accept="application/pdf,image/*"
          className={input}
          onChange={(e) => onChange({ ...value, file: e.target.files?.[0] ?? null })}
        />
      </label>
      {value.file && (
        <label className="block text-xs text-muted">
          Kind of file
          <select className={input} value={value.kind} onChange={(e) => onChange({ ...value, kind: e.target.value as EvidenceKind })}>
            {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </label>
      )}
    </div>
  )
}
