/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/app/(auth)/monitoring/page.tsx
 * [PURPOSE]: The admin monitoring dashboard — Sentry KPI strip + 7
 *   ModuleTabs panels (Errors & Outages, Logs, Alerts, Replays, Releases,
 *   Feedback, Vercel Platform). The 7th tab (Vercel Platform, added
 *   2026-09-02) is backed by a completely separate service
 *   (vercelMonitoringService, not Sentry) — see
 *   docs/vercel-native-monitoring-research.md for why it's a distinct
 *   section rather than folded into the panels above. Route-level access
 *   is already enforced twice before this component renders (proxy.ts
 *   edge check + NAV_ITEMS visibility, both from PAGE_ACCESS['/monitoring'])
 *   — RoleGuard here is defense-in-depth, matching the real pattern used
 *   by exams/page.tsx.
 * [DEPENDS ON]: @/hooks/{useMonitoring,useVercelMonitoring}, @/hooks/usePermissions,
 *   @/components/shared/{RoleGuard,ModuleTabs}, @/components/monitoring/*
 */
'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Activity, AlertTriangle, ScrollText, Bell, Video, GitBranch, MessageSquareWarning, Cloud } from 'lucide-react'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { ModuleTabs } from '@/components/shared/ModuleTabs'
import type { TabItem } from '@/components/shared/ModuleTabs'
import { usePermissions } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { useMonitoringSummary } from '@/hooks/useMonitoring'
import { MonitoringKpiStrip } from '@/components/monitoring/MonitoringKpiStrip'
import { ErrorsOutagesPanel } from '@/components/monitoring/ErrorsOutagesPanel'
import { LogsPanel } from '@/components/monitoring/LogsPanel'
import { AlertsPanel } from '@/components/monitoring/AlertsPanel'
import { ReplaysPanel } from '@/components/monitoring/ReplaysPanel'
import { ReleasesPanel } from '@/components/monitoring/ReleasesPanel'
import { FeedbackPanel } from '@/components/monitoring/FeedbackPanel'
import { VercelPlatformPanel } from '@/components/monitoring/VercelPlatformPanel'

type Tab = 'errors' | 'logs' | 'alerts' | 'replays' | 'releases' | 'feedback' | 'vercel'

export default function MonitoringPage() {
  const { can } = usePermissions()
  // Data checks are admin only (the same rule as the report it reads).
  const isAdmin = useAuthStore((s) => s.role === 'admin' || s.superUser === true)
  const [tab, setTab] = useState<Tab>('errors')
  const { data: summary, isLoading: summaryLoading } = useMonitoringSummary()

  const tabs: TabItem<Tab>[] = [
    { id: 'errors',   label: 'Errors and outages', icon: AlertTriangle, badge: summary?.unresolvedIssues, badgeNoun: 'unresolved' },
    { id: 'logs',     label: 'Logs',              icon: ScrollText },
    { id: 'alerts',   label: 'Alerts',            icon: Bell },
    { id: 'replays',  label: 'Replays',           icon: Video },
    { id: 'releases', label: 'Releases',          icon: GitBranch },
    { id: 'feedback', label: 'Feedback',          icon: MessageSquareWarning },
    { id: 'vercel',   label: 'Vercel platform',   icon: Cloud },
  ]

  return (
    <RoleGuard allowed={['admin', 'high_rank']}>
      {/* [PRODUCTION FIX] This page previously wrapped its whole content in
         its own `min-h-screen bg-page` div — redundant, since the
         authenticated shell (apps/web/src/app/(auth)/layout.tsx) already
         paints `bg-page` on its own root, with the ambient background
         artwork sitting behind it. Re-declaring an opaque `bg-page` here
         painted over that ambient layer for this entire page, producing a
         large, flat, page-spanning rectangle behind the "Monitoring"
         heading that no other module page has (Students, HR, Finance,
         etc. render their heading directly on the shell's own
         background). Removed so this page matches every other module. */}
      <div className="space-y-5">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-6 h-6 text-brand-navy" aria-hidden />
            <h1 className="font-heading text-2xl font-bold text-brand-navy">Monitoring</h1>
          </div>
          <p className="text-sm text-muted mt-0.5">Live system health, errors, and outages</p>
          {isAdmin && (
            <div className="flex flex-wrap gap-x-6">
              <Link href="/monitoring/data-checks" className="app-action inline-flex min-h-11 items-center text-sm">
                Open data checks
              </Link>
              <Link href="/monitoring/retention" className="app-action inline-flex min-h-11 items-center text-sm">
                Open retention review
              </Link>
            </div>
          )}
        </div>

        <ModuleSurface>
        <MonitoringKpiStrip summary={summary} isLoading={summaryLoading} />

        <ModuleTabs<Tab>
          id="monitoring"
          tabs={tabs}
          active={tab}
          onChange={setTab}
          variant="pill"
        />

        {tab === 'errors'   && <ErrorsOutagesPanel />}
        {tab === 'logs'     && <LogsPanel />}
        {tab === 'alerts'   && <AlertsPanel canManage={can('monitoring.manage')} />}
        {tab === 'replays'  && <ReplaysPanel />}
        {tab === 'releases' && <ReleasesPanel summary={summary} />}
        {tab === 'feedback' && <FeedbackPanel />}
        {tab === 'vercel'   && <VercelPlatformPanel />}
        </ModuleSurface>
      </div>
    </RoleGuard>
  )
}