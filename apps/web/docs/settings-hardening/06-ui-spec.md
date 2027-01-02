# 06. UI specification

Binding: `docs/hills/RULEBOOK.md`. No pills, one surface per page, its word list (no "hub" or "portal" in UI text), dialog rules, touch targets.
Reuse the existing components in `components/ui`, React Hook Form, Zod, TanStack Query and Sonner.

## Routes and navigation

`/settings` shows two groups. Desktop: a left list and the page. Mobile: the list is the index page; each item opens its own page.
Old `?section=` links redirect. Update the links in `PageHeader`, `AdminDashboard` and `ExamOfficerDashboard`.

| My account (everyone) | School setup (by permission) |
|---|---|
| `/settings/profile` | `/settings/school/identity` |
| `/settings/profile/requests` | `/settings/school/website` |
| `/settings/notifications` | `/settings/school/numbering` |
| `/settings/security` | `/settings/academic/calendar` (year, term, HC's Terms table, holidays) |
| | `/settings/academic/attendance-and-reports` |
| | `/settings/assessment` (grading, CA, promotion, MANEB, risk levels) |
| | `/settings/finance/...` (existing sub-tabs as sub-routes) |
| | `/settings/library` |
| | `/settings/hr/...` (departments, leave, retirement) |
| | `/settings/system/security`, `/settings/system/search` |

Parents get My account inside the parent app, built from the same components.

## Shared behaviour: `useSettingsSection` + `SettingsForm`
| State | Behaviour |
|---|---|
| Loading | Skeleton in the shape of the form |
| Load failed | Message and Try again. **No form and no Save.** |
| No permission | Read-only values with one line saying who can change them |
| Clean | Save disabled |
| Dirty | Save and Discard; warn before leaving; send **only changed fields** |
| Invalid | Error under the field, linked with `aria-describedby`; focus the first |
| Saving | Button disabled, no double submit |
| Saved | Toast; form resets from the server response |
| 409 | "Someone else changed this." Show their value; let the user reload |
| Network lost | Keep the typed values; say nothing was saved |

Every input has a linked label. Policy sections ask for a reason and show "Last changed by … on …" with a History drawer.
Destructive or wide-effect changes (current term, academic year, grading scale, ID format) get a confirmation that names what will change.

## Screens

| Screen | Contents and specific rules |
|---|---|
| My profile (student) | Sections: Personal, Contact and address, Guardians (read), School record (read), Documents. Self fields edit in place; request fields show "Request a correction". Pending value shown beside the current one. |
| My profile (staff) | Account matters only; staff details are in My HR (HR plan). My signature (existing), Documents. |
| My profile (no linked record) | Keep account controls; explain who to contact. Today the card silently disappears. |
| Correction request dialog | Current value, new value, reason, evidence if required, 14-day note. |
| My requests | Status, dates, reviewer note, cancel while open. |
| Reviewer view | In Approvals: current and requested values side by side, evidence, approve / return / reject with note, overdue marker. |
| Notifications | Built by communications hardening 4.3; mounted here. |
| Security | Change password, active sessions, sign out everywhere, slot for two-step verification (D12). |
| Calendar | Term selector stores a number. Holidays move here. Leave a mount point for HC's Terms table. |
| Assessment | One Save for the whole scale; gap and overlap preview; no fallback defaults. Leave HC's reason field and history drawer mount point. |
| Website | Leadership, discover images, social links, with image upload progress and errors. |

Each screen is done only when checked at 390 px and 1280 px, light and dark, by keyboard, in loading, empty, error and read-only states.

## Writing
Name the thing and the action. No em dashes, no filler subtitles, no icon on every heading, no decorative cards, no invented statistics.
Examples: "Show class averages to students"; "Could not save. Nothing was changed."
