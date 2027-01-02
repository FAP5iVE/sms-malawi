# Screens

## Structure

`app/(auth)/assets/page.tsx` is one 1,600-line file with local tabs, so nothing inside it can be linked to. Split it into routes with a shared layout and the section navigation pattern Hills uses on Finances. Page title: **Assets and inventory**. No decorative subtitle.

| Route | Section | Who |
|---|---|---|
| `/assets` | Overview | staff with a resources permission; others land on My items |
| `/assets/register`, `/assets/register/new`, `/assets/t/[tag]` | Assets | `assets.viewRegister` |
| `/assets/stock`, `/assets/stock/[itemId]`, `/assets/stock/receive`, `/issue`, `/transfer`, `/adjust`, `/opening` | Stock | `inventory.view`, per action |
| `/assets/vouchers`, `/assets/vouchers/[id]` | Vouchers | finance, head |
| `/assets/requests`, `/new`, `/[id]` | Requests | any staff |
| `/assets/mine` | My items | any staff |
| `/assets/stocktakes`, `/[id]`, `/[id]/count` | Stocktakes | stocktake permissions |
| `/assets/maintenance`, `/[id]` | Maintenance | report: any staff |
| `/assets/disposals`, `/[id]` | Disposals | disposal permissions |
| `/assets/rooms`, `/rooms/[roomId]` | Rooms | `location.view` |
| `/assets/reports`, `/reports/[key]` | Reports | `resources.viewReports` |
| `/assets/setup` | Categories, departments, buildings, rooms | per permission |
| `/procurement` | Purchasing | procurement permissions |

## Rules for every screen

- Pickers are searchable and show names: item (name, unit, balance at the chosen source), location (building, room, balance), person (name, staff number), supplier, asset (tag, name, holder). A raw id input or id column anywhere fails review.
- Status is a colour dot and a word, per the rulebook. Labels come from one map in `packages/shared/constants/resourceLabels.ts`.
- Confirm dialogs state the effect: "Write off 6 chairs from Form 1A. 34 will remain."
- No `window.prompt`, `confirm` or `alert`.
- Lists: server paging, filters kept in the URL, search, export where listed, table on wide screens and cards under 640 px.
- Errors show the server sentence next to the form and keep the input.
- Numbers right-aligned with units. Money as MWK with the shared formatter. Dates in the school's format.

## Screen by screen

**Overview.** Work waiting for this user first: requests to decide or fulfil, issues awaiting acknowledgement, overdue returns, open variances, low stock, repairs due. Then four figures with links: assets in use, assets needing attention, stock below minimum, rooms verified this year. Values only for `resources.viewReports`. Each figure opens the filtered list behind it. No charts without a question they answer.

**Asset register.** Columns: tag, name, category, room, holder, condition, status. Filters: category, status, condition, department, building, room, holder, capitalised. Bulk: print labels, transfer. Empty: "No assets registered yet." with Register asset and Import.

**Register asset.** A page, not a modal. Name, category, manufacturer, model, serial, classification, room, acquisition date, unit cost, supplier, warranty end, description, photos. "Register several" asks for count and optional serial list. Result screen offers Print labels.

**Asset record** (`/assets/t/[tag]`, the page a scanned label opens). Header: photo, name, tag, status, condition, room, holder, warranty. Actions allowed by status only. Sections: Details; History (from `ResourceEvent`, each line links to its source); Holders (names, dates, acknowledged, condition back); Repairs and cost to date; Finance (cost, carrying value, depreciation, link to Finances; permission gated); Documents.

**Assign, return, transfer, condition.** Short forms. Return requires condition and receiving room; damaged offers "Raise repair". Assign can set an expected return date.

**Stock list.** Item, category, unit, in store, in use, on order, minimum, state (In stock, Low, Out, Over maximum, Expiring). Filters: category, class, store, state.

**Item record.** Balances by location; ledger with date, voucher number, from, to, quantity, running balance, person, source document; usage by month and by department; purchases and last price; lots when the category needs them; value (gated).

**Receive, issue, transfer, return.** One shared line editor: choose source and destination once, add many lines, each showing what is available and what will remain. Review step, then save, then the voucher with Print. Scanning an asset tag or item label adds a line.

**Adjust.** Reason required; goes to approval. Shows current and resulting quantity.

**Opening stock.** Single-item entry here. A link to data import (`/imports`) for a spreadsheet; no upload of its own.

**Vouchers.** List by number, type, date, person. Detail with lines, approval, acknowledgement, Reverse (reason required), PDF.

**Requests.** Tabs by what the viewer can act on: Mine, To approve, To issue, All. New request: needed by, purpose, lines picked from the catalogue (or "Equipment" with a category). Availability is shown as Available, Part, or Not in stock without exposing counts to people without `inventory.view`. Detail: a step line (submitted, department, stores, issued, received), approve with changed quantities, issue screen, Raise purchase requisition for the shortfall. Cash advances stay here with their current dialogs; write off gets a confirm and required reason.

**My items.** Assets and returnable items I hold, things waiting for my confirmation ("I received this" or "Something is wrong", including deliveries I am asked to confirm), my requests, Report a fault.

**Stocktakes.** List: number, scope in words, period, due, progress, status. New: scope picker (school, building, department, room), counters, due date, blind toggle.

**Count screen** (phone first). One location at a time, large numeric entry, Next, Scan, "Found something not on the list", "Could not count" with reason. Saves each line; unsent entries are kept in `localStorage` and retried, and the screen says so. Blank means not counted; zero must be typed. Blind mode shows no expected figure.

**Stocktake review.** Progress by location, then variances: expected, counted, difference, value (gated), proposed outcome, explanation. Actions: send for recount, explain, submit for approval. Approver sees a summary of exactly what will be posted before approving. Certificate PDF with counters and approver.

**Maintenance.** Board by status on wide screens, list on phones. Report a fault from anywhere: asset (scan) or room, what is wrong, photo, urgency. Order detail: approval, assignee, parts issued, costs, downtime, check and close with resulting condition. Schedules list with next due.

**Disposals.** Cases list. Case detail: lines, reasons, evidence, method, approval, proceeds, completion. Capitalised lines show carrying value and gain or loss before confirming.

**Rooms.** By building. Room page: custodian, assets, durable stock, last verified date, print room list (PDF with signature lines).

**Reports.** Catalogue in `06` AIH-8. Each: period and scope filters, on-screen table, Excel and PDF.

**Setup.** Categories; departments with head; buildings; rooms with custodian. The legacy "mapping" screen is removed.

**Purchasing (`/procurement`).** Existing tabs: requisitions, quotation requests, quotations, orders, receipts, suppliers, supplier invoices. Changes: department name not id; multi-line requisition with catalogue picker; budget line picker kept; reason dialogs replace prompts; order PDF; receipt screen with destination room, condition, rejection reason, lot and expiry, a second-person confirmer when the receiver raised the order, then the received note and labels; supplier edit and deactivate; Save buttons disabled while saving.

## Fate of every existing screen piece

| Today | Becomes |
|---|---|
| Page header and three stat cards | Overview |
| Register tab, add/edit modal | Asset register, Register asset |
| Detail modal with custody list | Asset record |
| Condition and dispose modal | Condition form; disposal moves to Disposals |
| Allocate modal | Assign form |
| Rooms tab | Rooms |
| My Assigned tab | My items |
| Requests tab, advance dialogs (`AdvanceDialogsV2`) | Requests |
| `InventoryOperationsTab` (list, item form, movement form, history modal) | Stock screens; component deleted |
| `StocktakesTab` | Stocktake screens; component deleted |
| `LocationsTab` | Setup; component deleted |
| `ProcurementWorkspace` | Rendered by `/procurement`; forms fixed as above |
| `FixedAssetsTab`, `FixedAssetPolicyPanel`, `StockValueTab` (Finances) | Stay. Add links to the asset or item record; show names and tags; show location on unvalued list |
| Reports operations panels | Updated definitions; link to `/assets/reports` |
| Approvals list | New types, working deep links |
| Staff profile and exit screens | "Items held" section (AIH-9) |

## Printed documents (branded with `pdfBranding`)

Asset labels (A4 sheet, QR and tag), stores issue voucher, goods received note, transfer note, room inventory list, stock card, stocktake sheet and certificate, disposal record, purchase order.
