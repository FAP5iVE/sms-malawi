# Coverage matrix

Task numbers refer to files 04, 05 and 06. "No change" means it was looked at in the file inventory and needs none.

## Screens (pages)

| File | Task |
|---|---|
| `app/(auth)/announcements/page.tsx` | 0.1, 2.5 |
| `app/(auth)/approvals/page.tsx` | no change (content comes from the adapter, 2.3) |
| `app/(auth)/attendance/page.tsx` | no change (sheet changes in 5.2) |
| `app/(auth)/calendar/page.tsx` | 3.3 |
| `app/(auth)/settings/page.tsx` | 4.3, 6.1 |
| `app/(auth)/announcements/[id]/page.tsx (new)` | 2.5 |
| `app/(auth)/notifications/page.tsx (new)` | 4.1 |
| `app/(parent)/layout.tsx` | 5.1 (bell) |
| `app/(parent)/parent/page.tsx` | 5.1 |
| `app/(parent)/parent/[linkId]/page.tsx` | 5.1 |
| `app/(parent)/parent/notices/page.tsx, [id]/page.tsx (new)` | 5.1 |
| `app/(public)/page.tsx` | 2.4 |
| `app/(public)/news (page, layout, [id])` | 2.4 |
| `app/(public)/notices (page, layout, [id])` | 2.4 |
| `app/(public)/events (page, layout, [id])` | 2.4 |
| `app/(public)/academic-advertisements (page, layout, [id])` | 2.4 |
| `app/(public)/newsletter/confirm, unsubscribe (new)` | 6.2 |
| `app/sitemap.ts` | 2.4 |
| `app/manifest.ts` | 4.3 |

## Components

| File | Task |
|---|---|
| `components/announcements/AnnouncementForm.tsx` | 2.5 |
| `components/announcements/AnnouncementList, ManageTabs, AnnouncementDetail, ConfirmationRoster, AudiencePicker (new)` | 2.5 |
| `components/approvals/approvalDisplay.tsx` | 2.5 |
| `components/approvals/ApprovalCard, ApprovalDecisionDialog, ApprovalDetailDialog, ApprovalsCenter` | 2.5 (check own-post has no approve button) |
| `components/calendar/CalendarEventFormDialog.tsx` | 3.3 |
| `components/calendar/CalendarEventListItem.tsx` | 3.3 |
| `components/calendar/CategoryFilterBar.tsx` | 3.3 |
| `components/calendar/CategoryFilterDropdown.tsx` | 3.3 |
| `components/calendar/DesktopCalendarView.tsx` | 3.3 |
| `components/calendar/MiniMonthCalendar.tsx` | 3.3 |
| `components/calendar/MobileCalendarView.tsx` | 3.3 |
| `components/calendar/calendarConfig.ts` | 3.3 |
| `components/calendar/calendarUtils.ts` | 3.3 |
| `components/classes/AttendanceSheet.tsx` | 5.2 |
| `components/dashboards/Admin, HighRank, Academic, LowerRank, Student` | 2.5 |
| `components/parent/ParentPanels.tsx` | 5.1 |
| `components/parent/ParentShell.tsx` | 5.1 |
| `components/providers/AuthProvider.tsx` | 4.3 |
| `components/settings/NotificationSettings.tsx` | 4.3 |
| `components/settings/SentMessagesPanel.tsx (new)` | 6.1 |
| `components/settings/AlgoliaSeedPanel.tsx` | 6.3 |
| `components/shared/PageHeader.tsx` | 4.1 |
| `components/shared/PublicArchive.tsx` | 2.4 |
| `components/shared/PublicPostSeoLayout.tsx` | 2.4 |
| `components/shared/GlobalSearch.tsx` | no change (does not search posts) |
| `stories/GlobalSearch.stories.tsx` | no change |
| `components/shared/SearchableSelect.tsx` | no change |
| `components/guardians/GuardianSearchBox.tsx` | no change |
| `components/reports/panels/AttendancePanels.tsx` | no change (reads only) |
| `components/ui/calendar.tsx` | no change (primitive) |

## Hooks, lib, config

| File | Task |
|---|---|
| `hooks/useAnnouncements.ts` | 2.5 |
| `hooks/useCalendarEvents.ts` | 3.3 |
| `hooks/useNotificationFeed.ts` | 4.1 |
| `hooks/useNavigation.ts` | 4.1 |
| `hooks/useParentPortal.ts` | 5.1 |
| `hooks/usePublic.ts` | 2.4 |
| `hooks/useAdmin.ts` | 4.3 |
| `hooks/useApprovals.ts` | no change |
| `hooks/useAttendance.ts` | no change |
| `hooks/reporting/useAttendanceReporting.ts` | no change |
| `config/navigation.ts` | 4.1 |
| `lib/hills/attention.ts` | 4.1 |
| `lib/hills/parentNav.ts` | 5.1 |
| `lib/email.ts` | 1.6 |
| `lib/firebase.ts` | 4.3 |
| `lib/push.ts` | 4.3 (deleted) |
| `lib/pushTopics.ts` | 4.3 (deleted) |
| `lib/publicPostSeo.ts` | 2.4 |
| `lib/parentFence.ts` | 5.1 |
| `lib/parentPortalFormat.ts` | 5.1 |
| `lib/cronAuth.ts` | no change (used by 1.7) |
| `lib/storage.ts` | no change |
| `lib/algolia.ts` | 6.3 (check for unused announcement index name) |
| `proxy.ts` | 4.1, 6.2 |
| `public/firebase-messaging-sw.js` | 4.3 |

## Routes and cron

| File | Task |
|---|---|
| `server/routes/announcements.ts` | 0.1, 2.3 |
| `server/routes/calendar.ts` | 0.4, 3.2 |
| `server/routes/notifications.ts` | 4.1, 6.1 |
| `server/routes/parent.ts` | 5.1 |
| `server/routes/public.ts` | 0.4, 0.5, 2.4, 6.2 |
| `server/routes/settings.ts` | 4.3 |
| `server/routes/users.ts` | 4.3 |
| `server/routes/guardians.ts` | 4.2 |
| `server/routes/approvals.ts` | no change |
| `server/routes/attendance.ts` | no change (service changes) |
| `server/routes/exams.ts` | no change (service changes) |
| `server/routes/search.ts` | no change |
| `server/routes/algoliaAdmin.ts` | 2.5, 6.3 |
| `server/routes/reporting/attendance.ts` | no change |
| `app/api/[[...slug]]/route.ts` | 1.7 |
| `app/api/cron/comms-sweep/route.ts (new)` | 1.7 |
| `app/api/cron/daily-tasks/route.ts` | 0.3, 1.7, 2.2 |
| `app/api/cron/scheduled-announcements/route.ts` | 2.2 (deleted) |
| `app/api/cron/fee-reminders, overdue-library, contract-alerts` | 4.2 (check they call the changed jobs) |
| `app/api/cron/installment-check, late-penalties, revenue-recognition, risk-detection, vercel-sync` | no change (send nothing) |

## Services, jobs, templates

| File | Task |
|---|---|
| `server/services/comms/* (new)` | 1.3 to 1.6, 2.2, 2.3, 4.2, 5.2 |
| `server/services/calendar/* (new)` | 3.2 |
| `server/services/announcementService.ts` | 0.1, 0.5, deleted in 2.5 |
| `server/services/calendarEventService.ts` | 3.1 |
| `server/services/notificationService.ts` | 0.4, deleted in 4.2 |
| `server/services/notificationFeedService.ts` | deleted in 4.2 |
| `server/services/attendanceService.ts` | 5.2 |
| `server/services/examService.ts` | 4.2 |
| `server/services/guardian/parentPortalService.ts` | 5.1 |
| `server/services/guardian/parentController.ts` | 5.1 |
| `server/services/userManagementService.ts` | 1.6, 4.3 |
| `server/services/approvalHubService.ts` | 2.3, 4.2 |
| `server/services/approvals/announcementAdapter.ts` | 2.3 |
| `server/services/approvals/ (other adapters, registry, types, helpers)` | no change |
| `server/services/expenseApprovalService, payrollApprovalService` | no change |
| `server/services/auditService.ts` | 2.2 |
| `server/services/algoliaService.ts` | 2.5, 6.3 |
| `server/services/analytics/attendanceAnalytics, attendanceLogic` | no change |
| `server/services/{hr,placement,library,assignment,pendingAction,application,student,passwordReset}Service.ts` | 4.2 |
| `server/jobs/feeReminderJob, overdueLibraryJob, contractExpiryJob, reconciliationOverdueJob` | 4.2 |
| `server/jobs/installmentCheckJob, latePenaltiesJob, revenueRecognitionJob` | no change (send nothing) |
| `server/lib/calendarVisibility.ts` | 3.2 |
| `server/lib/unsubscribeToken.ts (new)` | 0.5 |
| `server/lib/guardian/invitationEmail.ts` | 1.6, 4.2 |
| `server/lib/guardian/parentDto.ts` | 5.1 |
| `server/templates/emails/announcement.ts, base.ts` | 0.4 |
| `server/templates/emails/ (all others)` | kept, called from comms handlers (4.2) |

## Shared package, database, configuration

| File | Task |
|---|---|
| `packages/shared/schemas/announcement.ts` | 0.1, 2.2 |
| `packages/shared/schemas/calendarEvent.ts` | 3.1 |
| `packages/shared/schemas/audience.ts (new)` | 1.4 |
| `packages/shared/schemas/guardianPortal.ts` | 5.1 |
| `packages/shared/utils/schoolTime.ts` | production hardening F-2 (used by 1.2) |
| `packages/shared/types/permissions.ts` | 0.1, 2.2, 6.1 |
| `packages/shared/constants/pageAccess.ts` | 2.5, 4.1 |
| `packages/shared/constants/storage.ts` | 6.3 |
| `prisma/schema.prisma` | 1.1, 3.1, 4.3, 6.2 |
| `migration 20270401000000_comms_foundation` | 1.1 |
| `migration 20270403000000_comms_calendar_v2` | 3.1 |
| `migration 20270404000000_comms_drop_old_prefs` | 4.3 |
| `migration 20270405000000_comms_newsletter_token_expiry` | 6.2 |
| `vercel.json` | 0.2, 6.2 |
| `.env.example` | 1.7 |
| `firestore.rules, firestore.indexes.json` | 6.3 |
| `docs/security/*` | 0.1, 6.3 |
