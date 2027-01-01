'use client'

/**
 * apps/web/src/components/finances/InvoicesTab.tsx
 *
 * [CHANGE TYPE]: MAJOR REWRITE
 * [PURPOSE]: This is the "Invoice Entry & Allocation" screen from the
 *   requested redesign — the centerpiece of this project. Replaces the
 *   previous two-popup-modal flow (a bare invoice list + a separate "New
 *   Invoice" modal + a separate "Record Payment" modal) with one unified,
 *   QuickBooks-style entry screen: search/select a student, see (or build)
 *   their fee line items, enter the payment being made today, allocate it
 *   across those lines, and submit in one action — with every figure
 *   (totals, balance, arrears) recalculating live as you type, exactly as
 *   requested.
 *
 *   Table/section structure (Bill To, Payment Committed & Remittance
 *   Particulars, Fee Line Items Ledger, auto-distribute, totals) is
 *   adopted from the reference; visual styling is this app's own. The
 *   underlying accounting model is NOT the reference's mock data — it is
 *   this project's real, already-production feeService.ts engine:
 *     - Invoice number: auto-generated only (INV-2026-0042 style, see
 *       invoiceNumberService.ts) — no manual entry. A real accounting
 *       ledger's numbering should never have manually-chosen gaps or
 *       collisions; auto-only is standard internal-control practice for
 *       exactly the reason a bursar can't accidentally reuse or skip one.
 *     - Due date: intentionally absent (see GenerateInvoiceSchema — this
 *       system doesn't negotiate per-invoice payment terms; every invoice
 *       is net-30 from generation automatically).
 *     - Fee type picker: sourced live from Settings & Fee Catalog via
 *       getEligibleFeeStructuresForStudent() (mandatory fees for this
 *       student's class/term, plus anything they're actively enrolled in
 *       via Finance Fee Structure) — never hardcoded.
 *     - Allocation cannot exceed the payment being made this transaction
 *       (RecordPaymentSchema — sum(allocations) > amount is rejected
 *       outright), and any amount allocated beyond a specific fee's own
 *       balance becomes an advance credit — carried forward automatically
 *       to that student's next invoice — but only after the person
 *       explicitly confirms it (the real 409
 *       OverpaymentConfirmationRequiredError flow, shown here with the
 *       exact fee-by-fee breakdown the server computed, not a client-side
 *       guess).
 *     - The two real accounting cases this screen actually handles:
 *       (a) no invoice exists yet for this student/term — the line items
 *           chosen here create it (feeService.generateInvoice()) and the
 *           payment is recorded against the fresh line items in the same
 *           submit; (b) an invoice already exists — its real line items
 *           and real remaining balances are shown, "+ Add a line" can
 *           append one more fee type mid-term (addInvoiceLineItem()), and
 *           the payment is recorded against real balances
 *           (recordPayment()).
 *
 *   Student search/selection is preserved (and extended: a `studentId`
 *   query param, e.g. from Finance Fee Structure's "Bill Now" button, now
 *   pre-selects a student on load). The former ?action=new / ?action=bulk
 *   deep-links are retired along with the modals they used to open — bulk
 *   generation is now its own top-level tab (see finances/page.tsx).
 *
 *
 * [2026-11-24 ADDITION]: a "Students to bill" list under the student search
 *   bar (only while no student is selected). Every ACTIVE student, ordered so
 *   the longest overdue come first, with a standing filter (all / overdue / not
 *   yet due / not billed this term / fully paid), a sort and a class filter,
 *   paged with the app's standard pager. Picking a row does exactly what picking
 *   a search result does (selectStudent). The search bar, its two-character
 *   minimum and its dropdown are unchanged. Data: useStudentBillingStanding()
 *   (GET /finances/billing-standing). Decisions: apps/web/docs/invoice-student-list.md
 * [DEPENDS ON]: useFinances.ts, useStudents.ts, usePermissions.ts,
 *   InvoiceNotes.tsx (preserved, unchanged, re-mounted here)
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { useAuthStore } from '@/store/authStore'
import { toast } from 'sonner'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { InstallmentPanel } from '@/components/finances/InstallmentPanel' // [P3-09]
import { useReceivablesV2 } from '@/hooks/useReceivables'
import { useSelectableAccounts } from '@/hooks/useFinancialAccounts'
import { useStudents, useStudent } from '@/hooks/useStudents'
import {
  useInvoices,
  useFeeStructures,
  useGenerateInvoice,
  useRecordPayment,
  useAddInvoiceLineItem,
  useFetchReceipt,
  useStudentBalance,
  useStudentCredits,
  useApplyCredit,
  useRequestPaymentReversal,
  useRequestInvoiceVoid,
  useRequestCreditNote,
  useStudentBillingStanding,
} from '@/hooks/useFinances'
import { ApiError } from '@/lib/api-client'
import { formatMWK, FEE_CATEGORY_LABELS, PAYMENT_METHOD_OPTIONS, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import type { ApiInvoice, ApiFeeStructure, ApiStudentBillingStanding } from '@shared/types/api'
import { InvoiceNotes } from '@/components/finances/InvoiceNotes'
import { StudentPortalStatementTab } from '@/components/finances/StudentPortalStatementTab'
import { StatementDownloadButton } from '@/components/finances/StatementDownloadButton' // [P3-F4]
import {
  Search,
  Loader2,
  Plus,
  Trash2,
  Wand2,
  AlertTriangle,
  CheckCircle2,
  Receipt as ReceiptIcon,
  
  ExternalLink,
  Boxes,
  ArrowRight
} from 'lucide-react'
import { Modal, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText } from '@/components/shared/StatusText'
import { PaymentVerificationControls } from '@/components/finances/PaymentVerification' // [P7-05]
import { EvidenceDialog } from '@/components/finances/EvidenceDialog'
import { EvidencePicker, NO_EVIDENCE, type PickedEvidence } from '@/components/finances/EvidencePicker'
import { useUploadPaymentEvidence } from '@/hooks/useEvidence'
import { statusTone, statusWord } from '@/lib/hills/statusWord'
import { derivedInvoiceStatus } from '@/lib/invoiceStatus'
import { studentClassLabel } from '@/lib/hills/studentClass'
import { ListPager } from '@/components/shared/ListPager'
import { usePagedRows } from '@/lib/hills/usePagedRows'

type PaymentMethodValue = (typeof PAYMENT_METHOD_OPTIONS)[number]['value']

interface Row {
  key: string
  feeStructureId: string
  lineItemId: string | null
  feeName: string
  code: string
  category: string
  mandatory: boolean
  fixedAmount: number
  balance: number
  allocation: string
}

interface OverpaymentItem {
  lineItemId: string
  feeName: string
  excess: number
}

// Remembers what a half-finished submit already created on the server (the
// invoice, its line items) so that a retry -- e.g. after the overpayment
// confirmation -- continues the SAME transaction instead of generating a
// second invoice or adding the same fee line twice.
interface SubmitFlow {
  studentId: string
  invoiceId: string
  lineItemIdByFee: Map<string, string>
}

// All money maths on this screen goes through cents-rounding so floating
// point noise (0.1 + 0.2) can never show up as a phantom balance or credit.
const round2 = (n: number): number => Math.round(n * 100) / 100

// ─────────────────────────────────────────────────────────────────────────
// "STUDENTS TO BILL" LIST — ranking and filtering rules (pure functions)
// ─────────────────────────────────────────────────────────────────────────

/** [P3-05] Overdue is derived from the due date and balance, not stored (X-21). */
const shownInvoiceStatus = (i: { status: string; balance: number | string; dueDate?: string | Date | null }) =>
  derivedInvoiceStatus({ status: i.status, balance: i.balance, dueDate: i.dueDate })

type StandingFilter = 'ALL' | 'OVERDUE' | 'NOT_YET_DUE' | 'NOT_BILLED' | 'PAID_UP'
type StandingSort = 'LONGEST_OVERDUE' | 'LARGEST_BALANCE' | 'NEWEST_DUE' | 'NAME'

// Where a student stands, as ONE of four exclusive states. The default order
// follows this: overdue first, then owing but not yet due, then students who
// owe nothing but have no invoice this term (the cashier may still need to
// bill them), then fully paid students last.
type Standing = 'OVERDUE' | 'NOT_YET_DUE' | 'NOT_BILLED' | 'PAID_UP'

function standingOf(r: ApiStudentBillingStanding): Standing {
  if (r.totalOwed > 0) return r.daysOverdue > 0 ? 'OVERDUE' : 'NOT_YET_DUE'
  return r.billedThisTerm ? 'PAID_UP' : 'NOT_BILLED'
}

const STANDING_RANK: Record<Standing, number> = { OVERDUE: 0, NOT_YET_DUE: 1, NOT_BILLED: 2, PAID_UP: 3 }

// "Not billed this term" is about the term on screen only, so it also matches a
// student who is overdue from an earlier term and has no invoice for this one.
function matchesStanding(r: ApiStudentBillingStanding, f: StandingFilter): boolean {
  if (f === 'ALL') return true
  if (f === 'NOT_BILLED') return !r.billedThisTerm
  return standingOf(r) === f
}

function compareName(a: ApiStudentBillingStanding, b: ApiStudentBillingStanding): number {
  return (
    a.lastName.localeCompare(b.lastName, undefined, { sensitivity: 'base' }) ||
    a.firstName.localeCompare(b.firstName, undefined, { sensitivity: 'base' }) ||
    a.registrationNo.localeCompare(b.registrationNo, undefined, { numeric: true })
  )
}

// ISO strings from one server share a format, so plain string comparison orders them.
function compareIso(a: string | null, b: string | null): number {
  return (a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0
}

function sortStandings(rows: ApiStudentBillingStanding[], sort: StandingSort): ApiStudentBillingStanding[] {
  const out = [...rows]
  out.sort((a, b) => {
    if (sort === 'NAME') return compareName(a, b)
    if (sort === 'LARGEST_BALANCE') {
      return b.totalOwed - a.totalOwed || b.daysOverdue - a.daysOverdue || compareName(a, b)
    }
    if (sort === 'NEWEST_DUE') {
      // Students who owe something, latest due date first; everyone owing nothing after them.
      const aOwes = a.totalOwed > 0
      const bOwes = b.totalOwed > 0
      if (aOwes !== bOwes) return aOwes ? -1 : 1
      return compareIso(b.latestDueDate, a.latestDueDate) || b.totalOwed - a.totalOwed || compareName(a, b)
    }
    // LONGEST_OVERDUE (the default)
    const sa = standingOf(a)
    const sb = standingOf(b)
    if (sa !== sb) return STANDING_RANK[sa] - STANDING_RANK[sb]
    if (sa === 'OVERDUE') {
      return b.daysOverdue - a.daysOverdue || b.totalOwed - a.totalOwed || compareName(a, b)
    }
    if (sa === 'NOT_YET_DUE') {
      // Soonest due date first: those about to become overdue are next in line.
      return compareIso(a.oldestDueDate, b.oldestDueDate) || b.totalOwed - a.totalOwed || compareName(a, b)
    }
    return compareName(a, b)
  })
  return out
}

const STANDING_FILTER_LABEL: Record<StandingFilter, string> = {
  ALL: 'All students',
  OVERDUE: 'Overdue',
  NOT_YET_DUE: 'Owing, not yet due',
  NOT_BILLED: 'Not billed this term',
  PAID_UP: 'Fully paid',
}

const STANDING_SORT_LABEL: Record<StandingSort, string> = {
  LONGEST_OVERDUE: 'Longest overdue first',
  LARGEST_BALANCE: 'Largest balance first',
  NEWEST_DUE: 'Newest due date first',
  NAME: 'Name A to Z',
}

const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' })

function StudentBillingList({
  academicYear,
  term,
  filter,
  sort,
  classFilter,
  onFilter,
  onSort,
  onClassFilter,
  onSelect,
}: {
  academicYear: string
  term: number
  filter: StandingFilter
  sort: StandingSort
  classFilter: string
  onFilter: (f: StandingFilter) => void
  onSort: (s: StandingSort) => void
  onClassFilter: (c: string) => void
  onSelect: (studentId: string) => void
}) {
  const { data, isLoading, isError, refetch, isFetching } = useStudentBillingStanding(academicYear, term)
  const all = useMemo(() => data?.students ?? [], [data])

  const classOptions = useMemo(
    () =>
      [...new Set(all.map((r) => r.className).filter((c): c is string => !!c))].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
      ),
    [all]
  )
  // The class filter applies first so the counts beside each standing match
  // what picking that standing would show.
  const inClass = useMemo(
    () => (classFilter ? all.filter((r) => r.className === classFilter) : all),
    [all, classFilter]
  )
  const counts = useMemo(() => {
    const c: Record<StandingFilter, number> = { ALL: inClass.length, OVERDUE: 0, NOT_YET_DUE: 0, NOT_BILLED: 0, PAID_UP: 0 }
    for (const r of inClass) {
      const st = standingOf(r)
      // OVERDUE, NOT_YET_DUE and PAID_UP are exclusive standings. NOT_BILLED
      // is a separate question (no invoice this term) and spans standings, so
      // it is counted on its own rather than through standingOf().
      if (st !== 'NOT_BILLED') c[st] += 1
      if (!r.billedThisTerm) c.NOT_BILLED += 1
    }
    return c
  }, [inClass])

  const rows = useMemo(
    () => sortStandings(inClass.filter((r) => matchesStanding(r, filter)), sort),
    [inClass, filter, sort]
  )
  const paging = usePagedRows(rows, { resetKey: `${filter}|${sort}|${classFilter}` })

  const selectCls = 'w-full border border-base rounded-lg px-3 py-2 text-sm bg-surface min-h-11'

  return (
    <div className="mt-5 space-y-3">
      <div>
        <h3 className="font-heading text-sm font-semibold text-body">Students to bill</h3>
        <p className="text-xs text-muted mt-0.5">
          Select a student to bill them or record a payment. Balances cover every term and year.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="standing-filter" className="text-xs text-muted mb-1 block">Show</label>
          <select
            id="standing-filter"
            value={filter}
            onChange={(e) => onFilter(e.target.value as StandingFilter)}
            className={selectCls}
          >
            {(Object.keys(STANDING_FILTER_LABEL) as StandingFilter[]).map((k) => (
              <option key={k} value={k}>
                {STANDING_FILTER_LABEL[k]} ({counts[k]})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="standing-sort" className="text-xs text-muted mb-1 block">Order by</label>
          <select
            id="standing-sort"
            value={sort}
            onChange={(e) => onSort(e.target.value as StandingSort)}
            className={selectCls}
          >
            {(Object.keys(STANDING_SORT_LABEL) as StandingSort[]).map((k) => (
              <option key={k} value={k}>{STANDING_SORT_LABEL[k]}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="standing-class" className="text-xs text-muted mb-1 block">Class</label>
          <select
            id="standing-class"
            value={classFilter}
            onChange={(e) => onClassFilter(e.target.value)}
            className={selectCls}
          >
            <option value="">All classes</option>
            {classOptions.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
      </div>

      {isLoading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-sm text-muted">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading students…
        </div>
      ) : isError ? (
        <div className="py-6 text-center text-sm">
          <p className="font-medium text-body">Could not load the student list.</p>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="mt-2 text-sm font-medium text-tone-teal app-action disabled:opacity-50"
          >
            Try again
          </button>
        </div>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">No students match this filter.</p>
      ) : (
        <>
          <ul className="divide-y divide-base border-y border-base">
            {paging.visible.map((r) => {
              const st = standingOf(r)
              const owes = r.totalOwed > 0
              return (
                <li key={r.studentId}>
                  <button
                    type="button"
                    onClick={() => onSelect(r.studentId)}
                    className="w-full text-left px-3 py-3 min-h-11 hover:bg-page flex items-start justify-between gap-3"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-body truncate">
                        {r.firstName} {r.lastName}
                      </span>
                      <span className="block text-xs text-muted truncate">
                        {r.registrationNo} &middot; {studentClassLabel(r, 'Unassigned')}
                      </span>
                      {owes && r.oldestDueDate && (
                        <span className="block text-xs text-muted">
                          {st === 'OVERDUE' ? 'Oldest invoice due' : 'Due'} {shortDate(r.oldestDueDate)}
                          {!r.billedThisTerm ? ' · Not billed this term' : ''}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-right">
                      {owes && (
                        <span className="block text-sm font-semibold text-body tabular">{formatMWK(r.totalOwed)}</span>
                      )}
                      {st === 'OVERDUE' && (
                        <StatusText tone="danger">
                          Overdue {r.daysOverdue} {r.daysOverdue === 1 ? 'day' : 'days'}
                        </StatusText>
                      )}
                      {st === 'NOT_YET_DUE' && <StatusText tone="warning">Not yet due</StatusText>}
                      {st === 'NOT_BILLED' && <StatusText tone="info">Not billed this term</StatusText>}
                      {st === 'PAID_UP' && <StatusText tone="success">Fully paid</StatusText>}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          <ListPager paging={paging} />
        </>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// ENTRY POINT — routes staff to Invoice Entry & Allocation, students to
// the dedicated Student Portal Statement screen (this used to be a small
// temporary bridge component pending that screen's build; now replaced
// with the real thing).
// ─────────────────────────────────────────────────────────────────────────

export function InvoicesTab({ academicYear, term }: { academicYear: string; term: number }) {
  const { role } = useAuthStore()
  const isStudent = role === 'student'

  if (isStudent) {
    return <StudentPortalStatementTab academicYear={academicYear} term={term} />
  }
  return <InvoiceEntryAllocation academicYear={academicYear} term={term} />
}

// ─────────────────────────────────────────────────────────────────────────
// INVOICE ENTRY & ALLOCATION — the real work.
// ─────────────────────────────────────────────────────────────────────────

function InvoiceEntryAllocation({ academicYear, term }: { academicYear: string; term: number }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  // [P1-10] With finance.v2.permissions off these are the checks used before.
  const canRecordPayment = finance.offers('payment.record', can('finance.recordPayment'))
  const canGenerateInvoice = finance.offers('invoice.generate', can('finance.generateInvoice'))
  // [P3-04] Pay the open invoice from the student's credit by hand (only with finance.v2.receivables on).
  const canApplyCredit = finance.offers('credit.apply', can('finance.applyCredit'))
  const canBulkGenerate = finance.offers('invoice.bulkGenerate', can('finance.generateInvoice'))

  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(
    searchParams.get('studentId')
  )
  const [studentSearch, setStudentSearch] = useState('')
  // The "Students to bill" list's controls live here, not in the list, so they
  // survive picking a student and pressing Change -- a cashier working down one
  // class's overdue students keeps their place instead of resetting each time.
  const [standingFilter, setStandingFilter] = useState<StandingFilter>('ALL')
  const [standingSort, setStandingSort] = useState<StandingSort>('LONGEST_OVERDUE')
  const [standingClass, setStandingClass] = useState('')

  const [rows, setRows] = useState<Row[]>([])
  const [rowsInitializedFor, setRowsInitializedFor] = useState<string | null>(null)
  const [addLineValue, setAddLineValue] = useState('')

  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodValue>('BANK_TRANSFER')
  const [paymentReference, setPaymentReference] = useState('')
  const [paymentNotes, setPaymentNotes] = useState('')
  // [P3-03] Payment v2 (finance.v2.receivables): the account that received the money, the day it arrived, who paid.
  const receivablesV2 = useReceivablesV2() === true
  const applyCredit = useApplyCredit()
  const [chosenAccountId, setPaymentAccountId] = useState('')
  const [paidOn, setPaidOn] = useState('')
  const [payerName, setPayerName] = useState('')
  const [proof, setProof] = useState<PickedEvidence>(NO_EVIDENCE)
  const [isUploadingProof, setUploadingProof] = useState(false)
  const uploadEvidence = useUploadPaymentEvidence()
  const [duplicatePrompt, setDuplicatePrompt] = useState<string | null>(null)
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false)
  const receivingAccounts = useSelectableAccounts(receivablesV2 ? 'RECEIVE_STUDENT_PAYMENTS' : null, paymentMethod)
  const accountChoices = useMemo(() => receivingAccounts.data ?? [], [receivingAccounts.data])
  // One account for the method: it is chosen for the cashier. Several: they choose. A choice that no longer fits is ignored.
  const paymentAccountId =
    chosenAccountId && accountChoices.some((a) => a.id === chosenAccountId)
      ? chosenAccountId
      : accountChoices.length === 1 && accountChoices[0] ? accountChoices[0].id : ''
  const referenceRequired = receivablesV2 && paymentMethod !== 'CASH'
  const [additionalDiscount, setAdditionalDiscount] = useState('')

  const [overpaymentPrompt, setOverpaymentPrompt] = useState<OverpaymentItem[] | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  // submitLockRef closes the gap between a click and React re-rendering the
  // button as disabled -- a fast double-click / Enter-key repeat could
  // otherwise fire submit() twice and record the same payment twice.
  const submitLockRef = useRef(false)
  const lastSeededStudentRef = useRef<string | null>(null)
  const flowRef = useRef<SubmitFlow | null>(null)

  // ── Data ──
  // useStudents() returns the paginated { students, total, page, pages }
  // shape, not a bare array -- only fetch once the search string is
  // actually meaningful, matching the debounce-free but query-length-gated
  // convention GlobalSearch.tsx already uses elsewhere in this app.
  const { data: searchData, isLoading: searchLoading } = useStudents({
    search: studentSearch,
    status: 'ACTIVE',
  })
  const searchResults = studentSearch.length >= 2 ? (searchData?.students ?? []) : []
  const { data: selectedStudent } = useStudent(selectedStudentId ?? '')
  const {
    data: studentInvoices = [],
    isLoading: invoicesLoading,
    isFetching: invoicesFetching,
  } = useInvoices({ studentId: selectedStudentId ?? undefined, academicYear, term }, !!selectedStudentId)
  const existingInvoice: ApiInvoice | undefined = studentInvoices[0]

  const { data: eligibleFees = [], isLoading: eligibleLoading } = useFeeStructures(
    academicYear,
    selectedStudentId ?? undefined,
    term
  )
  const { data: catalogFees = [] } = useFeeStructures(academicYear, undefined, term)

  const feesById = useMemo(() => {
    const map = new Map<string, ApiFeeStructure>()
    for (const f of [...eligibleFees, ...catalogFees]) map.set(f.id, f)
    return map
  }, [eligibleFees, catalogFees])

  const generateInvoice = useGenerateInvoice()
  const recordPayment = useRecordPayment()
  const addLineItem = useAddInvoiceLineItem()
  const isNewInvoice = !existingInvoice
  const isBusy = generateInvoice.isPending || recordPayment.isPending || addLineItem.isPending || isUploadingProof

  // ── Ledger identity ──
  // [FIXED 2026-10-22] The ledger used to be keyed on `studentId:invoiceId`
  // only. After recording a payment against an EXISTING invoice that key never
  // changed, so (a) it was rebuilt once from the not-yet-refetched, pre-payment
  // invoice and (b) never rebuilt again when the fresh invoice arrived -- the
  // Balance column and Arrears stayed red until a manual refresh, inviting the
  // same payment to be recorded twice. The key now includes a fingerprint of
  // the server numbers the ledger is built from (status, balance, every line's
  // amount and balance), so ANY server-side change re-syncs it automatically.
  const invoiceFingerprint = existingInvoice
    ? [
        existingInvoice.id,
        existingInvoice.status,
        Number(existingInvoice.balance),
        ...existingInvoice.lineItems.map(
          (li) => `${li.id}:${Number(li.amount)}:${Number(li.balance)}`
        ),
      ].join('|')
    : `new:${eligibleFees.map((f) => f.id).join(',')}`
  const initKey = selectedStudent ? `${selectedStudent.id}:${invoiceFingerprint}` : null

  // True while the invoice / fee queries that decide what the ledger shows
  // have not answered yet. Without this the screen briefly behaved as a
  // "new invoice" for a student who already has one (and, with eligible fees
  // still loading, could seed an empty ledger that never filled in).
  const ledgerLoading =
    !!selectedStudentId && (invoicesLoading || (isNewInvoice && eligibleLoading))
  // True whenever what is on screen may not match the server: still loading,
  // a refetch in flight, or the ledger not yet rebuilt from the latest data.
  // Submitting is blocked during this window so nothing can be recorded
  // against stale balances.
  const ledgerSyncing =
    ledgerLoading || invoicesFetching || (!!initKey && initKey !== rowsInitializedFor)

  useEffect(() => {
    if (!selectedStudent || !initKey || ledgerLoading || initKey === rowsInitializedFor) return

    const studentId = selectedStudent.id
    const nextRows: Row[] = existingInvoice
      ? existingInvoice.lineItems.map((li) => {
          const fee = li.feeStructureId ? feesById.get(li.feeStructureId) : undefined
          return {
            key: li.id,
            feeStructureId: li.feeStructureId ?? '',
            lineItemId: li.id,
            feeName: li.feeName,
            code: fee?.code ?? '',
            category: fee?.category ?? 'OTHER',
            mandatory: fee?.mandatory ?? true,
            // Number(...) here is defense-in-depth, not the fix itself --
            // the real fix is server-side (see lib/serialize.ts): these
            // fields are genuine numbers over the wire now. Keeping the
            // wrap costs nothing and guards against any future regression.
            fixedAmount: Number(li.amount),
            balance: Number(li.balance),
            allocation: '',
          }
        })
      : eligibleFees.map((f) => ({
          key: f.id,
          feeStructureId: f.id,
          lineItemId: null,
          feeName: f.name,
          code: f.code,
          category: f.category,
          mandatory: f.mandatory,
          fixedAmount: Number(f.amount),
          balance: Number(f.amount),
          allocation: '',
        }))

    queueMicrotask(() => {
      const sameStudent = lastSeededStudentRef.current === studentId
      lastSeededStudentRef.current = studentId

      setRows((prev) => {
        // A different student gets a clean form. The SAME student only gets
        // fresh server numbers -- what the cashier already typed (e.g. while
        // the overpayment confirmation is open after the invoice was just
        // created) and any not-yet-saved "+ Add a line" rows are kept.
        if (!sameStudent) return nextRows
        const prevByFee = new Map(prev.map((r) => [r.feeStructureId, r]))
        const merged = nextRows.map((r) => ({
          ...r,
          allocation: prevByFee.get(r.feeStructureId)?.allocation ?? '',
        }))
        const unsaved = prev.filter(
          (r) => !r.lineItemId && !merged.some((m) => m.feeStructureId === r.feeStructureId)
        )
        return [...merged, ...unsaved]
      })
      if (!sameStudent) {
        setPaymentAmount('')
        setPaymentReference('')
        setPaymentNotes('')
        setAdditionalDiscount('')
        setSubmitError(null)
        setSuccessMessage(null)
      }
      setRowsInitializedFor(initKey)
    })
  }, [initKey, selectedStudent, existingInvoice, eligibleFees, feesById, rowsInitializedFor, ledgerLoading])

  // ── Live totals — recalculate on every keystroke ──
  const scholarshipPreview = 0 // server computes the real figure at generateInvoice() time; see discountApplied below for the manual portion this screen actually controls
  const manualDiscountValue = Math.max(0, Number(additionalDiscount) || 0)
  const totalFixedFees = round2(rows.reduce((sum, r) => sum + r.fixedAmount, 0))
  const netFeesDue = isNewInvoice
    ? Math.max(0, round2(totalFixedFees - scholarshipPreview - manualDiscountValue))
    : round2(rows.reduce((sum, r) => sum + r.balance, 0))
  // A new invoice's discount is spread proportionally over its lines by the
  // server (computeInvoiceCharges); mirror that so per-line figures match.
  const discountFactor =
    isNewInvoice && totalFixedFees > 0 ? Math.min(1, netFeesDue / totalFixedFees) : 1

  // One derived row per fee line. `owed` is what the line can still absorb;
  // anything allocated beyond it is `excess` -- exactly the per-line rule
  // feeService.recordPayment() applies (applied = min(allocation, balance),
  // the rest becomes advance credit).
  const ledger = rows.map((r) => {
    const alloc = Math.max(0, Number(r.allocation) || 0)
    const owed = isNewInvoice ? round2(r.balance * discountFactor) : r.balance
    return {
      ...r,
      alloc,
      owed,
      applied: Math.min(alloc, owed),
      excess: Math.max(0, round2(alloc - owed)),
      remaining: Math.max(0, round2(owed - alloc)),
    }
  })

  const totalAllocated = round2(ledger.reduce((sum, r) => sum + r.alloc, 0))
  const appliedToFees = round2(ledger.reduce((sum, r) => sum + r.applied, 0))
  const lineExcess = round2(ledger.reduce((sum, r) => sum + r.excess, 0))

  const paymentCommitted = Math.max(0, Number(paymentAmount) || 0)
  const unallocatedCash = Math.max(0, round2(paymentCommitted - totalAllocated))
  const allocationExceedsCommitted = totalAllocated > paymentCommitted + 0.01

  // [FIXED 2026-10-22] Overpayment, live. Money that will NOT reduce the
  // invoice and instead becomes advance credit = cash entered but not
  // allocated to any fee, plus anything allocated beyond a line's own
  // balance. Previously only the first part was visible (as a small grey
  // "Unallocated" figure) while Arrears showed a reassuring 0.00 -- nothing
  // said how much the family was overpaying until the server's 409 popup.
  const overpaymentTotal = round2(lineExcess + unallocatedCash)
  const hasOverpayment = overpaymentTotal > 0.01
  const overpaymentBreakdown = [
    ...ledger
      .filter((r) => r.excess > 0.01)
      .map((r) => ({ key: r.key, label: r.feeName, amount: r.excess })),
    ...(unallocatedCash > 0.01
      ? [{ key: 'unallocated', label: 'Unallocated cash', amount: unallocatedCash }]
      : []),
  ]

  // [FIXED 2026-10-22] Arrears used to be `netFeesDue - totalAllocated`, which
  // counted money allocated BEYOND a line's balance as if it paid another
  // line: Tuition over-allocated by 50,000 hid 50,000 still owed on Levy.
  // Only what each line can really absorb reduces what is owed.
  const arrearsBalance = Math.max(0, round2(netFeesDue - appliedToFees))

  // [FIXED 2026-09-06] The button used to require canRecordPayment
  // unconditionally, even for a brand-new invoice being created with $0
  // payment today -- which needs finance.generateInvoice, not
  // finance.recordPayment. A user with generateInvoice but not
  // recordPayment (or vice versa) saw no button at all with no
  // explanation, which read as broken rather than as a permission
  // boundary. canOperateScreen is the broad "is there anything at all this
  // person could do here" check the button's visibility uses; the actual
  // security boundary is still, correctly, enforced server-side by each
  // route's own requireRole()/permission check regardless of what the
  // frontend shows.
  const canOperateScreen = canGenerateInvoice || canRecordPayment
  const needsAllocation = paymentCommitted > 0 && totalAllocated <= 0
  const hasUnsavedLines = !isNewInvoice && rows.some((r) => !r.lineItemId)
  // [FIXED 2026-10-22] On an existing invoice with nothing typed, the button
  // read "Save Changes" and was enabled although there was nothing to save.
  const hasWorkToSave = isNewInvoice ? rows.length > 0 : paymentCommitted > 0 || hasUnsavedLines
  const canSubmit =
    !!selectedStudent &&
    hasWorkToSave &&
    !allocationExceedsCommitted &&
    !needsAllocation &&
    !isBusy &&
    !ledgerSyncing &&
    canOperateScreen

  function resetForm() {
    setRows([])
    setPaymentAmount('')
    setPaymentReference('')
    setPaymentNotes('')
    setPaidOn('')
    setPayerName('')
    setDuplicatePrompt(null)
    setDuplicateConfirmed(false)
    setAdditionalDiscount('')
    setSubmitError(null)
    setSuccessMessage(null)
    setOverpaymentPrompt(null)
    setRowsInitializedFor(null)
    lastSeededStudentRef.current = null
    flowRef.current = null
  }

  function selectStudent(id: string) {
    resetForm()
    setSelectedStudentId(id)
    setStudentSearch('')
  }

  function changeStudent() {
    resetForm()
    setSelectedStudentId(null)
    router.replace('/finances?tab=invoices')
  }

  function updateAllocation(key: string, value: string) {
    setSuccessMessage(null)
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, allocation: value } : r)))
  }

  function removeRow(key: string) {
    setRows((prev) => prev.filter((r) => r.key !== key))
  }

  function addLine() {
    if (!addLineValue) return
    const fee = feesById.get(addLineValue)
    if (!fee || rows.some((r) => r.feeStructureId === fee.id)) return
    setRows((prev) => [
      ...prev,
      {
        key: fee.id,
        feeStructureId: fee.id,
        lineItemId: null,
        feeName: fee.name,
        code: fee.code,
        category: fee.category,
        mandatory: fee.mandatory,
        fixedAmount: Number(fee.amount),
        balance: Number(fee.amount),
        allocation: '',
      },
    ])
    setAddLineValue('')
  }

  // [FIXED 2026-10-22] The running `pool` used to be mutated INSIDE the
  // setRows updater. React may call an updater twice (StrictMode in dev,
  // concurrent re-runs), and the second call started with an already-drained
  // pool -- leaving every allocation blank. The distribution is now computed
  // once, from the rendered ledger, and the finished result is set.
  function autoDistribute() {
    let pool = paymentCommitted
    setSuccessMessage(null)
    setRows(
      rows.map((r, i) => {
        if (pool <= 0) return { ...r, allocation: '' }
        const take = Math.min(ledger[i]?.owed ?? r.balance, pool)
        pool = round2(pool - take)
        return { ...r, allocation: take > 0 ? String(take) : '' }
      })
    )
  }

  async function submit(confirmOverpayment = false, confirmPossibleDuplicate = false) {
    if (!selectedStudent || submitLockRef.current) return
    submitLockRef.current = true
    setSubmitError(null)
    setSuccessMessage(null)

    const studentId = selectedStudent.id
    const studentName = `${selectedStudent.firstName} ${selectedStudent.lastName}`
    const amount = paymentCommitted // snapshot -- the inputs are locked while saving, but be explicit

    try {
      // Continue a half-finished attempt for this student (invoice already
      // created, overpayment awaiting confirmation) rather than starting over.
      const resumed = flowRef.current?.studentId === studentId ? flowRef.current : null
      let invoiceId = existingInvoice?.id ?? resumed?.invoiceId
      const createdNow = !invoiceId
      const lineItemIdByFee = resumed?.lineItemIdByFee ?? new Map<string, string>()
      for (const li of existingInvoice?.lineItems ?? []) {
        lineItemIdByFee.set(li.feeStructureId ?? '', li.id)
      }
      const remember = (id: string) => {
        flowRef.current = { studentId, invoiceId: id, lineItemIdByFee }
      }

      if (!invoiceId) {
        const created = await generateInvoice.mutateAsync({
          studentId,
          academicYear,
          term,
          feeStructureIds: rows.map((r) => r.feeStructureId),
          manualDiscount: manualDiscountValue > 0 ? manualDiscountValue : undefined,
        })
        invoiceId = created.id
        for (const li of created.lineItems) lineItemIdByFee.set(li.feeStructureId ?? '', li.id)
        remember(invoiceId)
      } else {
        for (const r of rows) {
          // Already on the invoice (or added by an earlier attempt) -- never add twice.
          if (r.lineItemId || lineItemIdByFee.has(r.feeStructureId)) continue
          const updated = await addLineItem.mutateAsync({
            invoiceId,
            feeStructureId: r.feeStructureId,
          })
          const newLi = updated.lineItems.find((li) => li.feeStructureId === r.feeStructureId)
          if (newLi) lineItemIdByFee.set(r.feeStructureId, newLi.id)
          remember(invoiceId)
        }
      }

      // Defensive, and also what lets TypeScript narrow invoiceId to a
      // definite string below -- it was assigned inside the `if
      // (!invoiceId)` branch above, and this guard removes any ambiguity
      // about that narrowing surviving the merge point after the if/else.
      if (!invoiceId)
        throw new Error('Could not resolve an invoice to record this payment against.')

      if (amount > 0) {
        const allocations = rows
          .map((r) => ({
            lineItemId: lineItemIdByFee.get(r.feeStructureId) ?? '',
            amount: Number(r.allocation) || 0,
          }))
          .filter((a) => a.lineItemId && a.amount > 0)
        if (allocations.length === 0) {
          throw new Error('Allocate this payment to at least one fee before recording it.')
        }

        if (receivablesV2) {
          if (!paymentAccountId) throw new Error('Choose the account that received the money.')
          if (referenceRequired && !paymentReference.trim()) {
            throw new Error('Enter the reference of this payment (slip number or transaction ID).')
          }
          let evidence: Array<{ fileId: string; kind: PickedEvidence['kind'] }> | undefined
          if (proof.file) {
            setUploadingProof(true)
            try {
              evidence = [{ fileId: await uploadEvidence(proof.file), kind: proof.kind }]
            } finally {
              setUploadingProof(false)
            }
          }
          await recordPayment.mutateAsync({
            evidence,
            invoiceId,
            amount,
            method: paymentMethod,
            financialAccountId: paymentAccountId,
            reference: paymentReference.trim() || undefined,
            paidAt: paidOn || undefined,
            payerName: payerName.trim() || undefined,
            notes: paymentNotes.trim() || undefined,
            allocations,
            confirmOverpayment,
            confirmPossibleDuplicate: confirmPossibleDuplicate || duplicateConfirmed,
          })
        } else {
          await recordPayment.mutateAsync({
            invoiceId,
            amount,
            method: paymentMethod,
            reference: paymentReference.trim() || undefined,
            notes: paymentNotes.trim() || undefined,
            allocations,
            confirmOverpayment,
          })
        }
      }

      // Credit actually created: only ever non-zero on the confirmed
      // resubmission, and taken from the server's own breakdown when we have it.
      const promptTotal = round2((overpaymentPrompt ?? []).reduce((sum, i) => sum + i.excess, 0))
      const creditSaved = confirmOverpayment ? (promptTotal > 0 ? promptTotal : overpaymentTotal) : 0

      // Clear everything that described THIS payment, right now, instead of
      // relying on a re-seed: an overpayment on an already-PAID invoice leaves
      // every line balance unchanged, so nothing else would clear the form --
      // and a form still holding the old amount is how a payment gets
      // recorded twice.
      flowRef.current = null
      setOverpaymentPrompt(null)
      setDuplicatePrompt(null)
      setDuplicateConfirmed(false)
      setPaymentAmount('')
      setPaymentReference('')
      setPaymentNotes('')
      setPaidOn('')
      setPayerName('')
      setProof(NO_EVIDENCE)
      setAdditionalDiscount('')
      setRows((prev) => prev.map((r) => ({ ...r, allocation: '' })))
      setSuccessMessage(
        amount > 0
          ? `Payment of ${formatMWK(amount)} recorded for ${studentName}.${
              creditSaved > 0
                ? ` ${formatMWK(creditSaved)} was saved as advance credit for their next invoice.`
                : ''
            }`
          : createdNow
            ? `Invoice created for ${studentName}.`
            : `Fee lines added to the invoice for ${studentName}.`
      )
    } catch (err) {
      const details =
        err instanceof ApiError && err.status === 409 && err.details && typeof err.details === 'object'
          ? (err.details as { overpayments?: unknown; code?: string; details?: { overpayments?: unknown } })
          : null
      // The old path answers { overpayments }; the v2 path answers { code, details: { overpayments } }.
      const overpayments = details?.overpayments ?? details?.details?.overpayments
      if (details && Array.isArray(overpayments)) {
        setOverpaymentPrompt(overpayments as OverpaymentItem[])
      } else if (details?.code === 'POSSIBLE_DUPLICATE' && err instanceof Error) {
        setDuplicatePrompt(err.message)
      } else {
        setSubmitError(err instanceof Error ? err.message : 'Something went wrong recording this.')
      }
    } finally {
      submitLockRef.current = false
    }
  }

  const todayLabel = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
  const addLineOptions = catalogFees.filter((f) => !rows.some((r) => r.feeStructureId === f.id))
  // Real prefix, masked sequence -- honest about what's actually knowable
  // before save (the format) vs. not (which number in the sequence).
  const pendingInvoiceNumber = `INV-${academicYear.slice(0, 4)}-\u2022\u2022\u2022\u2022`

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="font-heading font-semibold text-body">Invoice entry and allocation</h2>
          <p className="text-xs text-muted mt-0.5">
            Bill a student and record a payment in one step.
          </p>
        </div>
        {canBulkGenerate && (
          <button
            type="button"
            onClick={() => router.push('/finances?tab=bulkInvoiceGenerator')}
            className="inline-flex items-center gap-1.5 border border-base rounded-lg px-3.5 py-2 text-sm font-medium text-body hover:bg-page min-h-11"
          >
            <Boxes className="w-4 h-4" /> Bulk invoice generator
          </button>
        )}
      </div>

      {/* ONE consolidated card, well-spaced internal sections separated by
          a single hairline each -- not a stack of separately-bordered
          cards with gaps between them. */}
      <div className="divide-y divide-base">
        {/* Bill To */}
        <div className="p-4 sm:p-6">
          <label className="text-xs text-muted mb-1.5 block font-semibold ">
            Bill to (select student)
          </label>
          {!selectedStudent ? (
            <>
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
                <input
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="Search by name or number…"
                  className="w-full border border-base rounded-lg pl-9 pr-3 py-2.5 text-sm bg-page min-h-11"
                />
                {studentSearch.length >= 2 && (
                  <div className="absolute z-10 mt-1 w-full bg-surface border border-base rounded-lg shadow-lg max-h-64 overflow-y-auto">
                    {searchLoading ? (
                      <div className="p-3 flex items-center gap-2 text-sm text-muted">
                        <Loader2 className="w-4 h-4 animate-spin" /> Searching…
                      </div>
                    ) : searchResults.length === 0 ? (
                      <p className="p-3 text-sm text-muted">No students found.</p>
                    ) : (
                      searchResults.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => selectStudent(s.id)}
                          className="w-full text-left px-3 py-2.5 hover:bg-page border-b border-base last:border-0"
                        >
                          <p className="text-sm font-medium text-body">
                            {s.firstName} {s.lastName}
                          </p>
                          <p className="text-xs text-muted">
                            {s.registrationNo} &middot; {studentClassLabel(s, 'Unassigned')}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
              {/* Hidden as soon as a pick is made (the chosen student is still
                  loading for a moment), so the click visibly does something. */}
              {!selectedStudentId && (
                <StudentBillingList
                  academicYear={academicYear}
                  term={term}
                  filter={standingFilter}
                  sort={standingSort}
                  classFilter={standingClass}
                  onFilter={setStandingFilter}
                  onSort={setStandingSort}
                  onClassFilter={setStandingClass}
                  onSelect={selectStudent}
                />
              )}
            </>
          ) : (
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <p className="font-medium text-body">
                  Currently: {selectedStudent.firstName} {selectedStudent.lastName}
                  <span className="text-muted font-normal">
                    {' '}
                    ({selectedStudent.registrationNo} &middot;{' '}
                    {studentClassLabel(selectedStudent, 'Unassigned')})
                  </span>
                </p>
                <p className="text-xs text-muted">
                  Guardian: {selectedStudent.guardianName}
                  {selectedStudent.guardianPhone ? ` · ${selectedStudent.guardianPhone}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-4">
                {receivablesV2 && existingInvoice && (
                  <StatementDownloadButton
                    studentId={selectedStudent.id} academicYear={academicYear} term={term}
                    className="text-sm font-medium text-tone-teal app-action disabled:opacity-40"
                  />
                )}
                <button
                  type="button"
                  onClick={changeStudent}
                  className="text-sm font-medium text-tone-teal app-action"
                >
                  Change
                </button>
              </div>
            </div>
          )}
        </div>

        {selectedStudent && (
          <>
            {/* Invoice meta */}
            <div className="p-4 sm:p-6 space-y-3">
              <div className="grid sm:grid-cols-3 gap-4">
                <MetaField
                  label="Invoice number"
                  value={existingInvoice ? existingInvoice.invoiceNumber : pendingInvoiceNumber}
                  caption={existingInvoice ? undefined : 'Assigned automatically when you save'}
                  mono
                />
                <MetaField label="Invoice date" value={todayLabel} />
                <MetaField label="Academic year / term" value={`${academicYear} · Term ${term}`} />
              </div>
              {existingInvoice && (
                <div className="flex items-center gap-2 text-sm">
                  <StatusText tone={statusTone(shownInvoiceStatus(existingInvoice))}>{statusWord(shownInvoiceStatus(existingInvoice))}</StatusText>
                  <span className="text-muted">
                    Current balance:{' '}
                    <strong className="text-body tabular">
                      {formatMWK(existingInvoice.balance)}
                    </strong>
                  </span>
                </div>
              )}
              {/* [P3-01] When the fees become revenue. Hidden for an invoice raised before the accrual posting existed. */}
              {existingInvoice && existingInvoice.recognitionStatus && existingInvoice.recognitionStatus !== 'NOT_POSTED' && (
                <p className="text-xs text-muted" data-testid="invoice-recognition">
                  {existingInvoice.recognitionStatus === 'DEFERRED' && existingInvoice.recognitionDate
                    ? `Fee income is held as deferred income until ${new Date(existingInvoice.recognitionDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}, when the term starts.`
                    : 'Fee income recognised.'}
                  {existingInvoice.creditApplied ? ` Credit used from the student's account: ${formatMWK(existingInvoice.creditApplied)}.` : ''}
                </p>
              )}
              {receivablesV2 && canApplyCredit && existingInvoice && Number(existingInvoice.balance) > 0 && selectedStudent && (
                <ApplyCreditRow
                  studentId={selectedStudent.id}
                  invoiceId={existingInvoice.id}
                  balance={Number(existingInvoice.balance)}
                  isPending={applyCredit.isPending}
                  onApply={(amount) => applyCredit.mutate({ invoiceId: existingInvoice.id, amount })}
                />
              )}
            </div>

            {/* Payment Committed & Remittance Particulars */}
            <div className="p-4 sm:p-6 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="font-heading text-sm font-semibold text-body">
                  Payment committed and remittance particulars
                </h3>
                <button
                  type="button"
                  onClick={autoDistribute}
                  disabled={paymentCommitted <= 0 || isBusy}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-tone-teal app-action disabled:opacity-40 disabled:no-underline"
                >
                  <Wand2 className="w-3.5 h-3.5" /> Auto-Distribute Payment
                </button>
              </div>
              <div className="grid sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="pay-amount" className="text-xs text-muted mb-1 block">
                    Amount of payment being paid (MWK)
                  </label>
                  <input
                    id="pay-amount"
                    type="number"
                    min="0"
                    value={paymentAmount}
                    onChange={(e) => {
                      setSuccessMessage(null)
                      setPaymentAmount(e.target.value)
                    }}
                    disabled={isBusy}
                    className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 tabular disabled:opacity-60"
                  />
                </div>
                <div>
                  <label htmlFor="pay-method" className="text-xs text-muted mb-1 block">
                    Mode of payment
                  </label>
                  <select
                    id="pay-method"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethodValue)}
                    disabled={isBusy}
                    className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 disabled:opacity-60"
                  >
                    {PAYMENT_METHOD_OPTIONS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pay-ref" className="text-xs text-muted mb-1 block">
                    Payment reference{' '}
                    <span className="text-muted">
                      {referenceRequired ? '(slip number or transaction ID)' : '(optional)'}
                    </span>
                  </label>
                  <input
                    id="pay-ref"
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                    disabled={isBusy}
                    required={referenceRequired}
                    className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 disabled:opacity-60"
                  />
                </div>
              </div>
              {receivablesV2 && (
                <div className="grid sm:grid-cols-3 gap-4" data-testid="payment-v2-fields">
                  <div>
                    <label htmlFor="pay-account" className="text-xs text-muted mb-1 block">
                      Receiving account
                    </label>
                    <select
                      id="pay-account"
                      value={paymentAccountId}
                      onChange={(e) => setPaymentAccountId(e.target.value)}
                      disabled={isBusy || receivingAccounts.isLoading}
                      className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 disabled:opacity-60"
                    >
                      <option value="">
                        {receivingAccounts.isLoading ? 'Loading accounts…' : accountChoices.length === 0 ? 'No account takes this method' : 'Choose an account'}
                      </option>
                      {accountChoices.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.displayName}
                          {a.accountNumberMasked ? ` ${a.accountNumberMasked}` : ''}
                        </option>
                      ))}
                    </select>
                    {!receivingAccounts.isLoading && accountChoices.length === 0 && (
                      <p className="text-xs text-tone-coral mt-1">
                        Add or activate a payment account for this method under Settings → Finance → Payment accounts.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="pay-paid-on" className="text-xs text-muted mb-1 block">
                      Paid on <span className="text-muted">(the day the money arrived)</span>
                    </label>
                    <input
                      id="pay-paid-on"
                      type="date"
                      value={paidOn}
                      max={new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Blantyre' })}
                      onChange={(e) => setPaidOn(e.target.value)}
                      disabled={isBusy}
                      className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 disabled:opacity-60"
                    />
                    <p className="text-xs text-muted mt-1">Left empty, today.</p>
                  </div>
                  <div>
                    <label htmlFor="pay-payer" className="text-xs text-muted mb-1 block">
                      Paid by <span className="text-muted">(optional)</span>
                    </label>
                    <input
                      id="pay-payer"
                      value={payerName}
                      onChange={(e) => setPayerName(e.target.value)}
                      disabled={isBusy}
                      maxLength={120}
                      className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 disabled:opacity-60"
                    />
                  </div>
                </div>
              )}
              {receivablesV2 && <EvidencePicker value={proof} onChange={setProof} />}
              {duplicatePrompt && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/20 px-3.5 py-3 space-y-2"
                >
                  <p className="flex items-start gap-1.5 text-sm text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    {duplicatePrompt}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setDuplicateConfirmed(true)
                        setDuplicatePrompt(null)
                        void submit(false, true)
                      }}
                      className="text-xs font-semibold text-tone-teal app-action disabled:opacity-40"
                    >
                      Record it anyway
                    </button>
                    <button
                      type="button"
                      onClick={() => setDuplicatePrompt(null)}
                      className="text-xs font-semibold text-muted app-action"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label htmlFor="pay-notes" className="text-xs text-muted mb-1 block">
                  Notes / remarks <span className="text-muted">(optional)</span>
                </label>
                <textarea
                  id="pay-notes"
                  value={paymentNotes}
                  onChange={(e) => setPaymentNotes(e.target.value)}
                  disabled={isBusy}
                  rows={2}
                  placeholder="Add any specific notes, payment terms, or receipt remarks here…"
                  className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page resize-none"
                />
              </div>
              <p className="text-xs text-muted">
                Committed: <strong className="text-body">{formatMWK(paymentCommitted)}</strong>
                {' · '}Allocated: <strong className="text-body">{formatMWK(totalAllocated)}</strong>
                {' · '}Unallocated:{' '}
                <strong className="text-body">{formatMWK(unallocatedCash)}</strong>
              </p>
              {hasOverpayment && !allocationExceedsCommitted && (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/20 px-3.5 py-3 space-y-1.5"
                >
                  <p className="flex items-center justify-between gap-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Overpayment
                    </span>
                    <span className="tabular">{formatMWK(overpaymentTotal)}</span>
                  </p>
                  <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                    {arrearsBalance <= 0
                      ? 'The fees on this invoice will be fully settled. '
                      : 'This is more than the fee lines below can absorb. '}
                    The extra {formatMWK(overpaymentTotal)} will be saved as an advance credit and
                    applied automatically to this student&rsquo;s next invoice. You will be asked to
                    confirm when you save.
                  </p>
                  {overpaymentBreakdown.length > 0 && (
                    <ul className="text-xs text-amber-800/90 dark:text-amber-300/90 space-y-0.5">
                      {overpaymentBreakdown.map((b) => (
                        <li key={b.key} className="flex items-center justify-between gap-3">
                          <span>{b.label}</span>
                          <span className="tabular font-medium">+{formatMWK(b.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {unallocatedCash > 0.01 && arrearsBalance > 0 && (
                    <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                      Fees are still owed &mdash; use Auto-Distribute or allocate this cash to them
                      to avoid creating credit.
                    </p>
                  )}
                </div>
              )}
              {allocationExceedsCommitted && (
                <p className="text-tone-coral text-sm flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Allocated amount exceeds the payment being made. Reduce an allocation or increase
                  the payment above.
                </p>
              )}
            </div>

            {/* Fee Line Items Ledger */}
            <div className="p-4 sm:p-6 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-heading text-sm font-semibold text-body">
                  Fee line items ledger ({rows.length})
                </h3>
                {ledgerSyncing && (
                  <span
                    role="status"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 text-xs text-muted"
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Updating balances…
                  </span>
                )}
              </div>
              {ledgerLoading && rows.length === 0 ? (
                <div className="h-24 rounded-lg bg-page animate-pulse" />
              ) : (
                <div
                  aria-busy={ledgerSyncing}
                  className={`border border-base rounded-lg overflow-hidden transition-opacity ${
                    ledgerSyncing ? 'opacity-60' : ''
                  }`}
                >
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm min-w-140">
                      <thead>
                        <tr className="border-b border-base bg-page">
                          <th className="text-left px-4 py-2.5 font-heading text-xs text-muted font-semibold">
                            Fee (sourced from Settings)
                          </th>
                          <th className="text-right px-4 py-2.5 font-heading text-xs text-muted font-semibold">
                            Fixed amount
                          </th>
                          <th className="text-right px-4 py-2.5 font-heading text-xs text-muted font-semibold">
                            Allocated
                          </th>
                          <th className="text-right px-4 py-2.5 font-heading text-xs text-muted font-semibold">
                            Balance
                          </th>
                          <th className="px-2 py-2.5"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-4 py-8 text-center text-sm text-muted">
                              No fee lines yet: add one below.
                            </td>
                          </tr>
                        ) : (
                          ledger.map((row) => {
                            const overBalance = row.excess > 0.01
                            return (
                              <tr key={row.key} className="border-b border-base last:border-0">
                                <td className="px-4 py-2.5">
                                  <p className="font-medium text-body">{row.feeName}</p>
                                  <p className="text-xs text-muted">
                                    {row.code && <span className="font-mono">{row.code}</span>}
                                    {row.code && ' · '}
                                    {FEE_CATEGORY_LABELS[
                                      row.category as keyof typeof FEE_CATEGORY_LABELS
                                    ] ?? row.category}
                                    {!row.mandatory && ' · Enrolled add-on'}
                                  </p>
                                </td>
                                <td className="px-4 py-2.5 text-right tabular">
                                  {formatMWK(row.fixedAmount)}
                                </td>
                                <td className="px-4 py-2.5">
                                  <input
                                    type="number"
                                    min="0"
                                    value={row.allocation}
                                    onChange={(e) => updateAllocation(row.key, e.target.value)}
                                    disabled={isBusy}
                                    placeholder="0"
                                    className={`w-28 border rounded-lg px-2 py-1.5 text-sm bg-page tabular text-right ml-auto block min-h-11 disabled:opacity-60 ${
                                      overBalance
                                        ? 'border-amber-400 dark:border-amber-600'
                                        : 'border-base'
                                    }`}
                                  />
                                  {overBalance && (
                                    <p className="text-xs text-amber-600 dark:text-amber-400 text-right mt-0.5">
                                      +{formatMWK(row.excess)} over balance: becomes credit
                                    </p>
                                  )}
                                </td>
                                <td className="px-4 py-2.5 text-right tabular font-semibold">
                                  {formatMWK(row.remaining)}
                                </td>
                                <td className="px-2 py-2.5 text-center">
                                  {!row.lineItemId && (
                                    <button
                                      type="button"
                                      onClick={() => removeRow(row.key)}
                                      className="p-1 rounded hover:bg-page text-muted hover:text-tone-coral"
                                      aria-label={`Remove ${row.feeName}`}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            )
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="p-3 border-t border-base flex items-center gap-2 flex-wrap bg-page/40">
                    <select
                      value={addLineValue}
                      onChange={(e) => setAddLineValue(e.target.value)}
                      disabled={isBusy}
                      className="flex-1 min-w-11 border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11 disabled:opacity-60"
                    >
                      <option value="">+ Add a line…</option>
                      {addLineOptions.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name} - {formatMWK(f.amount)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={addLine}
                      disabled={!addLineValue || isBusy}
                      className="inline-flex items-center gap-1.5 border border-base rounded-lg px-3 py-2 text-sm font-medium text-body hover:bg-surface disabled:opacity-40 min-h-11"
                    >
                      <Plus className="w-4 h-4" /> Add line
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Totals */}
            <div className="p-4 sm:p-6 bg-page/40 space-y-1.5 text-sm">
              <TotalRow label="Total fixed fees" value={formatMWK(totalFixedFees)} />
              {isNewInvoice && (
                <div className="flex items-center justify-between py-0.5">
                  <label htmlFor="discount" className="text-muted">
                    Additional discount (MWK)
                  </label>
                  <input
                    id="discount"
                    type="number"
                    min="0"
                    value={additionalDiscount}
                    onChange={(e) => setAdditionalDiscount(e.target.value)}
                    disabled={isBusy}
                    className="w-32 border border-base rounded-lg px-2 py-1 text-sm bg-page tabular text-right min-h-9 disabled:opacity-60"
                  />
                </div>
              )}
              <TotalRow label="Net total fees due" value={formatMWK(netFeesDue)} />
              <TotalRow label="Total payment committed" value={formatMWK(paymentCommitted)} />
              <TotalRow label="Total payment allocated" value={formatMWK(totalAllocated)} />
              {paymentCommitted > 0 && (
                <TotalRow label="Applied to fees" value={formatMWK(appliedToFees)} />
              )}
              {hasOverpayment && (
                <TotalRow
                  label="Overpayment → advance credit"
                  value={`+${formatMWK(overpaymentTotal)}`}
                  tone="warn"
                />
              )}
              <div className="border-t border-base pt-2 mt-1 flex items-center justify-between">
                <span className="font-heading font-semibold text-body">Arrears / balance due</span>
                <span
                  className={`font-heading font-bold text-lg tabular ${arrearsBalance > 0 ? 'text-tone-coral' : 'text-emerald-600 dark:text-emerald-400'}`}
                >
                  {formatMWK(arrearsBalance)}
                </span>
              </div>
              {hasOverpayment && arrearsBalance <= 0 && (
                <p className="text-xs text-right text-amber-700 dark:text-amber-400">
                  Fully settled &mdash; with {formatMWK(overpaymentTotal)} overpaid, carried
                  forward as credit
                </p>
              )}
            </div>

            {/* Submit */}
            <div className="p-4 sm:p-6 space-y-3">
              {submitError && (
                <p className="text-tone-coral text-sm flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" /> {submitError}
                </p>
              )}
              {needsAllocation && !allocationExceedsCommitted && (
                <p className="text-sm text-muted flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
                  Allocate this payment to at least one fee. Or use Auto-Distribute.
                </p>
              )}
              {successMessage && (
                <p
                  role="status"
                  aria-live="polite"
                  className="text-emerald-600 dark:text-emerald-400 text-sm flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" /> {successMessage}
                </p>
              )}
              {canOperateScreen ? (
                <button
                  type="button"
                  onClick={() => submit(false)}
                  disabled={!canSubmit}
                  className="inline-flex items-center gap-2 bg-brand-deep text-white rounded-lg px-5 py-2.5 text-sm font-semibold disabled:opacity-50 min-h-11"
                >
                  {isBusy || ledgerSyncing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ArrowRight className="w-4 h-4" />
                  )}
                  {isBusy
                    ? 'Saving…'
                    : ledgerSyncing
                      ? 'Updating balances…'
                      : existingInvoice
                        ? paymentCommitted > 0
                          ? 'Record Payment'
                          : 'Save Changes'
                        : paymentCommitted > 0
                          ? 'Save Invoice & Record Payment'
                          : 'Save Invoice'}
                </button>
              ) : (
                // [FIXED 2026-09-06] Was a silently-missing button with no
                // explanation whenever the signed-in role lacked
                // finance.generateInvoice AND finance.recordPayment (e.g.
                // 'admin' -- see permissions.ts: admin is deliberately
                // scoped to system administration, not day-to-day business
                // operations like recording payments; that's reserved for
                // the 'finance' role). Silently hiding the button looked
                // like a bug; this makes the boundary explicit instead.
                <p className="text-sm text-muted flex items-center gap-1.5 app-tint rounded-lg px-3 py-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
                  Your role doesn&rsquo;t have permission to generate invoices or record payments.
                  Ask a Finance user to complete this transaction.
                </p>
              )}
            </div>
          </>
        )}
      </div>

      {/* Transaction notes sit directly under the Save / Record Payment
          button, ahead of the payment history. */}
      {existingInvoice && (
        <div className="space-y-4">
          <InvoiceNotes invoiceId={existingInvoice.id} />
        </div>
      )}

      {/* Finance: the selected student's complete fee payment history (all
          terms and years), not just this term's invoice. */}
      {selectedStudent && <StudentPaymentHistory studentId={selectedStudent.id} />}

      {overpaymentPrompt && (
        <OverpaymentConfirmModal
          items={overpaymentPrompt}
          isPending={isBusy}
          onCancel={() => setOverpaymentPrompt(null)}
          onConfirm={() => submit(true)}
        />
      )}
    </div>
  )
}

/** [P3-04] "Use the student's credit on this invoice": shown only when the student has credit to use. */
function ApplyCreditRow({
  studentId, invoiceId, balance, isPending, onApply,
}: {
  studentId: string
  invoiceId: string
  balance: number
  isPending: boolean
  onApply: (amount?: number) => void
}) {
  const { data: credits = [] } = useStudentCredits(studentId)
  const available = credits.reduce((sum, c) => sum + Number(c.amount), 0)
  if (available <= 0) return null
  const usable = Math.min(available, balance)
  return (
    <div className="flex items-center gap-3 flex-wrap text-sm" data-testid={`apply-credit-${invoiceId}`}>
      <span className="text-muted">
        Credit on the account: <strong className="text-body tabular">{formatMWK(available)}</strong>
      </span>
      <button
        type="button"
        disabled={isPending}
        onClick={() => onApply()}
        className="text-xs font-semibold text-tone-teal app-action disabled:opacity-40"
      >
        {isPending ? 'Applying…' : `Use ${formatMWK(usable)} of it on this invoice`}
      </button>
    </div>
  )
}

/** [P3-06] A small inline form for asking to reverse, void or reduce something. The decision is made in Approvals. */
/** [P3-F1, I-140] A payment reversal, with the choice to pay the money back to the payer once it is approved. */
function ReversalRequestForm({
  title, isPending, onSubmit, onCancel, canAttach,
}: {
  title: string
  isPending: boolean
  onSubmit: (reason: string, refund: { method: string; financialAccountId: string } | null, proof: PickedEvidence) => void
  onCancel: () => void
  canAttach: boolean
}) {
  const [proof, setProof] = useState<PickedEvidence>(NO_EVIDENCE)
  const [payBack, setPayBack] = useState(false)
  const [method, setMethod] = useState('BANK_TRANSFER')
  const [accountId, setAccountId] = useState('')
  const accounts = useSelectableAccounts(payBack ? 'REFUNDS' : null, method)
  const options = accounts.data ?? []
  const chosen = options.find((a) => a.id === accountId)?.id ?? options[0]?.id ?? ''
  return (
    <RequestForm
      title={title}
      submitLabel="Send for approval"
      isPending={isPending}
      onCancel={onCancel}
      extraValid={!payBack || !!chosen}
      onSubmit={(reason) => onSubmit(reason, payBack && chosen ? { method, financialAccountId: chosen } : null, proof)}
    >
      {canAttach && <EvidencePicker value={proof} onChange={setProof} label="Supporting file (optional)" />}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={payBack} onChange={(e) => setPayBack(e.target.checked)} />
        <span className="text-body">Also pay the money back to the payer</span>
      </label>
      {payBack && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-muted">Pay back by</span>
            <select
              value={method}
              onChange={(e) => { setMethod(e.target.value); setAccountId('') }}
              className="mt-1 w-full border border-base rounded-lg px-2 py-1.5 bg-surface text-body"
            >
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank transfer</option>
              <option value="CHEQUE">Cheque</option>
              <option value="AIRTEL_MONEY">Airtel Money</option>
              <option value="TNM_MPAMBA">TNM Mpamba</option>
            </select>
          </label>
          <label className="block">
            <span className="text-muted">From account</span>
            <select
              value={chosen}
              onChange={(e) => setAccountId(e.target.value)}
              className="mt-1 w-full border border-base rounded-lg px-2 py-1.5 bg-surface text-body"
            >
              {options.length === 0 && <option value="">No account can pay this way</option>}
              {options.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
            </select>
          </label>
          <p className="col-span-2 text-muted">
            After approval the refund is created already approved. Someone other than the approver pays it under Credits &amp; refunds.
          </p>
        </div>
      )}
    </RequestForm>
  )
}

function RequestForm({
  title, submitLabel, isPending, onSubmit, onCancel, children, extraValid = true,
}: {
  title: string
  submitLabel: string
  isPending: boolean
  onSubmit: (reason: string) => void
  onCancel: () => void
  children?: React.ReactNode
  extraValid?: boolean
}) {
  const [reason, setReason] = useState('')
  const valid = reason.trim().length >= 5 && extraValid
  return (
    <div className="mt-2 rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="request-form">
      <p className="font-semibold text-body">{title}</p>
      {children}
      <label className="block">
        <span className="text-muted">Reason (at least 5 characters)</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={2}
          className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
        />
      </label>
      <p className="text-muted">A High Rank approver other than you decides this in Approvals.</p>
      <div className="flex gap-3">
        <button
          type="button"
          disabled={!valid || isPending}
          onClick={() => onSubmit(reason.trim())}
          className="font-semibold text-tone-teal app-action disabled:opacity-40"
        >
          {isPending ? 'Sending…' : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="text-muted app-action">Cancel</button>
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// FEE PAYMENT HISTORY — finance staff: every payment a student has made, across
// all terms and years, with the invoice it settled, which fee lines it paid,
// who recorded it and a link to its receipt. Replaces the old "Payments &
// Receipts" list, which only showed the current term's invoice. Data comes from
// the existing GET /finances/balance/:studentId (academicYear=all).
// ─────────────────────────────────────────────────────────────────────────

function StudentPaymentHistory({ studentId }: { studentId: string }) {
  const canViewReceipt = useFinanceAccess().offers('receipt.view', true)
  const { data, isLoading, isError } = useStudentBalance(studentId, 'all')
  const { data: credits = [] } = useStudentCredits(studentId)
  const fetchReceipt = useFetchReceipt()
  const [yearFilter, setYearFilter] = useState('all')
  // [P3-06] Reversal, void and credit note requests (only with finance.v2.receivables on).
  const receivablesV2 = useReceivablesV2() === true
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  const canRequestReversal = receivablesV2 && finance.offers('paymentReversal.request', can('finance.reversePayment'))
  const canRequestAdjustment = receivablesV2 && finance.offers('invoiceAdjustment.request', can('finance.voidInvoice'))
  const requestReversal = useRequestPaymentReversal()
  const uploadEvidence = useUploadPaymentEvidence()
  const [isUploadingProof, setUploadingProof] = useState(false)
  const canViewFiles = receivablesV2 && finance.offers('paymentEvidence.view', can('finance.viewPayments'))
  const canAttachProof = finance.offers('payment.record', can('finance.recordPayment'))
  const [filesFor, setFilesFor] = useState<{ id: string; label: string } | null>(null)

  async function requestPaymentReversal(
    paymentId: string, reason: string, refund: { method: string; financialAccountId: string } | null, proof: PickedEvidence,
  ) {
    let evidence: Array<{ fileId: string; kind: string }> | undefined
    if (proof.file) {
      setUploadingProof(true)
      try {
        evidence = [{ fileId: await uploadEvidence(proof.file), kind: proof.kind }]
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not upload the file.')
        return
      } finally {
        setUploadingProof(false)
      }
    }
    requestReversal.mutate({ paymentId, reason, refund, evidence }, { onSuccess: () => setOpen(null) })
  }
  const requestVoid = useRequestInvoiceVoid()
  const requestCreditNote = useRequestCreditNote()
  const [open, setOpen] = useState<{ kind: 'reversal' | 'void' | 'credit'; id: string } | null>(null)
  const [noteLineId, setNoteLineId] = useState('')
  const [noteAmount, setNoteAmount] = useState('')

  const invoices = useMemo(() => data?.invoices ?? [], [data?.invoices])
  const years = useMemo(
    () => [...new Set(invoices.map((i) => i.academicYear))].sort().reverse(),
    [invoices],
  )
  const shownInvoices = useMemo(
    () => (yearFilter === 'all' ? invoices : invoices.filter((i) => i.academicYear === yearFilter)),
    [invoices, yearFilter],
  )
  const payments = useMemo(
    () =>
      shownInvoices
        .flatMap((inv) =>
          (inv.payments ?? []).map((p) => ({
            ...p,
            invoiceNumber: inv.invoiceNumber,
            academicYear: inv.academicYear,
            term: inv.term,
          })),
        )
        .sort((a, b) => new Date(b.paidAt).getTime() - new Date(a.paidAt).getTime()),
    [shownInvoices],
  )

  const billed = shownInvoices.reduce((sum, i) => sum + Number(i.totalAmount), 0)
  const paid = shownInvoices.reduce((sum, i) => sum + Number(i.paidAmount), 0)
  const outstanding = shownInvoices.reduce((sum, i) => sum + Number(i.balance), 0)
  const creditTotal = credits.reduce((sum, c) => sum + Number(c.amount), 0)

  return (
    <div className="overflow-hidden space-y-4">
      <div className="px-4 py-3 border-b border-base flex items-center justify-between gap-3 flex-wrap">
        <h3 className="font-heading text-sm font-semibold text-body">
          Fee payment history ({payments.length} payment{payments.length === 1 ? '' : 's'})
        </h3>
        {years.length > 1 && (
          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            aria-label="Filter payment history by academic year"
            className="border border-base rounded-lg px-2.5 py-1.5 text-xs bg-surface text-body min-h-9"
          >
            <option value="all">All years</option>
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        )}
      </div>

      {isLoading ? (
        <div className="px-4"><div className="h-24 rounded-lg bg-page animate-pulse" /></div>
      ) : isError ? (
        <p className="px-4 text-sm text-status-danger">Could not load this student&rsquo;s payment history.</p>
      ) : invoices.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted">No invoices have been issued to this student yet.</p>
      ) : (
        <>
          <div className="px-4 grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: 'Total billed', value: billed },
              { label: 'Total paid', value: paid },
              { label: 'Outstanding', value: outstanding },
              { label: 'Advance credit', value: creditTotal },
            ].map((c) => (
              <div key={c.label} className="rounded-lg px-3 py-2 app-tint">
                <p className="text-xs text-muted">{c.label}</p>
                <p className="font-heading font-semibold text-body tabular">{formatMWK(c.value)}</p>
              </div>
            ))}
          </div>

          {/* [P3-09] Instalment plans, one per invoice that is not void. */}
          {receivablesV2 && finance.offers('installment.view', true) && shownInvoices.map((inv) => (
            <InstallmentPanel
              key={inv.id} invoiceId={inv.id} invoiceNumber={inv.invoiceNumber} balance={Number(inv.balance)}
              voided={inv.status === 'VOID'} canManage={finance.offers('installment.manage', true)}
            />
          ))}

          {payments.length === 0 ? (
            <p className="px-4 text-sm text-muted">No payments recorded{yearFilter === 'all' ? '' : ` for ${yearFilter}`}.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-170">
                <thead>
                  <tr className="border-b border-base bg-page text-left text-xs text-muted">
                    <th className="px-4 py-2.5 font-semibold">Date</th>
                    <th className="px-4 py-2.5 font-semibold">Invoice</th>
                    <th className="px-4 py-2.5 font-semibold">Method / ref</th>
                    <th className="px-4 py-2.5 font-semibold">Applied to</th>
                    <th className="px-4 py-2.5 font-semibold">Recorded by</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Amount</th>
                    <th className="px-4 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-b border-base last:border-0 align-top">
                      <td className="px-4 py-3 whitespace-nowrap">
                        {new Date(p.paidAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-mono text-xs">{p.invoiceNumber}</p>
                        <p className="text-xs text-muted">{p.academicYear} &middot; Term {p.term}</p>
                      </td>
                      <td className="px-4 py-3">
                        <p>{PAYMENT_METHOD_LABELS[p.method as keyof typeof PAYMENT_METHOD_LABELS] ?? p.method}</p>
                        {p.reference && <p className="text-xs text-muted font-mono">{p.reference}</p>}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted">
                        {p.allocations && p.allocations.length > 0
                          ? p.allocations.map((a) => (
                              <p key={a.id}>{a.lineItem?.feeName ?? 'Fee'}: {formatMWK(Number(a.amount))}</p>
                            ))
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs">{p.recordedByName ?? '—'}</td>
                      <td className="px-4 py-3 text-right tabular font-semibold whitespace-nowrap">
                        {formatMWK(Number(p.amount))}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <PaymentVerificationControls payment={p} />
                        {p.status === 'REVERSED' && (
                          <p className="text-xs text-status-danger mb-1" data-testid={`payment-reversed-${p.id}`}>
                            Reversed{p.reversalReason ? `: ${p.reversalReason}` : ''}
                          </p>
                        )}
                        {p.pendingReversal && (
                          <p className="text-xs text-status-warning mb-1">Reversal waiting for approval</p>
                        )}
                        {canRequestReversal && p.paymentNumber && p.status !== 'REVERSED' && !p.pendingReversal && (
                          <button
                            type="button"
                            onClick={() => setOpen({ kind: 'reversal', id: p.id })}
                            className="block ml-auto mb-1 text-xs font-medium text-status-danger app-action whitespace-nowrap"
                          >
                            Request reversal
                          </button>
                        )}
                        {open?.kind === 'reversal' && open.id === p.id && (
                          <div className="text-left">
                            <ReversalRequestForm
                              title={`Reverse payment ${p.paymentNumber ?? ''} (${formatMWK(Number(p.amount))})`}
                              isPending={requestReversal.isPending || isUploadingProof}
                              canAttach={canAttachProof}
                              onCancel={() => setOpen(null)}
                              onSubmit={(reason, refund, proof) => { void requestPaymentReversal(p.id, reason, refund, proof) }}
                            />
                          </div>
                        )}
                        {canViewFiles && (
                          <button
                            type="button"
                            onClick={() => setFilesFor({ id: p.id, label: p.paymentNumber ?? p.invoiceNumber })}
                            className="block ml-auto mb-1 text-xs font-medium text-tone-teal app-action whitespace-nowrap"
                          >
                            Files
                          </button>
                        )}
                        {canViewReceipt && (
                          <button
                            type="button"
                            disabled={fetchReceipt.isPending}
                            onClick={() => fetchReceipt.mutate(p.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-tone-teal app-action disabled:opacity-50 whitespace-nowrap"
                          >
                            <ReceiptIcon className="w-3.5 h-3.5" /> View receipt <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {filesFor && (
            <EvidenceDialog
              title={`Files for ${filesFor.label}`}
              listPath={`/finances/payments/${filesFor.id}/evidence`}
              filePath={(id) => `/finances/payment-evidence/${id}`}
              onClose={() => setFilesFor(null)}
            />
          )}

          <div className="px-4 pb-4">
            <p className="text-xs text-muted font-semibold mb-2">Invoices</p>
            <ul className="divide-y divide-base border border-base rounded-lg">
              {shownInvoices.map((inv) => (
                <li key={inv.id} className="px-3 py-2 flex items-center justify-between gap-3 flex-wrap text-xs">
                  <span>
                    <span className="font-mono">{inv.invoiceNumber}</span>
                    <span className="text-muted"> &middot; {inv.academicYear} Term {inv.term}</span>
                  </span>
                  <span className="tabular">
                    {formatMWK(Number(inv.paidAmount))} of {formatMWK(Number(inv.totalAmount))}
                    <StatusText tone={statusTone(shownInvoiceStatus(inv))} className="ml-2">{statusWord(shownInvoiceStatus(inv))}</StatusText>
                  </span>
                  {(inv.pendingAdjustments ?? []).map((a) => (
                    <span key={a.id} className="basis-full text-status-warning">
                      {a.kind === 'VOID' ? 'Void' : `Credit note ${formatMWK(Number(a.amount ?? 0))}`} waiting for approval
                    </span>
                  ))}
                  {inv.status === 'VOID' && inv.voidReason && (
                    <span className="basis-full text-muted">Voided: {inv.voidReason}</span>
                  )}
                  {canRequestAdjustment && inv.status !== 'VOID' && (
                    <span className="basis-full flex gap-4">
                      {Number(inv.paidAmount) === 0 && !(inv.pendingAdjustments ?? []).some((a) => a.kind === 'VOID') && (
                        <button type="button" onClick={() => setOpen({ kind: 'void', id: inv.id })} className="font-medium text-status-danger app-action">
                          Request void
                        </button>
                      )}
                      {Number(inv.balance) > 0 && (
                        <button
                          type="button"
                          onClick={() => { setNoteLineId(''); setNoteAmount(''); setOpen({ kind: 'credit', id: inv.id }) }}
                          className="font-medium text-tone-teal app-action"
                        >
                          Request credit note
                        </button>
                      )}
                    </span>
                  )}
                  {open?.kind === 'void' && open.id === inv.id && (
                    <div className="basis-full">
                      <RequestForm
                        title={`Void invoice ${inv.invoiceNumber}`}
                        submitLabel="Send for approval"
                        isPending={requestVoid.isPending}
                        onCancel={() => setOpen(null)}
                        onSubmit={(reason) => requestVoid.mutate({ invoiceId: inv.id, reason }, { onSuccess: () => setOpen(null) })}
                      />
                    </div>
                  )}
                  {open?.kind === 'credit' && open.id === inv.id && (
                    <div className="basis-full">
                      <RequestForm
                        title={`Credit note on invoice ${inv.invoiceNumber}`}
                        submitLabel="Send for approval"
                        isPending={requestCreditNote.isPending}
                        extraValid={noteLineId !== '' && Number(noteAmount) > 0}
                        onCancel={() => setOpen(null)}
                        onSubmit={(reason) =>
                          requestCreditNote.mutate(
                            { invoiceId: inv.id, lineItemId: noteLineId, amount: Number(noteAmount), reason },
                            { onSuccess: () => setOpen(null) },
                          )
                        }
                      >
                        <div className="flex gap-2 flex-wrap">
                          <select
                            value={noteLineId}
                            onChange={(e) => setNoteLineId(e.target.value)}
                            aria-label="Fee to reduce"
                            className="border border-base rounded-lg px-2 py-1.5 bg-surface text-body"
                          >
                            <option value="">Choose the fee…</option>
                            {inv.lineItems.filter((l) => Number(l.balance) > 0).map((l) => (
                              <option key={l.id} value={l.id}>{l.feeName} (owes {formatMWK(Number(l.balance))})</option>
                            ))}
                          </select>
                          <input
                            type="number" min="0" step="0.01" inputMode="decimal"
                            value={noteAmount}
                            onChange={(e) => setNoteAmount(e.target.value)}
                            aria-label="Credit note amount"
                            placeholder="Amount"
                            className="w-28 border border-base rounded-lg px-2 py-1.5 bg-surface text-body tabular"
                          />
                        </div>
                      </RequestForm>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  )
}

function MetaField({
  label,
  value,
  caption,
  mono,
}: {
  label: string
  value: string
  caption?: string
  mono?: boolean
}) {
  return (
    <div>
      <p className="text-xs text-muted mb-0.5">{label}</p>
      <p className={`text-sm font-semibold text-body ${mono ? 'font-mono' : ''}`}>{value}</p>
      {caption && <p className="text-xs text-muted mt-0.5">{caption}</p>}
    </div>
  )
}

function TotalRow({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'warn'
}) {
  const warn = tone === 'warn'
  return (
    <div className="flex items-center justify-between py-0.5">
      <span className={warn ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-muted'}>
        {label}
      </span>
      <span
        className={`font-medium tabular ${warn ? 'text-amber-700 dark:text-amber-400' : 'text-body'}`}
      >
        {value}
      </span>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// OVERPAYMENT CONFIRMATION — shows the exact, server-computed breakdown
// (never a client-side guess) of which fees would be overpaid and become
// an advance credit, per feeService.recordPayment()'s
// OverpaymentConfirmationRequiredError. "Unallocated" (lineItemId: '')
// means money paid but not assigned to any specific fee.
// ─────────────────────────────────────────────────────────────────────────

function OverpaymentConfirmModal({
  items,
  isPending,
  onCancel,
  onConfirm,
}: {
  items: OverpaymentItem[]
  isPending: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const totalCredit = items.reduce((sum, i) => sum + i.excess, 0)
  return (
    <Modal
      title={<span className="flex items-center gap-2"><AlertTriangle className="w-4.5 h-4.5 text-amber-500" /> Confirm overpayment</span>}
      onClose={onCancel}
      size="s"
      busy={isPending}
      bodyClassName="space-y-3"
      footer={
        <>
        <button
          type="button"
          onClick={onCancel}
          className={MODAL_BTN_SECONDARY}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={isPending}
          className="inline-flex items-center gap-2 bg-amber-500 text-white rounded-lg px-4 py-2 text-sm font-semibold hover:bg-amber-600 disabled:opacity-60 min-h-11"
        >
          {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          Confirm and save as credit
        </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        This payment exceeds the balance owed on the fee(s) below. The excess will be saved as
        an advance credit and applied automatically to this student&rsquo;s next invoice.
      </p>
      <ul className="space-y-1.5">
        {items.map((item, i) => (
          <li
            key={item.lineItemId || i}
            className="flex items-center justify-between text-sm bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-lg px-3 py-2"
          >
            <span className="text-body">{item.feeName || 'Unallocated'}</span>
            <span className="tabular font-semibold text-amber-700 dark:text-amber-400">
              +{formatMWK(item.excess)}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between text-sm font-semibold pt-1 border-t border-base">
        <span className="text-body">Total advance credit</span>
        <span className="tabular text-body">{formatMWK(totalCredit)}</span>
      </div>
    </Modal>
  )
}
