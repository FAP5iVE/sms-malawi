/*
 * apps/web/src/server/services/assetService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [R-PHASE]: R20 — Assets & Inventory Management
 * [PURPOSE]: Business logic for the assets domain (prisma/schema.prisma
 *   Asset/AssetAssignment/AssetRequest models, same phase). Structure
 *   mirrors libraryService.ts (catalog CRUD + issue/return lifecycle) and
 *   the requisition half mirrors libraryWorkflowService.ts's
 *   recommendation flow (submit → approve/reject, optionally fulfil).
 *
 *   Deliberately out of scope this phase (see permissions.ts's assets.*
 *   doc comment): posting acquisition cost / depreciation to the general
 *   ledger via accountingService.ts. acquisitionCost is stored on Asset
 *   for reporting only — it does not create AccountEntry rows. Wiring
 *   that up is a real, separate accounting-correctness piece of work and
 *   isn't done silently half-right here.
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (Asset/AssetAssignment/
 *   AssetRequest — same phase), packages/shared/schemas/assets.ts (same
 *   phase)
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import * as auditService from '@/server/services/auditService'
import { assertNotSelfReview, assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as settingsService from '@/server/services/settingsService'
import { FinancialError, runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as algolia from '@/server/services/algoliaService'
import type { UserRole } from '@shared/types/roles'
import type { Decimal } from '@prisma/client/runtime/library'
import type {
  CreateAssetInput, UpdateAssetInput, MarkAssetConditionInput, DisposeAssetInput,
  AllocateAssetInput, ReturnAssetInput, CreateAssetRequestInput,
  ReviewAssetRequestInput, RejectAssetRequestInput,
  RecordAdvanceInput, ReconcileAdvanceInput, WriteOffAdvanceInput,
} from '@shared/schemas/assets'

// [PRODUCTION NOTE] Prisma's Decimal serializes to a STRING via its own
// toJSON(), not a number — matches the exact toNumber() precedent in
// examService.ts. Without this, acquisitionCost silently becomes a string
// on the wire despite the ApiAsset type declaring it a number.
function toNumber(v: Decimal | number | null | undefined): number | undefined {
  if (v === null || v === undefined) return undefined
  return typeof v === 'number' ? v : Number(v)
}

function serializeAsset<T extends { acquisitionCost: Decimal | number | null }>(asset: T) {
  return { ...asset, acquisitionCost: toNumber(asset.acquisitionCost) }
}

// [HC-3.4] The fields the asset's History tab shows. Their old values go into the audit entry, and the entry is
// saved in the same transaction as the change.
const HISTORY_SELECT = { id: true, condition: true, status: true, location: true } as const

// [ALGOLIA ROLLOUT — Tier 1/2 item 11] Shared by every write below —
// one mapping from an Asset Prisma row to the search record.
function toAlgoliaAsset(asset: {
  id: string; name: string; serialNumber: string | null; location: string | null
  category: string; status: string; acquisitionDate: Date | null; acquisitionCost: Decimal | number | null
}): algolia.AlgoliaAsset {
  return {
    objectID:        asset.id,
    name:            asset.name,
    serialNumber:    asset.serialNumber,
    location:        asset.location,
    category:        asset.category,
    status:          asset.status,
    acquisitionDate: asset.acquisitionDate ? asset.acquisitionDate.toISOString() : null,
    acquisitionCost: asset.acquisitionCost === null ? null : Number(asset.acquisitionCost),
  }
}

// ─── REGISTER (catalog) ─────────────────────────────────

export async function listAssets(filters: {
  category?: string; status?: string; condition?: string; search?: string
  sortBy?: 'name' | 'category' | 'acquisitionDate' | 'acquisitionCost'
  sortDir?: 'asc' | 'desc'
} = {}) {
  return prisma.asset.findMany({
    where: {
      ...(filters.category ? { category: filters.category as never } : {}),
      ...(filters.status   ? { status: filters.status as never } : {}),
      ...(filters.condition ? { condition: filters.condition as never } : {}),
      ...(filters.search   ? {
        OR: [
          { name:         { contains: filters.search, mode: 'insensitive' } },
          { serialNumber: { contains: filters.search, mode: 'insensitive' } },
          { location:     { contains: filters.search, mode: 'insensitive' } },
        ]
      } : {}),
    },
    orderBy: { [filters.sortBy ?? 'name']: filters.sortDir ?? 'asc' },
    // [ALGOLIA ROLLOUT — Tier 1/2 item 11, unrelated to Algolia itself]
    // This was an unbounded findMany with no cap at all — fine at today's
    // inventory size, but a query with no ceiling only gets slower as the
    // asset register grows. A generous cap, not real pagination — if this
    // school's inventory ever approaches it, that's the actual signal to
    // build real pagination here (or finish moving this screen onto the
    // `assets` Algolia index, which owns its own pagination).
    take: 2000,
  }).then(rows => rows.map(serializeAsset))
}

export async function getAssetById(id: string) {
  const asset = await prisma.asset.findUnique({
    where: { id },
    include: {
      assignments: { orderBy: { assignedAt: 'desc' }, take: 20 },
    },
  })
  return asset ? serializeAsset(asset) : null
}

export async function createAsset(data: CreateAssetInput, actorUid: string, actorRole: UserRole) {
  const asset = await prisma.asset.create({
    data: {
      name:            data.name,
      category:        data.category,
      description:     data.description ?? null,
      serialNumber:    data.serialNumber ? data.serialNumber : null,
      quantity:        data.quantity,
      condition:       data.condition,
      location:        data.location ?? null,
      acquisitionDate: data.acquisitionDate ? new Date(data.acquisitionDate) : null,
      acquisitionCost: data.acquisitionCost ?? null,
      supplier:        data.supplier ?? null,
      warrantyExpiry:  data.warrantyExpiry ? new Date(data.warrantyExpiry) : null,
      notes:           data.notes ?? null,
      createdByUid:    actorUid,
    },
  })
  await auditService.log({
    action: 'asset.create', entityType: 'Asset', entityId: asset.id,
    actorUid, actorRole,
    metadata: { after: { name: asset.name, category: asset.category, quantity: asset.quantity, condition: asset.condition, status: asset.status, location: asset.location } },
  })
  logger.info({ event: 'asset.create', assetId: asset.id, actorUid })
  void algolia.indexAsset(toAlgoliaAsset(asset))
  return serializeAsset(asset)
}

export async function updateAsset(id: string, data: UpdateAssetInput, actorUid: string, actorRole: UserRole) {
  const existing = await prisma.asset.findUnique({ where: { id }, select: HISTORY_SELECT })
  if (!existing) throw Object.assign(new Error('Asset not found.'), { status: 404 })

  const asset = await prisma.$transaction(async (tx) => {
    const row = await tx.asset.update({
    where: { id },
    data: {
      ...(data.name            !== undefined ? { name: data.name } : {}),
      ...(data.category        !== undefined ? { category: data.category } : {}),
      ...(data.description     !== undefined ? { description: data.description } : {}),
      ...(data.serialNumber    !== undefined ? { serialNumber: data.serialNumber ? data.serialNumber : null } : {}),
      ...(data.quantity        !== undefined ? { quantity: data.quantity } : {}),
      ...(data.condition       !== undefined ? { condition: data.condition } : {}),
      ...(data.location        !== undefined ? { location: data.location } : {}),
      ...(data.acquisitionDate !== undefined ? { acquisitionDate: data.acquisitionDate ? new Date(data.acquisitionDate) : null } : {}),
      ...(data.acquisitionCost !== undefined ? { acquisitionCost: data.acquisitionCost } : {}),
      ...(data.supplier        !== undefined ? { supplier: data.supplier } : {}),
      ...(data.warrantyExpiry  !== undefined ? { warrantyExpiry: data.warrantyExpiry ? new Date(data.warrantyExpiry) : null } : {}),
      ...(data.notes           !== undefined ? { notes: data.notes } : {}),
    },
    })
    await auditService.log({
      action: 'asset.update', entityType: 'Asset', entityId: row.id,
      actorUid, actorRole,
      metadata: {
        before: { condition: existing.condition, status: existing.status, location: existing.location },
        after: data as Record<string, unknown>,
      },
    }, tx)
    return row
  })
  void algolia.updateAsset(toAlgoliaAsset(asset))
  return serializeAsset(asset)
}

export async function markCondition(id: string, data: MarkAssetConditionInput, actorUid: string, actorRole: UserRole) {
  const existing = await prisma.asset.findUnique({ where: { id }, select: HISTORY_SELECT })
  if (!existing) throw Object.assign(new Error('Asset not found.'), { status: 404 })

  const asset = await prisma.$transaction(async (tx) => {
    const row = await tx.asset.update({
      where: { id },
      data: { condition: data.condition, notes: data.notes ?? undefined },
    })
    await auditService.log({
      action: 'asset.markCondition', entityType: 'Asset', entityId: row.id,
      actorUid, actorRole,
      metadata: { before: { condition: existing.condition }, after: { condition: data.condition, notes: data.notes } },
    }, tx)
    return row
  })
  return serializeAsset(asset)
}

export async function disposeAsset(id: string, data: DisposeAssetInput, actorUid: string, actorRole: UserRole) {
  const existing = await prisma.asset.findUnique({
    where: { id },
    select: { id: true, status: true },
  })
  if (!existing) throw Object.assign(new Error('Asset not found.'), { status: 404 })
  if (existing.status === 'ALLOCATED') {
    throw Object.assign(
      new Error('This asset is currently allocated — return it before marking it disposed.'),
      { status: 409 },
    )
  }

  const asset = await prisma.$transaction(async (tx) => {
    const row = await tx.asset.update({
      where: { id },
      data: { status: 'DISPOSED', notes: data.notes ?? undefined },
    })
    await auditService.log({
      action: 'asset.dispose', entityType: 'Asset', entityId: row.id,
      actorUid, actorRole,
      metadata: { before: { status: existing.status }, after: { status: 'DISPOSED', notes: data.notes } },
    }, tx)
    return row
  })
  logger.info({ event: 'asset.dispose', assetId: asset.id, actorUid })
  void algolia.updateAsset({ objectID: asset.id, status: asset.status })
  return serializeAsset(asset)
}

// ─── ALLOCATION / CUSTODY ────────────────────────────────

export async function allocateAsset(assetId: string, data: AllocateAssetInput, actorUid: string, actorRole: UserRole) {
  const asset = await prisma.asset.findUnique({ where: { id: assetId }, select: { id: true, status: true, quantity: true } })
  if (!asset) throw Object.assign(new Error('Asset not found.'), { status: 404 })
  if (asset.status === 'DISPOSED') {
    throw Object.assign(new Error('This asset has been disposed and cannot be allocated.'), { status: 409 })
  }
  if (asset.status === 'ALLOCATED') {
    throw Object.assign(new Error('This asset is already allocated — return it first before reassigning.'), { status: 409 })
  }

  if (data.assignedToType === 'STAFF' && data.staffId) {
    const staff = await prisma.staffProfile.findUnique({ where: { id: data.staffId }, select: { id: true } })
    if (!staff) throw Object.assign(new Error('Staff member not found.'), { status: 400 })
  }

  const [assignment, updatedAsset] = await prisma.$transaction(async (tx) => {
    const created = await tx.assetAssignment.create({
      data: {
        assetId,
        assignedToType:   data.assignedToType,
        staffId:          data.assignedToType === 'STAFF' ? data.staffId : null,
        departmentOrRoom: data.assignedToType !== 'STAFF' ? data.departmentOrRoom : null,
        quantity:         data.quantity,
        assignedByUid:    actorUid,
        notes:            data.notes ?? null,
      },
    })
    const row = await tx.asset.update({ where: { id: assetId }, data: { status: 'ALLOCATED' } })
    // [HC-3.4] The asset's own entry; the custody entry below is unchanged.
    await auditService.log({
      action: 'asset.allocate', entityType: 'Asset', entityId: assetId,
      actorUid, actorRole, metadata: { before: { status: asset.status }, after: { status: 'ALLOCATED' } },
    }, tx)
    return [created, row] as const
  })

  await auditService.log({
    action: 'asset.allocate', entityType: 'AssetAssignment', entityId: assignment.id,
    actorUid, actorRole,
    metadata: { after: { assetId, assignedToType: data.assignedToType, staffId: data.staffId, departmentOrRoom: data.departmentOrRoom } },
  })
  logger.info({ event: 'asset.allocate', assetId, assignmentId: assignment.id, actorUid })
  void algolia.updateAsset({ objectID: updatedAsset.id, status: updatedAsset.status })
  return assignment
}

export async function returnAsset(assignmentId: string, data: ReturnAssetInput, actorUid: string, actorRole: UserRole) {
  const assignment = await prisma.assetAssignment.findUnique({
    where: { id: assignmentId },
    select: { id: true, assetId: true, status: true },
  })
  if (!assignment) throw Object.assign(new Error('Assignment not found.'), { status: 404 })
  if (assignment.status !== 'ACTIVE') {
    throw Object.assign(new Error('This assignment has already been returned.'), { status: 409 })
  }

  const newAssetStatus = data.conditionOnReturn === 'DAMAGED' ? 'UNDER_REPAIR' : 'IN_STORE'

  const [updated, updatedAsset] = await prisma.$transaction(async (tx) => {
    const previous = await tx.asset.findUnique({ where: { id: assignment.assetId }, select: HISTORY_SELECT })
    const returned = await tx.assetAssignment.update({
      where: { id: assignmentId },
      data: {
        status:            'RETURNED',
        returnedAt:        new Date(),
        conditionOnReturn: data.conditionOnReturn ?? null,
        notes:             data.notes ?? undefined,
      },
    })
    const row = await tx.asset.update({
      where: { id: assignment.assetId },
      data: {
        status:    newAssetStatus,
        ...(data.conditionOnReturn ? { condition: data.conditionOnReturn } : {}),
      },
    })
    await auditService.log({
      action: 'asset.return', entityType: 'Asset', entityId: assignment.assetId,
      actorUid, actorRole,
      metadata: {
        before: { status: previous?.status, condition: previous?.condition },
        after: { status: row.status, condition: row.condition },
      },
    }, tx)
    return [returned, row] as const
  })

  await auditService.log({
    action: 'asset.return', entityType: 'AssetAssignment', entityId: updated.id,
    actorUid, actorRole, metadata: { after: { conditionOnReturn: data.conditionOnReturn } },
  })
  void algolia.updateAsset({ objectID: updatedAsset.id, status: updatedAsset.status })
  return updated
}

export async function listAssignments(filters: { assetId?: string; staffId?: string; status?: string; departmentOrRoom?: string } = {}) {
  const rows = await prisma.assetAssignment.findMany({
    where: {
      ...(filters.assetId         ? { assetId: filters.assetId } : {}),
      ...(filters.staffId         ? { staffId: filters.staffId } : {}),
      ...(filters.status          ? { status: filters.status as never } : {}),
      ...(filters.departmentOrRoom ? { departmentOrRoom: { contains: filters.departmentOrRoom, mode: 'insensitive' } } : {}),
    },
    include: { asset: true },
    orderBy: { assignedAt: 'desc' },
  })
  return rows.map(r => ({ ...r, asset: serializeAsset(r.asset) }))
}

/**
 * Every room/department with at least one currently-active assignment,
 * and what's in each — the "what's in Room X" / "what does the Science
 * Department hold" view. Grouped in JS rather than a Prisma groupBy since
 * we need the full asset list per group, not just counts.
 */
export async function listRoomInventory() {
  const active = await prisma.assetAssignment.findMany({
    where: { status: 'ACTIVE', assignedToType: { in: ['ROOM', 'DEPARTMENT'] } },
    include: { asset: true },
    orderBy: { departmentOrRoom: 'asc' },
  })
  const grouped = new Map<string, { departmentOrRoom: string; assignedToType: string; items: ReturnType<typeof serializeAsset>[] }>()
  for (const a of active) {
    const key = `${a.assignedToType}:${a.departmentOrRoom ?? 'Unspecified'}`
    if (!grouped.has(key)) {
      grouped.set(key, { departmentOrRoom: a.departmentOrRoom ?? 'Unspecified', assignedToType: a.assignedToType, items: [] })
    }
    grouped.get(key)!.items.push(serializeAsset(a.asset))
  }
  return Array.from(grouped.values())
}

/** Everything currently (and previously) assigned to one staff member — self-service "my assigned items". */
export async function listMyAssignments(staffId: string) {
  const rows = await prisma.assetAssignment.findMany({
    where: { staffId },
    include: { asset: true },
    orderBy: { assignedAt: 'desc' },
  })
  return rows.map(r => ({ ...r, asset: serializeAsset(r.asset) }))
}

// ─── REQUISITION WORKFLOW ────────────────────────────────

export async function createAssetRequest(data: CreateAssetRequestInput, actorUid: string, actorRole: UserRole) {
  const request = await prisma.assetRequest.create({
    data: {
      requestedByUid: actorUid,
      title:          data.title,
      category:       data.category,
      quantity:       data.quantity,
      department:     data.department ?? null,
      justification:  data.justification ?? null,
    },
  })
  await auditService.log({
    action: 'assetRequest.create', entityType: 'AssetRequest', entityId: request.id,
    actorUid, actorRole, metadata: { after: { title: request.title, category: request.category, quantity: request.quantity } },
  })
  return request
}

export async function listAssetRequests(filters: { status?: string; requestedByUid?: string; department?: string } = {}) {
  const rows = await prisma.assetRequest.findMany({
    where: {
      ...(filters.status         ? { status: filters.status as never } : {}),
      ...(filters.requestedByUid ? { requestedByUid: filters.requestedByUid } : {}),
      ...(filters.department     ? { department: { contains: filters.department, mode: 'insensitive' } } : {}),
    },
    include: { fulfilledAsset: true },
    orderBy: { createdAt: 'desc' },
  })
  return rows.map(r => ({ ...r, fulfilledAsset: r.fulfilledAsset ? serializeAsset(r.fulfilledAsset) : null }))
}

/** Pending-request counts grouped by department — the finance/high_rank "queue by department" view. */
export async function getRequestsByDepartment() {
  const rows = await prisma.assetRequest.groupBy({
    by: ['department', 'status'],
    _count: { _all: true },
  })
  return rows.map(r => ({ department: r.department ?? 'Unspecified', status: r.status, count: r._count._all }))
}

export async function approveAssetRequest(id: string, data: ReviewAssetRequestInput, actorUid: string, actorRole: UserRole) {
  const existing = await prisma.assetRequest.findUnique({ where: { id }, select: { id: true, status: true, requestedByUid: true } })
  if (!existing) throw Object.assign(new Error('Request not found.'), { status: 404 })
  if (existing.status !== 'PENDING') {
    throw Object.assign(new Error('This request has already been reviewed.'), { status: 409 })
  }
  // [Issue 7] Requester may not approve their own asset request (Approvals Hub parity).
  assertNotSelfReview(existing.requestedByUid, actorUid, 'asset request')

  const request = await prisma.assetRequest.update({
    where: { id },
    data: {
      status:           data.fulfilledAssetId ? 'FULFILLED' : 'APPROVED',
      reviewedByUid:    actorUid,
      reviewedAt:       new Date(),
      reviewNotes:      data.reviewNotes ?? undefined,
      fulfilledAssetId: data.fulfilledAssetId ?? undefined,
    },
  })
  await auditService.log({
    action: 'assetRequest.approve', entityType: 'AssetRequest', entityId: request.id,
    actorUid, actorRole, metadata: { after: { status: request.status, fulfilledAssetId: data.fulfilledAssetId } },
  })
  return request
}

export async function rejectAssetRequest(id: string, data: RejectAssetRequestInput, actorUid: string, actorRole: UserRole) {
  const existing = await prisma.assetRequest.findUnique({ where: { id }, select: { id: true, status: true, requestedByUid: true } })
  if (!existing) throw Object.assign(new Error('Request not found.'), { status: 404 })
  if (existing.status !== 'PENDING') {
    throw Object.assign(new Error('This request has already been reviewed.'), { status: 409 })
  }
  assertNotSelfReview(existing.requestedByUid, actorUid, 'asset request')

  const request = await prisma.assetRequest.update({
    where: { id },
    data: { status: 'REJECTED', reviewedByUid: actorUid, reviewedAt: new Date(), reviewNotes: data.reviewNotes ?? undefined },
  })
  await auditService.log({
    action: 'assetRequest.reject', entityType: 'AssetRequest', entityId: request.id,
    actorUid, actorRole, metadata: { after: { reviewNotes: data.reviewNotes } },
  })
  return request
}

// ─── PROCUREMENT ADVANCES (R21) ───────────────────────────
// Cash finance advances to a supplier against an APPROVED/FULFILLED
// request, tracked until reconciled or written off. See prisma/schema
// .prisma's AssetAdvance model comment for the deliberate GL-posting
// boundary — these are tracking records, not ledger entries.

function serializeAdvance<T extends { amount: Decimal | number }>(advance: T) {
  return { ...advance, amount: toNumber(advance.amount) as number }
}

export async function recordAdvance(assetRequestId: string, data: RecordAdvanceInput, actorUid: string, actorRole: UserRole) {
  const request = await prisma.assetRequest.findUnique({ where: { id: assetRequestId }, select: { id: true, status: true } })
  if (!request) throw Object.assign(new Error('Request not found.'), { status: 404 })
  if (request.status === 'PENDING' || request.status === 'REJECTED') {
    throw Object.assign(new Error('This request has not been approved yet — approve it before recording an advance against it.'), { status: 409 })
  }

  const advance = await prisma.$transaction(async (tx) => {
    const created = await tx.assetAdvance.create({
      data: {
        assetRequestId,
        supplier:      data.supplier,
        amount:        data.amount,
        advancedByUid: actorUid,
        notes:         data.notes ?? null,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'assetAdvance.record', entityType: 'AssetAdvance', entityId: created.id, actorUid, actorRole,
      after: { assetRequestId, supplier: data.supplier, amount: data.amount, status: 'PENDING' },
    })
    return created
  })
  await auditService.logAfterCommit({
    action: 'assetAdvance.record', entityType: 'AssetAdvance', entityId: advance.id,
    actorUid, actorRole, metadata: { after: { assetRequestId, supplier: data.supplier, amount: data.amount } },
  })
  logger.info({ event: 'assetAdvance.record', advanceId: advance.id, assetRequestId, actorUid })
  return serializeAdvance(advance)
}

/**
 * [P1-08] (A1-OP-16/17) A pending advance is resolved once. The claim moves it only while it is still PENDING, so a
 * second reconcile or write-off (a double click, or two people at once) is refused and cannot overwrite the first.
 */
async function resolveAdvance(
  id: string,
  status: 'RECONCILED' | 'WRITTEN_OFF',
  notes: string | undefined,
  actorUid: string,
  actorRole: UserRole,
  idempotency?: IdempotencyContext,
) {
  // [P1-10] With finance.v2.permissions on, whoever paid the advance out does not also close it.
  const segregate = await settingsService.isFinanceV2('permissions')
  return runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    // [P4-08] An advance paid from a payment account (it has a ledger entry) is closed only through the itemised reconciliation.
    const claim = await tx.assetAdvance.updateMany({
      where: { id, status: 'PENDING', financialAccountId: null },
      data: { status, reconciledByUid: actorUid, reconciledAt: new Date(), notes },
    })
    if (claim.count !== 1) {
      const existing = await tx.assetAdvance.findUnique({ where: { id }, select: { status: true } })
      if (!existing) throw new FinancialError('NOT_FOUND', 404, 'Advance not found.')
      if (existing.status === 'PENDING' || existing.status === 'PARTIALLY_RECONCILED') {
        throw new FinancialError(
          'STATE_CONFLICT', 409,
          'This advance was paid from a payment account. Account for it with the itemised reconciliation (spent, returned, written off).',
          { status: existing.status },
        )
      }
      throw new FinancialError(
        'STATE_CONFLICT', 409, 'This advance has already been resolved.', { status: existing.status },
      )
    }
    const advance = await tx.assetAdvance.findUniqueOrThrow({ where: { id } })
    if (segregate) {
      assertSegregation('SoD-08', await resolvePerson(tx, actorUid), await resolvePerson(tx, advance.advancedByUid),
        status === 'RECONCILED'
          ? 'You recorded this advance, so another authorised user must reconcile it.'
          : 'You recorded this advance, so another authorised user must write it off.')
    }
    await auditService.recordFinancial(tx, {
      action: status === 'RECONCILED' ? 'assetAdvance.reconcile' : 'assetAdvance.writeOff',
      entityType: 'AssetAdvance', entityId: id, actorUid, actorRole, reason: notes,
      before: { status: 'PENDING' },
      after: { status, amount: advance.amount, supplier: advance.supplier, assetRequestId: advance.assetRequestId },
    })
    return serializeAdvance(advance)
  })
}

export async function reconcileAdvance(
  id: string, data: ReconcileAdvanceInput, actorUid: string, actorRole: UserRole,
  options: { idempotency?: IdempotencyContext } = {},
) {
  const advance = await resolveAdvance(
    id, 'RECONCILED', data.notes ?? undefined, actorUid, actorRole, options.idempotency,
  )
  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'assetAdvance.reconcile', entityType: 'AssetAdvance', entityId: id,
      actorUid, actorRole, metadata: { after: { notes: data.notes } },
    })
  }
  return advance
}

export async function writeOffAdvance(
  id: string, data: WriteOffAdvanceInput, actorUid: string, actorRole: UserRole,
  options: { idempotency?: IdempotencyContext } = {},
) {
  const advance = await resolveAdvance(
    id, 'WRITTEN_OFF', data.notes ?? undefined, actorUid, actorRole, options.idempotency,
  )
  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'assetAdvance.writeOff', entityType: 'AssetAdvance', entityId: id,
      actorUid, actorRole, metadata: { after: { notes: data.notes } },
    })
    logger.info({ event: 'assetAdvance.writeOff', advanceId: id, actorUid })
  }
  return advance
}

export async function listAdvances(filters: { assetRequestId?: string; status?: string } = {}) {
  const rows = await prisma.assetAdvance.findMany({
    where: {
      ...(filters.assetRequestId ? { assetRequestId: filters.assetRequestId } : {}),
      ...(filters.status         ? { status: filters.status as never } : {}),
    },
    include: { assetRequest: { select: { title: true, department: true } } },
    orderBy: { advancedAt: 'desc' },
  })
  return rows.map(serializeAdvance)
}

// ─── REPORTS ──────────────────────────────────────────────

// [ALGOLIA ROLLOUT — Tier 1/2 item 11] Bulk seed — same pattern as the
// other entities.
export async function seedAllAssetsToAlgolia(): Promise<algolia.BulkIndexResult> {
  const assets = await prisma.asset.findMany()
  return algolia.bulkIndexAssets(assets.map(toAlgoliaAsset))
}

export async function getInventoryStats() {
  const [byCategory, byStatus, valuation, pendingRequests, outstandingAdvances] = await Promise.all([
    prisma.asset.groupBy({ by: ['category'], _count: { _all: true }, _sum: { quantity: true } }),
    prisma.asset.groupBy({ by: ['status'],   _count: { _all: true } }),
    prisma.asset.aggregate({ _sum: { acquisitionCost: true }, where: { status: { not: 'DISPOSED' } } }),
    prisma.assetRequest.count({ where: { status: 'PENDING' } }),
    prisma.assetAdvance.aggregate({ _sum: { amount: true }, where: { status: 'PENDING' } }),
  ])

  return {
    byCategory: byCategory.map(c => ({ category: c.category, count: c._count._all, totalQuantity: c._sum.quantity ?? 0 })),
    byStatus:   byStatus.map(s => ({ status: s.status, count: s._count._all })),
    totalValuationMWK: Number(valuation._sum.acquisitionCost ?? 0),
    pendingRequests,
    outstandingAdvancesMWK: Number(outstandingAdvances._sum.amount ?? 0),
  }
}