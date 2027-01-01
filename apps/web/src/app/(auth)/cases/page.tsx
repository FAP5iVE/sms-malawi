/**
 * apps/web/src/app/(auth)/cases/page.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3 (Part 5 §4.8).
 * [PURPOSE]: Follow-up across students: my cases, all open ones and closed ones, filtered by area or overdue.
 *   The server returns only what this person may see.
 */
'use client'

import { useState } from 'react'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { ModuleTabs, type TabItem } from '@/components/shared/ModuleTabs'
import { DataTable, type DataColumn } from '@/components/shared/DataTable'
import { CaseDrawer } from '@/components/cases/CaseDrawer'
import { CaseStatusText, caseDay, caseFieldCls, caseLabelCls } from '@/components/cases/caseView'
import { useCases, type CaseFilters } from '@/hooks/useCases'
import { usePermissions } from '@/hooks/usePermissions'
import { getAllowedRolesForPath } from '@shared/constants/pageAccess'
import { CASE_DOMAINS, CASE_DOMAIN_LABELS } from '@shared/constants/studentCases'
import type { ApiStudentCase } from '@shared/types/api'

type TabId = 'mine' | 'open' | 'closed'

const TABS: TabItem<TabId>[] = [
  { id: 'mine',   label: 'Mine' },
  { id: 'open',   label: 'All open' },
  { id: 'closed', label: 'Closed' },
]

const TAB_FILTERS: Record<TabId, CaseFilters> = {
  mine:   { owner: 'me', state: 'open' },
  open:   { state: 'open' },
  closed: { state: 'closed' },
}

const EMPTY: Record<TabId, string> = {
  mine:   'No open case is assigned to you.',
  open:   'No open cases.',
  closed: 'No closed cases.',
}

const columns: DataColumn<ApiStudentCase>[] = [
  { key: 'studentName', label: 'Student', priority: 'critical' },
  { key: 'domain', label: 'About', priority: 'important', render: (c) => CASE_DOMAIN_LABELS[c.domain] },
  { key: 'title', label: 'Title', priority: 'critical' },
  { key: 'ownerName', label: 'Follow-up by', priority: 'optional' },
  { key: 'dueDate', label: 'Due', priority: 'important', render: (c) => (c.dueDate ? caseDay(c.dueDate) : '—') },
  { key: 'status', label: 'Status', priority: 'important', render: (c) => <CaseStatusText item={c} /> },
]

export default function CasesPage() {
  return (
    <RoleGuard allowed={[...(getAllowedRolesForPath('/cases') ?? [])]}>
      <CasesContent />
    </RoleGuard>
  )
}

function CasesContent() {
  const { can } = usePermissions()
  const [tab, setTab] = useState<TabId>(can('student.manageCases') ? 'mine' : 'open')
  const [domain, setDomain] = useState('')
  const [overdue, setOverdue] = useState(false)
  const [page, setPage] = useState(1)
  const [viewing, setViewing] = useState<string | null>(null)

  const { data, isLoading, isError, refetch } = useCases({
    ...TAB_FILTERS[tab],
    ...(domain ? { domain } : {}),
    ...(overdue && tab !== 'closed' ? { overdue: 'true' as const } : {}),
    page,
  })

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-heading text-2xl font-bold text-brand-navy">Cases</h1>
        <p className="mt-1 text-sm text-muted">What is being done about students who need follow-up.</p>
      </div>
      <ModuleSurface contentClassName="space-y-4">
        <ModuleTabs<TabId>
          tabs={TABS}
          active={tab}
          onChange={(id) => { setTab(id); setPage(1) }}
          id="cases-tabs"
        />
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-full sm:w-56">
            <label className={caseLabelCls} htmlFor="cases-domain">About</label>
            <select
              id="cases-domain"
              className={caseFieldCls}
              value={domain}
              onChange={(e) => { setDomain(e.target.value); setPage(1) }}
            >
              <option value="">Everything</option>
              {CASE_DOMAINS.filter((d) => d !== 'WELFARE' || can('student.viewWelfare')).map((d) => (
                <option key={d} value={d}>{CASE_DOMAIN_LABELS[d]}</option>
              ))}
            </select>
          </div>
          {tab !== 'closed' && (
            <label className="flex min-h-11 items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={overdue}
                onChange={(e) => { setOverdue(e.target.checked); setPage(1) }}
              />
              Overdue only
            </label>
          )}
        </div>

        {isError ? (
          <div role="alert" className="space-y-2">
            <p className="text-sm">The cases could not be loaded.</p>
            <button type="button" className="app-action min-h-11 text-sm" onClick={() => void refetch()}>Try again</button>
          </div>
        ) : (
          // Welfare titles can be in this table, so it never prints.
          <div className="print:hidden">
            <DataTable<ApiStudentCase>
              data={data?.cases ?? []}
              isLoading={isLoading}
              columns={columns}
              rowKey="id"
              onRowClick={(row) => setViewing(row.id)}
              pagination={{ page, pages: data?.pages ?? 1, onPageChange: setPage }}
              emptyMessage={overdue || domain ? 'No cases match this filter.' : EMPTY[tab]}
              bordered={false}
            />
          </div>
        )}
      </ModuleSurface>
      {viewing && <CaseDrawer caseId={viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}
