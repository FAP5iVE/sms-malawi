# HR-2 Staff Documents and Teacher Credentials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Keep staff documents privately with expiry dates, and make teacher licence rules the same on create and edit.

**Architecture:** `StaffDocument` points at a `lib/storage` file id. Bytes stay behind the existing `/api/files/:id` proxy with an object check.

**Spec:** `../02-data-model.md` (HR-2), `../04-permissions-and-api.md` "Documents", `../05-screens.md` 1.3 and 5. Also `docs/storage/r2-bucket-operations.md`.

## Global Constraints

See `../README.md`. No file is ever public. Documents are archived, never deleted.

## Review Focus

- A 0-byte or renamed `.exe` upload: refused by type and size, not by file name.
- Upload succeeds and saving the record fails: the file is not left readable by anyone.
- A former staff member's documents stay readable by HR.
- A medical certificate is invisible to someone with only `viewAnyProfile`.
- A licence with no expiry date is refused at create and at edit.

---

### Task 1: Storage prefixes and schema

**Files:**
- Modify: `apps/web/src/lib/storage.ts` (`FILE_PREFIX`, location map, `READ_ROLES`, `UPLOAD_POLICY`), `packages/shared/constants/storage.ts`, `prisma/schema.prisma`
- Create: `prisma/migrations/<ts>_hr_documents/migration.sql`
- Test: `lib/__tests__/storage.test.ts` (extend)

**Interfaces:**
- Produces: prefixes `staff_document` and `staff_medical` in the private `hr` bucket, folders `documents` and `medical`; `READ_ROLES` `['admin','high_rank','hr','__self']`; PDF, JPEG, PNG up to 10 MB. `staff_contract` stays for contracts; its `READ_ROLES` changes from `['admin','hr']` to the same list.

- [ ] **Step 1: Write the failing tests:** the two prefixes are private; `.exe` and 11 MB are refused; parents and students cannot read them.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** prefixes, then the model and `EmploymentContract.documentId` from `02-data-model.md`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): private staff document storage`

### Task 2: Document service and routes

**Files:**
- Create: `server/services/hr/documentService.ts`, `server/routes/hr/documents.ts`, `packages/shared/schemas/hr/documents.ts`
- Modify: `app/api/files/[fileId]/route.ts` (owner lookup through `StaffDocument.fileId`, then `documentService.canRead` as the object check, as assignment files do; `staff_` non-PDF files are sent as attachments), `test/security/accessPolicy.ts`
- Test: `server/__integration__/hr/documents.itest.ts`

**Interfaces:**
- Produces:
  - `createUploadTicket(staffId, category, request, actor)` wrapping `createDirectUploadTicket(prefix, request)`; the route uses `rateLimit('upload-ticket')`
  - `addDocument(staffId, input: { category, title, fileId, issuedOn?, expiresOn? }, actor)` (checks the file exists and has the right prefix and owner)
  - `archiveDocument(docId, reason, actor)`
  - `listDocuments(staffId, viewer): Promise<StaffDocumentDTO[]>`
  - `canRead(user, fileId): Promise<boolean>`

- [ ] **Step 1: Write the failing tests:** a teacher reads their own contract and not a colleague's (404); CASE category is hidden from self and from hr without `manageDiscipline`; MEDICAL needs `viewStaffSensitive`; a `fileId` uploaded for another person is refused; self upload allows MEDICAL only; opening a medical file writes `hr.sensitive_viewed`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** MEDICAL uses `staff_medical`, everything else `staff_document` (contracts `staff_contract`).
- [ ] **Step 4: Run**, regenerate the inventory. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): staff documents with object-level access`

### Task 3: Documents tab and My documents

**Files:**
- Create: `components/hr/profile/DocumentsTab.tsx`, `components/hr/profile/dialogs/UploadDocumentDialog.tsx`, `components/hr/self/SelfDocumentsTab.tsx`, `hooks/hr/useDocuments.ts`
- Modify: `components/hr/profile/dialogs/ContractDialog.tsx` (attach a signed contract), `app/(auth)/hr/[id]/page.tsx`, `app/(auth)/my-hr/page.tsx`
- Test: `components/hr/profile/__tests__/DocumentsTab.test.tsx`

- [ ] **Step 1: Write the failing tests:** grouped by category with "Expires 3 Mar 2027" or "Expired"; archive needs a reason; upload shows progress and a failed upload keeps the chosen title.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `lib/directUpload.ts`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): documents on profile and My HR`

### Task 4: One teacher credential rule

**Files:**
- Create: `packages/shared/schemas/hr/teaching.ts`
- Modify: `packages/shared/schemas/hr/employment.ts`, `server/services/hr/employmentService.ts`, `components/hr/directory/addStaffSteps/JobStep.tsx`, `components/hr/profile/dialogs/EditStaffDialog.tsx`
- Test: `packages/shared/schemas/__tests__/teaching.test.ts`

**Interfaces:**
- Consumes: the existing columns `isTeaching, tcmRegistrationNo, tcmLicenceNo, tcmLicenceExpiry, highestQualification, qualificationProgram, trainingRoute, qualifiedSubjects` (no new columns)
- Rule: a teaching licence lasts 3 years (Teachers Council), so `tcmLicenceExpiry` may not be more than 3 years after today
- Produces: `teachingIssues(v: TeachingFields): { path: string; message: string }[]`, used by the create schema, and `assertTeachingComplete(merged: TeachingFields): void` (throws `HrError(400,'VALIDATION')`), used by `updateStaff` on the merged record when the edit touches a teaching field

Today the licence is required only on create, so turning "Teaches classes" on by editing skips it. U-08 removes the reason for that exception (there are no older records).

- [ ] **Step 1: Write the failing tests**

```ts
it('turning teaching on by edit without a licence is 400', …)        // details.tcmLicenceNo and details.tcmLicenceExpiry
it('a licence number without an expiry date is refused on both paths', …)
it('turning teaching off clears licence, route and subjects, and the audit keeps the old values', …)
it('an edit that touches no teaching field is not blocked', …)
it('an expiry more than 3 years ahead is refused', …)
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** and remove the create-only check from `CreateStaffSchema`. Data import's staff importer uses the same rule. Once exam hardening EX-10 has merged, qualified subjects refer to `Subject` ids.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): same teacher rules on create and edit`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
