# Coordination with other plans

Checked at `54d48b0`; updated 30 Dec for `8727a5d` and `feat/student-360` (which contains the HC work). Re-check before each phase.

## Historical continuity (`docs/historical-continuity/`)

- **HC-3.4 is built** (31 Dec): `assetService` records before and after values for condition, status and location, and the asset page has a History tab. This lane keeps those audit entries when it rebuilds the service, and shows them with its `ResourceEvent` entries in **one** history on the asset page, not two tabs.
- HC may show `ResourceEvent` in any cross-record view. It reads; it does not write.
- Do not build a generic history or snapshot engine here.
- Migration names must stay unique: this lane uses the `202707…` block.

## Finance (`docs/finance-hardening/`)

Finance owns valuation, journals, the fixed asset register, depreciation, disposal, GRNI, supplier invoices, periods and budget commitments. This lane calls them. Seams this lane needs (Q6):

| Seam | Change |
|---|---|
| `inventoryValuationService` | Callers move to the ledger service; reconciliation reads locations, values `STORE` only; accept a given unit cost on return |
| `fixedAssetService.decideDisposal` | Call `assetService.onFinanceDisposal(tx, assetId)` to close custody and set status |
| `fixedAssetService.requestDisposal` | Accept a `disposalCaseId`; refuse direct requests once AIH-7 ships |
| `procurementPostingService.planInvoiceSplit` | No change expected; verify after receiving rebuild |
| `SupplierInvoicesTab` / matching | Reads accepted quantities |
| `assetAdvanceService` | No change; request model gains lines |
| `financeSegregation`, `financeClaims`, `approvalParity` tests | Update for new roles matrix and request shape |

**For the accountant:** policy for durable items expensed on issue; value of returns and of surpluses found; capitalisation threshold; who may write off and up to what amount; whether the school reports under IFRS or IFRS for SMEs.

Finance periods apply: a voucher dated in a locked period is refused with the finance error.

## Student 360 (`docs/student-360/`)

Its clearance (SIS-4) is built on the branch and composes finance and library; items held are not in it. SIS has no task left that would add them, so **AIH-9 adds the call itself**: `custodyService.openObligations` in `studentClearanceService`, additive, keeping its existing items and tests. Student issue also appears on the student profile after SIS-6.5 has made it tabbed.

## Data import, analytics, communications, settings

| Plan | Seam |
|---|---|
| HR | Owns staff records, exit and clearance. Our `openObligations` feeds it. A department's `headStaffId` is for approving requests only; HR does not use it for leave or appraisal |
| Data import | The only bulk upload. This lane provides the commands (`importOpeningStock`, asset registration, catalogue) and builds no upload screen; IMP-5.4 to 5.6 call them |
| Analytics | It moves the reporting routes and files (AH-4) but leaves operations figure definitions to AIH-8, which changes them after AH-4 has moved them |
| Communications | All alerts go through `enqueue` (event `resources.alert`, category RESOURCES); no direct push or email |
| Settings, production hardening | Register any new setting with its reader. Screens follow the Part 2 standards; reasons use the shared `ReasonDialog` |

## Library

Textbooks and library books stay in Library. This lane never models a book. If a school wants one clearance view, both lanes expose obligations and clearance combines them.

## Hills (`docs/hills/`)

The rulebook governs all new screens. `finances/page.tsx` and navigation are Hills-touched files: keep AIH-0.2 to removing one leaf and adding a redirect. Report panels belong to the Hills reports work: change definitions and links only.

## Security (`docs/security/`)

No change to the authorisation core. Regenerate the endpoint inventory and extend `accessPolicy.ts` for the new routes and permissions. Supplier payment details keep their existing protection.

## Storage

New prefixes follow `docs/storage/r2-setup.md`; add them to provisioning.
