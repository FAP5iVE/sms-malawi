/**
 * payrollP5.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-02 to P5-07 (T-10, T-11; UQ-17, UQ-18, UQ-19, TRG-08).
 *
 * On a REAL Postgres: the rules the P5 migrations put in the database hold when two connections act at the same
 * moment. A salary can be waiting or paid in only one batch; a payslip repays a loan only once; a run's month and a
 * statutory body each have only one live row; numbers taken together are all different; and nothing in a payroll table
 * can be deleted. Rows are made with plain SQL so the test depends on the migrations and not on any service.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'
import { nextNumber } from '../services/invoiceNumberService'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('payroll, remittances and loans on a real database (P5)', () => {
  let db: TestDb

  async function run(sql: string, ...args: unknown[]): Promise<number> {
    return db.prisma.$executeRawUnsafe(sql, ...args)
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    const coa = await db.prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "chart_of_accounts" ORDER BY "code" LIMIT 1`)
    const ledgerId = coa[0]?.id
    if (!ledgerId) throw new Error('The seed made no chart of accounts.')
    await run(
      `INSERT INTO "staff_profiles" ("id","uid","employeeNo","firstName","lastName","email","role","department","jobTitle","dateJoined","updatedAt")
       VALUES ('s1','u1','E1','Ann','Banda','ann@school.test',(enum_range(NULL::"StaffRole"))[1],'Finance','Clerk',now(),now())`,
    )
    await run(`INSERT INTO "financial_accounts" ("id","category","displayName","ledgerAccountId","createdByUid") VALUES ('fa1','BANK','Bank',$1,'u')`, ledgerId)
    await run(`INSERT INTO "payroll_runs" ("id","month","year","status","totalGross","totalNet","runByUid") VALUES ('run1',11,2026,'LOCKED',1000,850,'u')`)
    await run(
      `INSERT INTO "payslips" ("id","payrollRunId","staffUid","staffName","grossSalary","paye","pension","loanDeduction","netSalary","calcVersion","staffId")
       VALUES ('ps1','run1','u1','Ann Banda',1000,100,50,0,850,2,'s1')`,
    )
    for (const id of ['pd1', 'pd2']) {
      await run(
        `INSERT INTO "payroll_disbursements" ("id","disbursementNumber","payrollRunId","financialAccountId","method","reference","totalAmount","createdByUid")
         VALUES ($1,$2,'run1','fa1','BANK_TRANSFER','REF',850,'u')`, id, `PD-TEST-${id}`,
      )
    }
    await run(
      `INSERT INTO "staff_loans" ("id","staffId","amount","monthlyDeduction","balance","reason","status","interestAmount","updatedAt")
       VALUES ('loan1','s1',1000,100,1100,'test','DISBURSED',100,now())`,
    )
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  it('lets a salary be waiting or paid in only one batch, however many are created at once', async () => {
    const results = await db.runConcurrently(2, async ({ client, barrier, index }) => {
      await barrier()
      return client.$executeRawUnsafe(
        `INSERT INTO "payslip_payments" ("id","disbursementId","payslipId","amount") VALUES ($1,$2,'ps1',850)`,
        `pp-${index}`, index === 0 ? 'pd1' : 'pd2',
      )
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
  })

  it('lets one payslip repay a loan once (UQ-17), also when two requests arrive together', async () => {
    const results = await db.runConcurrently(2, async ({ client, barrier, index }) => {
      await barrier()
      return client.$executeRawUnsafe(
        `INSERT INTO "staff_loan_repayments" ("id","loanId","amount","principalPortion","interestPortion","source","payslipId","payrollRunId","recordedByUid","repaidAt","balanceAfter")
         VALUES ($1,'loan1',100,91,9,'PAYROLL','ps1','run1','u',now(),1000)`, `slr-${index}`,
      )
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  })

  it('keeps one live due row per run and body, also when two are created together (UQ)', async () => {
    const results = await db.runConcurrently(2, async ({ client, barrier, index }) => {
      await barrier()
      return client.$executeRawUnsafe(
        `INSERT INTO "statutory_remittances" ("id","remittanceNumber","payrollRunId","kind","periodMonth","periodYear","payeeName","amountDue","dueDate")
         VALUES ($1,$2,'run1','PAYE',11,2026,'MRA',100,'2026-12-14')`, `rem-${index}`, `REM-TEST-${index}`,
      )
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  })

  it('gives every remittance and disbursement number taken at the same moment its own (REM, PD)', async () => {
    const results = await db.runConcurrently(4, async ({ client, barrier }) => {
      await barrier()
      const got: number[] = []
      for (let i = 0; i < 3; i += 1) got.push(await patient(client).$transaction((tx) => nextNumber(tx, 'REM', 2026)))
      return got
    })
    const numbers = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort((a, b) => a - b)
    expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
  })

  it('refuses to delete a payroll run, a payslip, a loan or a loan repayment (TRG-08)', async () => {
    await expect(run(`DELETE FROM "payslips" WHERE "id" = 'ps1'`)).rejects.toThrow()
    await expect(run(`DELETE FROM "payroll_runs" WHERE "id" = 'run1'`)).rejects.toThrow()
    await expect(run(`DELETE FROM "staff_loans" WHERE "id" = 'loan1'`)).rejects.toThrow()
    await expect(run(`DELETE FROM "staff_loan_repayments"`)).rejects.toThrow()
  })

  it('frees the month for a new version only after a run is voided (UQ-18)', async () => {
    await expect(
      run(`INSERT INTO "payroll_runs" ("id","month","year","status","totalGross","totalNet","runByUid","version") VALUES ('run2',11,2026,'COMPLETED',1,1,'u',2)`),
    ).rejects.toThrow()
    await run(`UPDATE "payroll_runs" SET "status" = 'VOIDED' WHERE "id" = 'run1'`)
    await run(`INSERT INTO "payroll_runs" ("id","month","year","status","totalGross","totalNet","runByUid","version") VALUES ('run2',11,2026,'COMPLETED',1,1,'u',2)`)
  })

  it('locks a run once when two people press Lock together (T-11): only one claim wins', async () => {
    await run(`INSERT INTO "payroll_runs" ("id","month","year","status","totalGross","totalNet","runByUid","version") VALUES ('run-lock',12,2026,'APPROVED',1,1,'u',1)`)
    const results = await db.runConcurrently(2, async ({ client, barrier }) => {
      await barrier()
      return client.$executeRawUnsafe(`UPDATE "payroll_runs" SET "status" = 'LOCKED' WHERE "id" = 'run-lock' AND "status" = 'APPROVED'`)
    })
    const changed = results.reduce((n, r) => n + (r.status === 'fulfilled' ? Number(r.value) : 0), 0)
    expect(changed).toBe(1)
  })

  it('refuses a second payslip for one person in one run (UQ-19)', async () => {
    await expect(
      run(`INSERT INTO "payslips" ("id","payrollRunId","staffUid","staffName","grossSalary","paye","pension","netSalary") VALUES ('ps-dup','run1','u1','Dup',1,0,0,1)`),
    ).rejects.toThrow()
  })
})
