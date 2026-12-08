'use client'

/**
 * apps/web/src/components/finances/payroll/PayrollWorkspace.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PURPOSE]: One shared 5-tab payroll module — Payroll Runs & Approvals,
 *   Salary Structure & Allowances, My Pay (Self-Service), Financial
 *   Insights & Trends, PAYE & Pension Settings — mounted at both entry
 *   points the redesign named: Finance's "Payroll" tab (PayrollTab.tsx,
 *   defaultTab="runs") and HR's "My Pay" tab
 *   (app/(auth)/hr/page.tsx, defaultTab="mypay"). Same component either
 *   way — only which tab opens first differs, and each of the 5 sub-tabs
 *   is independently gated by the real permission it already maps to in
 *   S/types/permissions.ts, so who sees what is identical regardless of
 *   which entry point they arrived from:
 *     runs       → finance.viewPayrollRuns   (finance, hr, high_rank)
 *     structure  → hr.manageSalaryStructure  (hr)
 *                  or finance.manageSalaryStructure (finance)
 *     mypay      → hr.viewOwnPayslips        (every staff role, admin included)
 *     insights   → report.viewPayrollSummary (finance, high_rank)
 *     settings   → settings.managePayrollConfig (finance)
 *   A role with none of the above sees an empty-state message instead of
 *   a blank tab bar (in practice this never happens now — every non-
 *   student role holds at least hr.viewOwnPayslips).
 * [DEPENDS ON]: PayrollRunsTab / SalaryStructureTab / MyPayTab /
 *   PayrollInsightsTab / PayrollSettingsTab (same change), W/components/
 *   shared/ModuleTabs.tsx, W/hooks/usePermissions.ts
 */

import { useState } from 'react'
import { ClipboardList, Users, Wallet, TrendingUp, Settings, Landmark } from 'lucide-react'
import { ModuleTabs, type TabItem } from '@/components/shared/ModuleTabs'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { PayrollRunsTab } from './PayrollRunsTab'
import { SalaryStructureTab } from './SalaryStructureTab'
import { MyPayTab } from './MyPayTab'
import { PayrollInsightsTab } from './PayrollInsightsTab'
import { PayrollSettingsTab } from './PayrollSettingsTab'
import { RemittancesTab } from './RemittancesTab' // [P5-05]
import { FineDeductionsTab } from './FineDeductionsTab' // [P5-08]

export type PayrollWorkspaceTab = 'runs' | 'structure' | 'mypay' | 'insights' | 'settings' | 'remittances' | 'fines'

interface PayrollWorkspaceProps {
  /** Which sub-tab opens first. Falls back to the first tab this caller's
   *  role actually has access to if they don't hold the permission for
   *  their entry point's usual default (e.g. a lower_rank teacher landing
   *  via HR's "My Pay" destination — 'mypay' is also their only option). */
  defaultTab: PayrollWorkspaceTab
}

export function PayrollWorkspace({ defaultTab }: PayrollWorkspaceProps) {
  const { can } = usePermissions()

  // [P1-10] Under finance.v2.permissions the runs tab follows the finance access table.
  const finance = useFinanceAccess()
  const canRuns = finance.permissionsV2 ? finance.can('payroll.view') : can('finance.viewPayrollRuns')
  const canStructure = can('hr.manageSalaryStructure') || can('finance.manageSalaryStructure')
  const canMyPay = can('hr.viewOwnPayslips')
  const canInsights = can('report.viewPayrollSummary')
  const canSettings = can('settings.managePayrollConfig')
  const canViewAnyPayslips = can('hr.viewAnyPayslips')
  const canRemittances = can('finance.manageStatutory') // [P5-05]
  const canFineDeductions = can('finance.receiveLibraryFine') || can('hr.approveLoan') // [P5-08]

  const tabs = [
    canRuns ? { id: 'runs' as const, label: 'Payroll runs and approvals', icon: ClipboardList } : null,
    canStructure ? { id: 'structure' as const, label: 'Salary structure and allowances', icon: Users } : null,
    canMyPay ? { id: 'mypay' as const, label: 'My pay (Self-Service)', icon: Wallet } : null,
    canInsights ? { id: 'insights' as const, label: 'Financial trends', icon: TrendingUp } : null,
    canRemittances ? { id: 'remittances' as const, label: 'Tax and pension payments', icon: Landmark } : null, // [P5-05]
    canFineDeductions ? { id: 'fines' as const, label: 'Fines from salary', icon: Wallet } : null, // [P5-08]
    canSettings ? { id: 'settings' as const, label: 'PAYE and Pension Settings', icon: Settings } : null,
  ].filter((t): t is NonNullable<typeof t> => t !== null) as TabItem<PayrollWorkspaceTab>[]

  const [active, setActive] = useState<PayrollWorkspaceTab>(
    tabs.some((t) => t.id === defaultTab) ? defaultTab : (tabs[0]?.id ?? 'mypay'),
  )

  // A tab can disappear once the access rules arrive; never leave the panel empty.
  const shownTab = tabs.some((t) => t.id === active) ? active : tabs[0]?.id

  if (tabs.length === 0) {
    return (
      <div className="text-center py-16 px-6 text-sm">
        <p className="text-body font-heading font-semibold mb-1">No payroll access on this account</p>
        {/* [Reverted, user-requested] admin now holds hr.viewOwnPayslips
            (see S/types/permissions.ts) — every non-student role holds at
            least that, so this branch is effectively unreachable in
            practice. Left as a generic fallback rather than removed
            entirely, in case a future role is added without any payroll
            permission at all. */}
        <p className="text-muted max-w-md mx-auto">
          This account doesn&apos;t hold any payroll-related permission. Nothing here to show.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <ModuleTabs tabs={tabs} active={shownTab ?? active} onChange={setActive} variant="underline" id="payroll-workspace" />
      {shownTab === 'runs' && canRuns && <PayrollRunsTab />}
      {shownTab === 'structure' && canStructure && <SalaryStructureTab />}
      {shownTab === 'mypay' && canMyPay && <MyPayTab canViewAnyPayslips={canViewAnyPayslips} />}
      {shownTab === 'insights' && canInsights && <PayrollInsightsTab />}
      {shownTab === 'remittances' && canRemittances && <RemittancesTab />}
      {shownTab === 'fines' && canFineDeductions && <FineDeductionsTab />}
      {shownTab === 'settings' && canSettings && <PayrollSettingsTab />}
    </div>
  )
}
