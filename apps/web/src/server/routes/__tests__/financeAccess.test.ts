// @vitest-environment node
/**
 * financeAccess.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-10 (D-04, X-01; Part 5 §1).
 *
 * The finance route matrix, read from the real router source: every finance route carries a finance access rule, and
 * with `finance.v2.permissions` on the real middleware refuses the people the plan says it must. The rest of the gate
 * behaviour (all roles, both flag positions) is covered by routeContract.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { collectAll, parseGate, type ExpressEndpoint } from '../../../../test/security/endpointInventory'
import { requireFinancePermission, mayDoFinance } from '@/server/middleware/verifyPermission'
import { FINANCE_GATES, canPassFinanceGate, type FinanceGate } from '@shared/types/permissions'
import type { UserRole } from '@shared/types/roles'

const flag = vi.hoisted(() => ({ isFinanceV2: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: flag.isFinanceV2 }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

const { express } = collectAll(process.cwd())
const key = (e: ExpressEndpoint) => `${e.method} ${e.fullPath}`
const gateOf = (e: ExpressEndpoint): FinanceGate | null => {
  for (const mw of e.middleware) {
    const spec = parseGate(mw, new Map())
    if (spec?.kind === 'finance') return spec.gate as FinanceGate
  }
  return null
}

/** Finance routes: the whole of these two routers … */
// [P2] finance-ledger (chart of accounts, posting map) and finance-accounts (payment-accounts registry) are finance routers too.
const WHOLE_ROUTERS = /^\/api\/(finances|payroll|finance-ledger|finance-accounts)(\/|$)/
/** … except these, which act on the caller's own record or name no data. */
const SELF_SERVICE = new Set([
  'GET /api/finances/access',
  'GET /api/payroll/my-payslips',
  'GET /api/payroll/my-salary',
  'GET /api/payroll/payslips/:id/download',
])
/** … and the finance routes that live in other routers. */
const ELSEWHERE: Record<string, FinanceGate> = {
  'GET /api/hr/loans': 'loan.list',
  'PATCH /api/hr/loans/:id/approve': 'loan.decide',
  'PATCH /api/hr/loans/:id/reject': 'loan.decide',
  'PATCH /api/hr/loans/:id/disburse': 'loan.disburse',
  'PATCH /api/hr/loans/:id/repay': 'loan.recordRepayment',
  'PUT /api/hr/:id/salary': 'salaryStructure.manage',
  'POST /api/hr/:id/allowances': 'salaryStructure.manage',
  'DELETE /api/hr/allowances/:allowanceId': 'salaryStructure.manage',
  'GET /api/library/fines': 'libraryFine.report',
  'PATCH /api/library/fines/:id/clear': 'libraryFine.clearClosed',
  'GET /api/library/fine-waivers': 'fineWaiver.list',
  'PATCH /api/library/fine-waivers/:id/approve': 'fineWaiver.decide',
  'PATCH /api/library/fine-waivers/:id/reject': 'fineWaiver.decide',
  'POST /api/assets/requests/:id/advances': 'advance.record',
  'PATCH /api/assets/advances/:id/reconcile': 'advance.reconcile',
  'PATCH /api/assets/advances/:id/write-off': 'advance.writeOff',
  'POST /api/assets/advances/:id/reconciliations': 'advance.reconcileItems', // [P4-08]
  'PATCH /api/settings/finance': 'financeConfig.manage',
}

const financeRoutes = express.filter((e) => (WHOLE_ROUTERS.test(e.fullPath) && !SELF_SERVICE.has(key(e))) || key(e) in ELSEWHERE)
const writes = financeRoutes.filter((e) => e.method !== 'GET')

type User = { uid: string; role: UserRole; superUser?: boolean }
async function ask(gate: FinanceGate, user: User | undefined) {
  let status = 200
  let body: unknown
  let passed = false
  const res = {
    status(code: number) { status = code; return this },
    json(value: unknown) { body = value; return this },
  }
  await requireFinancePermission(gate)({ user } as never, res as never, () => { passed = true })
  return { passed, status, body }
}

beforeEach(() => {
  flag.isFinanceV2.mockReset()
  flag.isFinanceV2.mockResolvedValue(true)
})

describe('finance route matrix', () => {
  it('finds the finance routes', () => {
    expect(financeRoutes.length).toBeGreaterThan(70)
    const found = new Set(financeRoutes.map(key))
    expect(Object.keys(ELSEWHERE).filter((k) => !found.has(k))).toEqual([])
  })

  it('every finance route is decided by a finance access rule', () => {
    expect(financeRoutes.filter((e) => gateOf(e) === null).map(key)).toEqual([])
  })

  it('the routes outside the finance routers use the rule listed for them', () => {
    const wrong = financeRoutes.filter((e) => key(e) in ELSEWHERE && gateOf(e) !== ELSEWHERE[key(e)]).map(key)
    expect(wrong).toEqual([])
  })

  it('every self-service exception still exists', () => {
    const all = new Set(express.map(key))
    expect([...SELF_SERVICE].filter((k) => !all.has(k))).toEqual([])
  })
})

describe('with finance.v2.permissions on', () => {
  it.each([
    ['Admin', { uid: 'u', role: 'admin' } as User],
    ['the super user whose role is Admin', { uid: 'u', role: 'admin', superUser: true } as User],
  ])('%s is refused every finance write', async (_who, user) => {
    const allowed: string[] = []
    for (const e of writes) if ((await ask(gateOf(e)!, user)).passed) allowed.push(key(e))
    expect(writes.length).toBeGreaterThan(40)
    expect(allowed).toEqual([])
  })

  it.each<FinanceGate>([
    'payment.record', 'libraryFine.receive', 'expense.create', 'expense.markPaid', 'loan.disburse',
    'loan.recordRepayment', 'payroll.run', 'payroll.lock', 'advance.record', 'advance.reconcile',
  ])('High Rank cannot do %s', async (gate) => {
    expect((await ask(gate, { uid: 'u', role: 'high_rank' })).status).toBe(403)
  })

  it.each<FinanceGate>([
    'expense.approve', 'expense.reject', 'payroll.approve', 'loan.decide', 'fineWaiver.decide', 'advance.writeOff',
    'mapping.decide', 'financialAccount.approve',
  ])(
    'Finance cannot decide its own work: %s',
    async (gate) => {
      expect((await ask(gate, { uid: 'u', role: 'finance' })).status).toBe(403)
      expect((await ask(gate, { uid: 'u', role: 'high_rank' })).passed).toBe(true)
    },
  )

  it('a student passes only the rules that are limited to their own record', async () => {
    const passed = (Object.keys(FINANCE_GATES) as FinanceGate[]).filter((g) => canPassFinanceGate(g, { role: 'student' }, true))
    expect(passed.sort()).toEqual(
      ['balance.view', 'credit.view', 'feeStructure.view', 'installment.view', 'invoice.view', 'receipt.view'],
    )
  })

  it('the guardian portal passes no finance rule, whichever way the flag stands', () => {
    for (const gate of Object.keys(FINANCE_GATES) as FinanceGate[]) {
      expect(canPassFinanceGate(gate, { role: 'parent' }, true)).toBe(false)
      expect(canPassFinanceGate(gate, { role: 'parent' }, false)).toBe(false)
    }
  })

  it('a refusal says which permissions would pass', async () => {
    const refusal = await ask('payment.record', { uid: 'u', role: 'admin' })
    expect(refusal.body).toMatchObject({ requiredAny: ['finance.recordPayment'], role: 'admin' })
  })
})

describe('with finance.v2.permissions off', () => {
  beforeEach(() => flag.isFinanceV2.mockResolvedValue(false))

  it('Admin and the super user keep what they could do before', async () => {
    expect((await ask('payment.record', { uid: 'u', role: 'admin' })).passed).toBe(true)
    expect((await ask('expense.approve', { uid: 'u', role: 'admin' })).passed).toBe(true)
    expect((await ask('payroll.run', { uid: 'u', role: 'admin', superUser: true })).passed).toBe(true)
  })

  it('roles that had no access still have none', async () => {
    for (const role of ['lower_rank', 'academic', 'exam_officer', 'parent'] satisfies UserRole[]) {
      expect((await ask('payment.record', { uid: 'u', role })).status).toBe(403)
    }
  })
})

describe('when the flag cannot be read', () => {
  it('nobody is let through', async () => {
    flag.isFinanceV2.mockRejectedValue(new Error('database unreachable'))
    const answer = await ask('payment.record', { uid: 'u', role: 'finance' })
    expect(answer.passed).toBe(false)
    expect(answer.status).toBe(500)
    await expect(mayDoFinance({ role: 'finance' }, 'payment.record')).rejects.toThrow('database unreachable')
  })

  it('an unauthenticated caller is refused before the flag is read', async () => {
    expect((await ask('payment.record', undefined)).status).toBe(401)
    expect(flag.isFinanceV2).not.toHaveBeenCalled()
  })
})
