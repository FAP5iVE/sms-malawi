# Contracts between plans

Step zero creates every item here. "Before" is what the step-zero body does; it keeps today's behaviour, or reports
`ready: false` so that no screen offers the action. The provider replaces the body. Nobody else edits that file.
Signatures are fixed once step zero merges. Paths are under `apps/web/src` unless they start with `packages/`.

## Shared values and helpers

| Contract | Signature | Provider | Used by | Before |
|---|---|---|---|---|
| School time | `packages/shared/utils/schoolTime.ts`: `SCHOOL_TZ`, `schoolDate(d): string`, `startOfSchoolDay(date)`, `endOfSchoolDay(date)`, `formatSchool(d, 'date' \| 'dateTime')` | S0 | all | real |
| Term window | `getTermWindow(year, term): Promise<{ academicYear; term; from; to; source: 'TERMS' \| 'SETTINGS' } \| null>` | AH (AH-1.1) | AH, COM, ACC, EXM | wraps today's `findTermRange` / `getTermDates` |
| Identity lines | `identityLines(identity): string[]` (omits empty parts) | PH | every PDF, email and print header | builds today's lines |
| Display name | `useDisplayName(): string` | ACC | navigation, headers | today's value |
| Subject lookup | `resolveSubject(name): Promise<{ id: string \| null; name: string }>` | EXM | IMP, HR | `{ id: null, name }` |
| Staff status sets | `EMPLOYED_STATUSES`, `REACHABLE_STATUSES` in `packages/shared/constants` | HR (values only) | COM, AH, AIH, ACC | `['ACTIVE']` |
| Working calendar | `getWorkingCalendar(from, to): Promise<{ date: string; working: boolean }[]>` | HR | AH, COM | weekdays minus public holidays |
| Non-school days | `getNonSchoolDays(from, to): Promise<string[]>` | COM | AH, HR | `[]` |
| Class members | `membersOfClass(classId, { date } \| { academicYear, term })` | S0 | EXM, AH | real |
| Reporting scope | `services/reportingScope.ts` `resolveScope(user)` | AH | EXM | moved, unchanged |

## Events, mail and jobs

| Contract | Signature | Provider | Used by | Before |
|---|---|---|---|---|
| Events | `const events = eventOutbox(); await events.add(tx \| prisma, event); await events.flush()` | COM | every producer | collects in memory; `flush` calls today's senders |
| Event handlers | `registerHandler(type, handler)`; each plan keeps handlers in `server/comms/handlers/<plan>.ts` | COM | HR, ACC, AIH, EXM, IMP | stored, unused |
| Mail class | `sendEmail({ ..., cls: 'SECURITY' \| 'PERSONAL' \| 'PUBLIC' \| 'BULK' })`, `sendWithAllowance(msg): Promise<'sent' \| 'no_allowance' \| 'failed'>` | COM | HR, IMP, EXM | sends as today |
| Daily jobs | `registerDailyJob(name, fn)` in the plan's own `server/jobs/registry/<plan>.ts` | each plan | cron `daily-tasks` | existing jobs registered unchanged |
| Approvals | `server/approvals/sources/<plan>.ts` and `components/approvals/renderers/<plan>.tsx` | each plan | approvals hub | existing sources split by owner |

After step zero no plan calls `notificationService`, `notificationFeedService` or `lib/push` directly. COM can replace all
delivery without opening another plan's file.

## Hooks (a plan adds behaviour without editing the caller)

Each hook is a list in a step-zero file; each plan adds its function from its own `hooks/<plan>.ts`.

| Hook | Called by | Added to by |
|---|---|---|
| `onPlacementChanged(tx, studentId, change)` | enrollment service | EXM, AH |
| `onAttendanceMarked(tx, marks)` | `attendanceMarkCore` | COM (absence notice) |
| `onTimetableChanged(tx, classId)` | timetable save | HR (cover) |
| `onAssignmentPosted(tx, assignmentId)` | assignment service | AH (recipients) |
| `sessionChecks(user, session)` | `verifyAuth`, `serverAuth` | HR (access end), ACC (session age) |
| `onUserDisabled(uid)` | user and HR disable paths | COM (remove devices) |
| `clearanceObligations(subject)` | student and staff clearance | AIH |
| `retentionRows()` | retention report | HR, COM, IMP, AIH, EXM |

## Rules one plan owns and others call

| Contract | Signature | Owner | Used by | Before |
|---|---|---|---|---|
| Lending | `lendingRules()`, `computeDueDate(borrower, from)`, `assertCanBorrow(tx, borrower)`, `capFine(amount)` | ACC (ACC-3.1) | IMP | today's rules |
| Billing | `billingRules()` | ACC | fee code | today's values |
| Grading scales | `saveGradingScales(input, expectedRevision)` | EXM | ACC's screen | today's save |
| Exam completion | `getExamCompletion(scope)` | EXM | AH | today's count |
| Published results | `services/history/publishedResults.ts` | EXM | AH, parent screens | today's reader |
| Timetable clash | `findTimetableClash(entries)` | S0 (moved) | HR, IMP | real |
| Class and subject assignment | `classCore.createClass`, `classCore.assignSubject` | S0 (moved) | IMP | real |
| Attendance marking | `attendanceMarkCore(tx, input)` | S0 (moved) | COM hook, IMP | real |
| Student record | `createStudentRecord(tx, data, effects)` | IMP (extracts it) | IMP only | n/a |

## Writers that do not exist yet (`ready: false` until the provider merges)

| Contract | Owner | Caller |
|---|---|---|
| `employmentService.createStaff(data)` | HR | IMP staff import |
| `accountService.grantLogin(staffId, role)` | HR | IMP invitations |
| `identityService.applyCorrection(request)` | HR | ACC correction requests |
| `manebResultService.saveUnverifiedBatch(rows)` | EXM | IMP |
| `importedResultService.record(rows)`, `.publish(batchId)` | EXM | IMP past results |
| `MARKS_MERGE_SAFE` flag (marks save keeps untouched columns) | EXM | IMP marks import |
| `stockOpeningService.createItem`, `.openingBalance`, `assetRegisterService.registerAsset` | AIH | IMP |
| `custodyService.openObligations(holder)` (returns `[]`) | AIH | HR exit, student clearance |
| `removeAllDevices(uid)` | COM | HR, ACC |

## Screen slots

Step zero mounts an empty component for each; only the owner edits it afterwards.

| Screen (host owner) | Slot | Owner |
|---|---|---|
| Dashboards (per role) | `ExamWorkList`, student results card | EXM |
| | `LatestPosts` | COM |
| | `MyCoverToday`, HR overview card | HR |
| Student profile (SIS) | subjects and electives | EXM |
| | items held | AIH |
| Staff profile (HR) | items held | AIH |
| Settings (ACC) | notifications, sent messages | COM |
| | departments, leave policies, holidays, staff attendance | HR |
| | attendance and report thresholds | AH |
| | report-card comment setting, assessment rows | EXM |
| | public pages, missing school details | PH |
| Exam marks page (EXM) | `MarksImportButtons` | IMP |
| Page header (PH) | `NotificationBell` | COM |
| Parent portal | `ParentNotices` | COM |
| | `ParentFees`, `ParentLoans` | IMP |
| | `ParentProfile` | ACC |
| Supplier screen (AIH) | `SupplierPaymentDetails` | FIN |
