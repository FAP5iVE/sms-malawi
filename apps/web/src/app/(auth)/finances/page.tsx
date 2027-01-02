'use client'

/**
 * apps/web/src/app/(auth)/finances/page.tsx
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency
 * [PURPOSE]: Initialises the active tab from ?tab= (post-hydration,
 *   validated against the role-visible tab list) so FinanceDashboard's
 *   corrected quick actions can deep-link into Invoices/Expenses/etc.
 *   2026-09-05 — YEAR/TERM were hardcoded ('2025/2026' / 1) instead of
 *   using useCurrentAcademicPeriod() (SETTING_KEYS), unlike every other
 *   page in the app (PageHeader, every dashboard) since R15 -- fixed to
 *   match that established pattern; a genuine year/term rollover would
 *   otherwise have silently kept every finance tab pinned to 2025/2026.
 *
 * [CHANGE TYPE]: REWORK -- 14 flat tabs -> 7 grouped tabs with sub-tabs, and
 *   the period now comes from the universal viewing-period filter.
 * [PURPOSE]:
 *   1. YEAR/TERM now come from useViewingPeriod() (the header's period
 *      switcher), not the school's current setting directly, so Finance can
 *      finally be pointed at last term / last year. Every tab is passed it.
 *   2. The horizontal tab strip was 14 wide. Related screens are grouped:
 *        Billing      Invoices / Bulk Generator / Scholarships / Library Fines
 *        Fee Setup    Fee Catalog / Student Fee Structure
 *        Spending     Expenses / Debts & Loans
 *        Budget       Allocations / Windows / Forecast
 *        Procurement  (its own workspace)
 *        Payroll      (its own workspace)
 *        Accounting   Ledger / Reports
 *      Components are untouched; only navigation moved. Every pre-existing
 *      ?tab= value (invoices, expenses, budget, feeStructure, ...) still
 *      deep-links to the same screen: it resolves to its leaf, and the
 *      leaf's group highlights automatically. ?tab=windows is new.
 * [P1-10]: which tabs and panels appear is decided by useFinanceAccess() — the
 *   same table the server enforces — not by role names. With
 *   `finance.v2.permissions` off each role sees what it saw before; with it on,
 *   each tab follows its permission (plan Part 5 §1).
 * [DEPENDS ON]: @/hooks/useViewingPeriod, @/hooks/usePermissions
 */

import { useState, Suspense }    from 'react'
import { useSearchParams }       from 'next/navigation'
import { RoleGuard }             from '@/components/shared/RoleGuard'
import { ModuleSurface }         from '@/components/shared/ModuleSurface'
import { useAuthStore }          from '@/store/authStore'
import { useFinanceAccess }      from '@/hooks/usePermissions'
import type { FinanceGate }      from '@shared/types/permissions'
import { useViewingPeriod }      from '@/hooks/useViewingPeriod'
import { InvoicesTab }           from '@/components/finances/InvoicesTab'
import { PaymentsListTab }       from '@/components/finances/PaymentsListTab'
import { TransactionRegisterTab } from '@/components/finances/TransactionRegisterTab'
import { AccountsOverviewTab }   from '@/components/finances/AccountsOverviewTab'
import { ExpensesTab }           from '@/components/finances/ExpensesTab'
import { PayrollTab }            from '@/components/finances/PayrollTab'
import { BudgetTab }             from '@/components/finances/BudgetTab'
import { BudgetWindowsPanel }    from '@/components/finances/BudgetWindowsPanel'
import { FeeStructureTab }       from '@/components/finances/FeeStructureTab'
import { FinanceFeeStructureTab } from '@/components/finances/FinanceFeeStructureTab'
import { BulkInvoiceGenerator }   from '@/components/finances/BulkInvoiceGenerator'
import { useFinanceSummary, usePostingExceptions } from '@/hooks/useFinances'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { ScholarshipTab }        from '@/components/finances/ScholarshipTab'
import { ReportsExportPanel }    from '@/components/finances/ReportsExportPanel'
import { LibraryFinesTab }       from '@/components/finances/LibraryFinesTab'
import { CreditsRefundsTab }     from '@/components/finances/CreditsRefundsTab' // [P3]
import { SponsorsTab }           from '@/components/finances/SponsorsTab' // [P3]
import { ForecastPanel }         from '@/components/finances/ForecastPanel'
import { AccountingLedgerTab }   from '@/components/finances/AccountingLedgerTab'
import { CorrectionsPanel }      from '@/components/finances/CorrectionsPanel' // [P9-07]
import { DebtsLoansTab }         from '@/components/finances/DebtsLoansTab'
import { ProcurementWorkspace, PROCUREMENT_TABS } from '@/components/finances/ProcurementWorkspace'
import { SupplierInvoicesTab }   from '@/components/finances/SupplierInvoicesTab'
import { TransfersTab }          from '@/components/finances/TransfersTab' // [P7-01]
import { ReconciliationTab }     from '@/components/finances/ReconciliationTab' // [P7-02]
import { CashbookTab }           from '@/components/finances/CashbookTab' // [P7-04]
import { ControlCentreTab }      from '@/components/finances/ControlCentreTab' // [P8-04]
import { FixedAssetsTab }        from '@/components/finances/FixedAssetsTab' // [P8-05]
import { StockValueTab }         from '@/components/finances/StockValueTab' // [P8-06]
import { formatMWK }             from '@shared/constants/malawi'
import { Banknote, TrendingDown, TrendingUp, PieChart, TriangleAlert } from 'lucide-react'
import { ModuleTabs }            from '@/components/shared/ModuleTabs'

type Tab =
  | 'corrections'
  | 'invoices'
  | 'expenses'
  | 'payroll'
  | 'budget'
  | 'feeStructure'
  | 'financeFeeStructure'
  | 'bulkInvoiceGenerator'
  | 'scholarships'
  | 'fines'
  | 'reports'
  | 'forecast'
  | 'ledger'
  | 'debts'
  // Read-only lists: all payments, the transaction register, account balances.
  | 'payments'
  | 'register'
  | 'accounts'
  // R22 — the new Assets/Inventory/Procurement redesign's requisition-through-
  // goods-receipt workflow. A distinct tab from 'budget' (which stays the
  // existing Budget/Expense screen, untouched) since this is new territory.
  | 'procurement'
  // Moved here from Procurement's sub-tabs: the calendar half of the budget.
  | 'windows'
  | 'credits' // [P3]
  | 'sponsors' // [P3]
  // [P4-06] Supplier invoices and the three-way match.
  | 'supplierInvoices'
  // [P7-01] Money moved between the school's own payment accounts.
  | 'transfers'
  // [P7-02] Bank and mobile money statements checked against the books.
  | 'reconciliation'
  | 'cashbook'
  // [P8-04] Whether the books can be trusted, the problems that need a person, the audit trail.
  | 'control'
  // [P8-05] Fixed assets and depreciation. [P8-06] Stock value.
  | 'fixedAssets'
  | 'stockValue'

/** Every ?tab= value this page knows. */
const TAB_IDS: readonly Tab[] = [
  'invoices', 'expenses', 'payroll', 'budget', 'feeStructure', 'financeFeeStructure', 'bulkInvoiceGenerator',
  'scholarships', 'fines', 'reports', 'forecast', 'ledger', 'debts', 'procurement', 'windows', 'supplierInvoices',
  'credits', // [P3]
  'sponsors', // [P3]
  'transfers', // [P7-01]
  'reconciliation', // [P7-02]
  'cashbook', // [P7-04]
  'control', // [P8-04]
  'fixedAssets', // [P8-05]
  'stockValue', // [P8-06]
  'corrections', // [P9-07]
  'payments', 'register', 'accounts',
]

type GroupId =
  | 'billing' | 'feeSetup' | 'spending' | 'budget' | 'procurement' | 'payroll' | 'cashBanks' | 'accounting'

interface LeafDef  { id: Tab; label: string; show: boolean }
interface GroupDef { id: GroupId; label: string; leaves: LeafDef[] }

export default function FinancesPage() {
  return (
    <RoleGuard allowed={['admin', 'high_rank', 'finance', 'student', 'hr']}>
      {/* useSearchParams() requires a Suspense boundary or `next build` fails —
          same convention as (public)/login/page.tsx and (auth)/exams/page.tsx.
          [PRODUCTION FIX 2026-07-28] fallback was `null` — a literal blank
          screen with no loading indicator and no error during any
          suspension, matching the reported "blank, no error" symptom
          exactly. useSearchParams() inside Suspense is a known Next.js App
          Router trip-hazard for intermittent re-suspension on client-side
          navigation; a real skeleton doesn't fix the underlying navigation
          quirk by itself, but it turns "looks completely broken" into
          "visibly loading," and gives a diagnosable state if it recurs. */}
      <Suspense fallback={<FinancesLoadingSkeleton />}>
        <FinancesContent />
      </Suspense>
    </RoleGuard>
  )
}

function FinancesLoadingSkeleton() {
  return (
    <div className="space-y-5" role="status" aria-label="Loading finances">
      <div className="h-8 w-40 rounded-lg bg-surface animate-pulse" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        {[1, 2, 3, 4].map((i) => <div key={i} className="h-20 rounded-xl bg-surface animate-pulse" />)}
      </div>
      <div className="h-64 rounded-xl bg-surface animate-pulse" />
    </div>
  )
}

/** [P1-07] What each kind of queue item is called on the banner: one, many. */
const ATTENTION_LABELS: Record<string, [string, string]> = {
  MISSING_JOURNAL: ['record with no journal entry', 'records with no journal entry'],
  POSTING_FAILED:  ['failed ledger posting', 'failed ledger postings'],
}

/** [P1-07] "N items need attention". Silent when there are none (or while the count is unknown). */
function FinanceAttentionBanner() {
  const { data } = usePostingExceptions()
  const attention = data?.attention
  if (!attention || attention.total === 0) return null
  const parts = Object.entries(attention.byKind).map(([kind, count = 0]) => {
    const [one, many] = ATTENTION_LABELS[kind] ?? ['other problem', 'other problems']
    return `${count} ${count === 1 ? one : many}`
  })
  return (
    <Alert role="status" variant={attention.bySeverity.CRITICAL ? 'destructive' : 'default'}>
      <TriangleAlert aria-hidden="true" />
      <AlertTitle>
        {attention.total === 1 ? '1 item needs attention' : `${attention.total} items need attention`}
      </AlertTitle>
      <AlertDescription>{parts.join(', ')}.</AlertDescription>
    </Alert>
  )
}

function FinancesContent() {
  const { role }   = useAuthStore()
  const access     = useFinanceAccess()
  // [UNIVERSAL PERIOD FILTER] The viewing period (header switcher), not the
  // school's current setting: this is what makes past terms reachable here.
  const { academicYear, term: viewingTerm, isLoading: periodLoading } = useViewingPeriod()
  const YEAR = academicYear ?? ''
  const TERM = viewingTerm ?? 0

  const isStudent = role === 'student'
  // HR reaches this page for read-only payroll visibility only (it holds
  // finance.viewPayrollRuns, not the finance-management permissions).
  const isHRPayrollViewer = role === 'hr'
  // [P1-10] While `finance.v2.permissions` is off, a tab keeps the role list it
  // had; with it on, the tab follows the permission its screen needs.
  const staffViewer = !isStudent && !isHRPayrollViewer
  const shows = (gate: FinanceGate, before: boolean): boolean =>
    access.permissionsV2 ? !isStudent && access.can(gate) : before
  const wasFinance = role === 'finance' || role === 'admin'
  // high_rank holds finance.approveExpense/rejectExpense and
  // finance.approvePayroll, so it reaches Expenses and Payroll.
  const wasFinanceOrHighRank = wasFinance || role === 'high_rank'
  const seesSummary = shows('summary.view', staffViewer)

  // Fetch the summary only for those it is rendered for — GET /finances/summary
  // refuses everyone else (HR lacks it).
  // useFinanceSummary is enabled-gated on both args being truthy, so passing an
  // empty year disables the query without changing the hook's signature.
  const { data: summary, isLoading: summaryLoading } = useFinanceSummary(
    access.ready && seesSummary ? YEAR : '',
    access.ready && seesSummary ? TERM : 0,
  )

  // Visibility is decided per LEAF (exactly as it was per flat tab before);
  // a group shows only if at least one of its leaves does, so students and
  // the HR payroll viewer still see just their own screens.
  const GROUPS: GroupDef[] = ([
    {
      id: 'billing', label: isStudent ? 'My Fees' : 'Billing', leaves: [
        { id: 'invoices',             label: 'Invoices',        show: isStudent || shows('invoice.list', !isHRPayrollViewer) },
        { id: 'payments',             label: 'Payments',        show: !isStudent && shows('payment.list', wasFinanceOrHighRank) },
        { id: 'bulkInvoiceGenerator', label: 'Bulk generator',  show: shows('invoice.bulkGenerate', wasFinance) },
        { id: 'scholarships',         label: 'Scholarships',    show: shows('scholarship.view', wasFinance) },
        { id: 'fines',                label: 'Library fines',   show: shows('libraryFine.list', wasFinance) },
        { id: 'credits',              label: 'Credits & refunds', show: !isStudent && shows('refund.view', wasFinance) }, // [P3]
        { id: 'sponsors',             label: 'Sponsors',        show: !isStudent && shows('sponsor.view', wasFinance) }, // [P3]
      ],
    },
    {
      // feeStructure is the fee catalog *definition*; financeFeeStructure is its
      // per-student *application* (the bursar workstation). Natural pair.
      id: 'feeSetup', label: 'Fee setup', leaves: [
        { id: 'feeStructure',        label: 'Fee catalog',           show: shows('feeStructure.view', wasFinance) },
        { id: 'financeFeeStructure', label: 'Student fee structure', show: shows('feeCommitment.view', wasFinance) },
      ],
    },
    {
      id: 'spending', label: 'Spending', leaves: [
        { id: 'expenses', label: 'Expenses',       show: shows('expense.view', wasFinanceOrHighRank) },
        { id: 'debts',    label: 'Debts and loans',  show: shows('expense.view', wasFinance) },
        { id: 'supplierInvoices', label: 'Supplier invoices', show: shows('supplierInvoice.view', wasFinanceOrHighRank) },
      ],
    },
    {
      id: 'budget', label: 'Budget', leaves: [
        { id: 'budget',   label: 'Allocations', show: shows('budget.view', staffViewer) },
        { id: 'windows',  label: 'Windows',     show: shows('budget.view', staffViewer) },
        { id: 'forecast', label: 'Forecast',    show: shows('forecast.view', wasFinance) },
      ],
    },
    {
      // Requisition-through-goods-receipt workflow. Review/approve/PO/receipt
      // actions are gated inside ProcurementWorkspace via PermissionGuard.
      id: 'procurement', label: 'Procurement', leaves: [
        { id: 'procurement', label: 'Procurement', show: wasFinanceOrHighRank || role === 'academic' || role === 'hr' },
      ],
    },
    {
      // high_rank holds finance.approvePayroll; HR gets read-only run history.
      id: 'payroll', label: 'Payroll', leaves: [
        { id: 'payroll', label: 'Payroll', show: shows('payroll.view', wasFinanceOrHighRank || isHRPayrollViewer) },
      ],
    },
    {
      // [P7] Shown only while cash control is switched on.
      id: 'cashBanks', label: 'Cash & banks', leaves: [
        { id: 'accounts', label: 'Accounts', show: !isStudent && shows('financialAccount.view', wasFinanceOrHighRank) },
        { id: 'transfers', label: 'Transfers', show: !isStudent && access.cashControlOn && access.can('transfer.view') },
        { id: 'reconciliation', label: 'Reconciliation', show: !isStudent && access.cashControlOn && access.can('statement.view') },
        { id: 'cashbook', label: 'Cashbook', show: !isStudent && access.cashControlOn && (access.can('cashbook.view') || access.can('cashCount.view')) },
      ],
    },
    {
      id: 'accounting', label: 'Accounting', leaves: [
        { id: 'ledger',  label: 'Ledger',  show: shows('ledger.view', wasFinance) },
        { id: 'register', label: 'Transaction register', show: shows('ledger.view', wasFinance) },
        { id: 'corrections', label: 'Corrections', show: shows('correction.view', wasFinanceOrHighRank) }, // [P9-07]
        { id: 'reports', label: 'Reports', show: shows('financeReport.view', wasFinance) },
        { id: 'control', label: 'Control centre', show: shows('controlCentre.view', wasFinanceOrHighRank) }, // [P8-04]
        { id: 'fixedAssets', label: 'Fixed assets', show: shows('fixedAsset.view', wasFinanceOrHighRank) }, // [P8-05]
        { id: 'stockValue', label: 'Stock value', show: shows('stockValue.view', wasFinanceOrHighRank) }, // [P8-06]
      ],
    },
  ] as GroupDef[])
    .map((g) => ({ ...g, leaves: g.leaves.filter((l) => l.show) }))
    .filter((g) => g.leaves.length > 0)

  const isVisibleLeaf = (id: string | null): id is Tab =>
    !!id && GROUPS.some((g) => g.leaves.some((l) => l.id === id))
  const isTabId = (id: string | null): id is Tab => !!id && (TAB_IDS as readonly string[]).includes(id)

  // R19 — the active tab is derived from ?tab= during render via Next's
  // useSearchParams() (the codebase's established pattern — see
  // (public)/login/page.tsx and (auth)/exams/page.tsx) instead of a
  // useEffect that read window.location.search and called setActiveTab
  // post-mount. useSearchParams() is backed by the actual request URL on
  // the server, so the correct deep-linked tab (Record Payment / Generate
  // Receipt → /finances?tab=invoices etc.) now renders on first paint,
  // and only a tab this role can actually see is ever accepted.
  const searchParams = useSearchParams()
  const tabParam = searchParams.get('tab')
  // HR can only see the payroll tab, so its default (and any invalid ?tab=)
  // resolves to 'payroll' rather than the invoices tab it can't open.
  const fallbackTab: Tab = isHRPayrollViewer ? 'payroll' : 'invoices'
  // [P1-10] What a person may see is not known on the first render, so the
  // asked-for tab is kept and checked against the visible tabs below.
  const initialTab: Tab = isTabId(tabParam) ? tabParam : fallbackTab
  const ptabParam = searchParams.get('ptab')
  const procurementTab = PROCUREMENT_TABS.find((t) => t === ptabParam)

  const [activeTab, setActiveTab] = useState<Tab>(initialTab)

  // [PRODUCTION FIX 2026-07-28, revised] useState(initialTab) only
  // captures its value on first mount — deep-linking to a different tab
  // (e.g. clicking a quick action for /finances?tab=budget while already
  // on /finances?tab=invoices) never updated activeTab, since the
  // component doesn't remount for a client-side navigation that only
  // changes the query string.
  // First attempt used useEffect + setState, which react-hooks/
  // set-state-in-effect correctly flags — that causes an extra, avoidable
  // cascading render. This is React's own recommended pattern instead:
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-state-based-on-a-prop-change
  // — adjust state directly during render (guarded so it only runs when
  // tabParam has actually changed since the last render), not in an effect.
  const [prevTabParam, setPrevTabParam] = useState(tabParam)
  if (tabParam !== prevTabParam) {
    setPrevTabParam(tabParam)
    if (isTabId(tabParam)) {
      setActiveTab(tabParam)
    }
  }

  // The active GROUP is derived from the active leaf, so a legacy
  // ?tab=expenses highlights "Spending" with no extra state to keep in sync.
  const shownTab: Tab = isVisibleLeaf(activeTab) ? activeTab : fallbackTab
  const activeGroup = GROUPS.find((g) => g.leaves.some((l) => l.id === shownTab)) ?? GROUPS[0]
  const currentLeaf: Tab | undefined =
    activeGroup?.leaves.find((l) => l.id === shownTab)?.id ?? activeGroup?.leaves[0]?.id
  function selectGroup(id: GroupId) {
    // `leaves[0]` is `T | undefined` under noUncheckedIndexedAccess; a group
    // is only ever built with >= 1 leaf, but say so in the types, not a cast.
    const first = GROUPS.find((x) => x.id === id)?.leaves[0]
    if (first) setActiveTab(first.id)
  }

  // Same skeleton the Suspense boundary above already uses -- avoids
  // rendering every tab against an empty-string/zero academicYear/term
  // for the one render before the real setting resolves.
  if (access.isError) {
    return (
      <Alert role="alert" variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Could not check what you may do in Finance</AlertTitle>
        <AlertDescription>
          <button type="button" onClick={access.retry} className="min-h-11 underline">Try again</button>
        </AlertDescription>
      </Alert>
    )
  }
  if (periodLoading || !access.ready) return <FinancesLoadingSkeleton />

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-heading text-2xl font-bold text-brand-navy">
          {isStudent ? 'My Fees & Payments' : isHRPayrollViewer ? 'Payroll' : 'Finances'}
        </h1>
        <p className="text-sm app-sky-idle mt-0.5">
          {isHRPayrollViewer ? 'Payroll run history (view only)' : `Academic Year ${YEAR} · Term ${TERM}`}
        </p>
      </div>

      {/* Phase 8a: both tab levels sit above the surface, on the sky. */}
      {/* Level 1: the 7 grouped tabs */}
      <ModuleTabs<GroupId>
        tabs={GROUPS.map(({ id, label }) => ({ id, label }))}
        active={activeGroup?.id ?? 'billing'}
        onChange={selectGroup}
        variant="underline"
        id="finance-tabs"
        onSky
      />

      {/* Level 2: sub-tabs, only when the group actually has more than one screen */}
      {activeGroup && activeGroup.leaves.length > 1 && (
        <ModuleTabs<Tab>
          tabs={activeGroup.leaves.map(({ id, label }) => ({ id, label }))}
          active={currentLeaf ?? activeGroup.leaves[0]?.id ?? activeTab}
          onChange={setActiveTab}
          variant="underline"
          id={`finance-subtabs-${activeGroup.id}`}
          onSky
        />
      )}

      <ModuleSurface>
      {/* [P1-07] Only the people who may read the queue ask for it. */}
      {shows('controlCentre.view', wasFinanceOrHighRank) && <FinanceAttentionBanner />}
      {/* Summary stats — finance staff only (not students, not HR payroll viewers) */}
      {seesSummary && (
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 md:gap-4">
          <SummaryCard
            label="Total collected"
            value={summaryLoading ? '…' : formatMWK(summary?.totalCollected ?? 0)}
            icon={TrendingUp}
            color="text-emerald-600"
            bg="bg-emerald-50"
          />
          <SummaryCard
            label="Outstanding"
            value={summaryLoading ? '…' : formatMWK(summary?.totalOutstanding ?? 0)}
            icon={TrendingDown}
            color="text-tone-coral"
            bg="bg-brand-coral/10"
          />
          <SummaryCard
            label="Total expenses"
            value={summaryLoading ? '…' : formatMWK(summary?.totalExpenses ?? 0)}
            icon={Banknote}
            color="text-tone-amber"
            bg="bg-brand-amber/10"
          />
          <SummaryCard
            label="Collection rate"
            value={summaryLoading ? '…' : `${summary?.collectionPercent ?? 0}%`}
            icon={PieChart}
            color="text-tone-teal"
            bg="bg-brand-teal/10"
          />
        </div>
      )}

      {/* Tab content */}
      {currentLeaf === 'invoices'     && <InvoicesTab      academicYear={YEAR} term={TERM} />}
      {currentLeaf === 'payments'     && <PaymentsListTab />}
      {currentLeaf === 'register'     && <TransactionRegisterTab />}
      {currentLeaf === 'accounts'     && <AccountsOverviewTab />}
      {currentLeaf === 'expenses'     && <ExpensesTab      academicYear={YEAR} term={TERM} />}
      {currentLeaf === 'supplierInvoices' && <SupplierInvoicesTab />}
      {currentLeaf === 'transfers'    && <TransfersTab />} {/* [P7-01] */}
      {currentLeaf === 'reconciliation' && <ReconciliationTab />} {/* [P7-02] */}
      {currentLeaf === 'cashbook'     && <CashbookTab />} {/* [P7-04] */}
      {/* [PRODUCTION FIX] PayrollTab now mounts the full Payroll workspace
         (Runs & Approvals / Salary Structure & Allowances / My Pay /
         Financial Insights & Trends / PAYE & Pension Settings — see
         PayrollWorkspace.tsx), including the full submit → approve → lock →
         rollback workflow. The standalone PayrollApprovalPanel this comment
         used to describe was folded into that workspace's Runs &
         Approvals tab and deleted; importing it here separately (as an
         earlier revision of this file did) breaks the build, since the
         file no longer exists. */}
      {currentLeaf === 'payroll'      && <PayrollTab />}
      {currentLeaf === 'budget'       && <BudgetTab        academicYear={YEAR} term={TERM} />}
      {currentLeaf === 'windows'      && <BudgetWindowsPanel academicYear={YEAR} term={TERM} />}
      {currentLeaf === 'procurement'  && (
        // ?ptab= lets a report link straight to the matching procurement list; keyed so a
        // changed link re-opens on that list instead of keeping the previous one.
        <ProcurementWorkspace
          key={procurementTab ?? 'default'}
          {...(procurementTab ? { initialTab: procurementTab } : {})}
        />
      )}
      {currentLeaf === 'feeStructure'        && <FeeStructureTab        academicYear={YEAR} />}
      {currentLeaf === 'financeFeeStructure' && <FinanceFeeStructureTab academicYear={YEAR} term={TERM} />}
      {currentLeaf === 'bulkInvoiceGenerator' && <BulkInvoiceGenerator key={`${YEAR}-${TERM}`} />}
      {currentLeaf === 'scholarships' && <ScholarshipTab   academicYear={YEAR} />}
      {currentLeaf === 'fines'        && <LibraryFinesTab />}
      {currentLeaf === 'credits'      && <CreditsRefundsTab />} {/* [P3] */}
      {currentLeaf === 'sponsors'     && <SponsorsTab />} {/* [P3] */}
      {currentLeaf === 'forecast'     && <ForecastPanel key={`${YEAR}-${TERM}`} />}
      {currentLeaf === 'debts'        && <DebtsLoansTab />}
      {currentLeaf === 'ledger'       && <AccountingLedgerTab key={`${YEAR}-${TERM}`} />}
      {currentLeaf === 'corrections'  && <CorrectionsPanel />}
      {currentLeaf === 'reports'      && <ReportsExportPanel academicYear={YEAR} term={TERM} />}
      {currentLeaf === 'control'      && <ControlCentreTab />} {/* [P8-04] */}
      {currentLeaf === 'fixedAssets'  && <FixedAssetsTab />} {/* [P8-05] */}
      {currentLeaf === 'stockValue'   && <StockValueTab />} {/* [P8-06] */}
      </ModuleSurface>
    </div>
  )
}

function SummaryCard({
  label,
  value,
  icon: Icon,
  color,
  bg,
}: {
  label: string
  value: string
  icon: React.ElementType
  color: string
  bg: string
}) {
  return (
    <div className="app-tint rounded-xl p-4 flex flex-col gap-2 min-w-0">
      <div
        className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${bg}`}
      >
        <Icon className={`w-5 h-5 ${color}`} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm sm:text-base font-bold font-heading text-brand-navy tabular wrap-break-word">
          {value}
        </p>
        <p className="text-xs text-muted mt-0.5">{label}</p>
      </div>
    </div>
  )
}
