'use client'

/**
 * apps/web/src/components/students/DuplicateMatchCard.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-3 (Part 5 §4.4; D-07; manifest row 6B-14).
 * [PURPOSE]: What the admit dialog and the new-student form show when the person may already be on file,
 *   and the reason plus typed confirmation asked before a second record is made.
 */
import type { ReactNode } from 'react'
import Link from 'next/link'
import { StatusText } from '@/components/shared/StatusText'
import { statusTone, statusWord } from '@/lib/hills/statusWord'
import { formatDate } from '@/lib/reportFormat'
import { CREATE_NEW_CONFIRMATION, DUPLICATE_REASON_MIN } from '@shared/constants/admissions'
import { EXIT_REASON_LABELS, formatMWK } from '@shared/constants/malawi'
import type { ApiDuplicateMatch } from '@shared/types/api'

const labelCls = 'block text-sm text-body mb-1.5'
const controlCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body'

function matchedOnText(matchedOn: ApiDuplicateMatch['matchedOn']): string {
  const parts = [
    ...(matchedOn.includes('NRB') ? ['NRB number'] : []),
    ...(matchedOn.includes('NAME_AND_BIRTH_DATE') ? ['name and date of birth'] : []),
  ]
  return `Same ${parts.join(', and same ')}`
}

export function DuplicateMatchCard({
  match, selected = false, children,
}: { match: ApiDuplicateMatch; selected?: boolean; children?: ReactNode }) {
  const name = `${match.firstName} ${match.lastName}`
  return (
    <div className={`app-tint rounded-xl px-4 py-3 space-y-1 text-sm ${selected ? 'ring-2 ring-inset ring-brand-navy' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="font-heading font-semibold text-brand-navy break-words">{name}</span>
        <StatusText tone={statusTone(match.status)}>{statusWord(match.status)}</StatusText>
      </div>
      <p className="text-body">
        {match.registrationNo} · born {formatDate(match.dateOfBirth)}
      </p>
      <p className="text-muted">{matchedOnText(match.matchedOn)}</p>
      {match.exitDate && (
        <p className="text-muted">
          Left {formatDate(match.exitDate)}{match.exitReason ? `: ${EXIT_REASON_LABELS[match.exitReason]}` : ''}
        </p>
      )}
      {match.hasOutstandingFees && (
        <p className="text-tone-amber">
          {match.outstandingBalance ? `Unpaid fees: ${formatMWK(Number(match.outstandingBalance))}` : 'Has unpaid fees'}
        </p>
      )}
      {/* A new tab, so the admission or the half-filled form is not lost. */}
      <Link
        href={`/students/${match.studentId}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center font-medium text-brand-navy underline underline-offset-2"
      >
        Open record<span className="sr-only"> of {name} (opens in a new tab)</span>
      </Link>
      {children}
    </div>
  )
}

export function isNewRecordConfirmed(reason: string, confirmation: string): boolean {
  return reason.trim().length >= DUPLICATE_REASON_MIN && confirmation.trim() === CREATE_NEW_CONFIRMATION
}

export function DuplicateReasonField({
  id, label, value, onChange, disabled,
}: { id: string; label: string; value: string; onChange: (next: string) => void; disabled?: boolean }) {
  return (
    <div>
      <label className={labelCls} htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={2}
        maxLength={300}
        value={value}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(e.target.value)}
        className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body"
      />
      <p id={`${id}-hint`} className="mt-1 text-xs text-muted">At least {DUPLICATE_REASON_MIN} characters.</p>
    </div>
  )
}

export function TypedConfirmationField({
  id, value, onChange, disabled,
}: { id: string; value: string; onChange: (next: string) => void; disabled?: boolean }) {
  return (
    <div>
      <label className={labelCls} htmlFor={id}>Type {CREATE_NEW_CONFIRMATION} to confirm</label>
      <input
        id={id}
        type="text"
        value={value}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="characters"
        onChange={(e) => onChange(e.target.value)}
        className={controlCls}
      />
    </div>
  )
}
