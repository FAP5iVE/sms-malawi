// @vitest-environment node
/**
 * chartOfAccountsSeed.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-01 / P2-02.
 *
 * The chart and the posting map exist twice: as data in the shared package (the seed, the screens) and as SQL in the
 * migrations (databases that already hold rows). This test reads the migration files and fails if the two disagree,
 * and checks the data against its own rules.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  ACCOUNT_CODE_PATTERN, ACCOUNT_MAPPING_RULES, ACCOUNT_MAPPING_KEYS, CHART_OF_ACCOUNTS_V2, CODE_FIRST_DIGIT,
  SECTIONS_BY_TYPE, isRegistryCode, mappingTargetProblem, type AccountMappingKey,
} from '@shared/constants/chartOfAccounts'

const migrations = path.join(process.cwd(), 'prisma', 'migrations')
const read = (folder: string) => fs.readFileSync(path.join(migrations, folder, 'migration.sql'), 'utf8')
const byCode = new Map(CHART_OF_ACCOUNTS_V2.map((a) => [a.code, a]))

describe('the chart as data', () => {
  it('has unique four-digit codes whose first digit is the type', () => {
    expect(new Set(byCode.keys()).size).toBe(CHART_OF_ACCOUNTS_V2.length)
    for (const a of CHART_OF_ACCOUNTS_V2) {
      expect(a.code, a.code).toMatch(ACCOUNT_CODE_PATTERN)
      expect(a.code[0], a.code).toBe(CODE_FIRST_DIGIT[a.type])
      expect(SECTIONS_BY_TYPE[a.type], a.code).toContain(a.statementSection)
    }
  })

  it('keeps the names the fifteen original accounts always had', () => {
    const original: Record<string, string> = {
      '1000': 'Cash / Bank', '1100': 'Accounts Receivable', '1200': 'Library Inventory', '2000': 'Accounts Payable',
      '2100': 'Salaries Payable', '3000': 'Retained Surplus', '4000': 'Tuition Fee Revenue', '4100': 'Boarding Fee Revenue',
      '4200': 'Exam Fee Revenue', '4300': 'Library Fine Revenue', '5000': 'Staff Salaries Expense', '5100': 'Utilities Expense',
      '5200': 'Maintenance Expense', '5300': 'Procurement Expense', '5900': 'Miscellaneous Expense',
    }
    for (const [code, name] of Object.entries(original)) expect(byCode.get(code)?.name, code).toBe(name)
  })

  it('seeds no account in the payment-account ranges: those are made by registering payment accounts', () => {
    expect(CHART_OF_ACCOUNTS_V2.filter((a) => isRegistryCode(a.code)).map((a) => a.code)).toEqual([])
  })
})

// P8-05 and P8-06 add accounts and keys in their own migrations, appended after the originals in the same order as the constants.
const CHART_ROW = /^\s+\('(\d{4})', '((?:[^']|'')*)', '(\w+)', '([^']*)', '(\w+)', (true|false)\),?$/gm
const ADDED_MIGRATIONS = ['20270113010000_fixed_assets', '20270113020000_inventory_valuation'] as const

describe('the chart in the migration', () => {
  const sql = read('20261202090000_chart_of_accounts_v2')
  const rows = [sql, ...ADDED_MIGRATIONS.map(read)].flatMap((text) => [...text.matchAll(CHART_ROW)]).map((m) => ({
    code: m[1]!, name: m[2]!.replace(/''/g, "'"), type: m[3]!, category: m[4]!, statementSection: m[5]!, isSystem: m[6] === 'true',
  }))

  it('lists exactly the accounts of the shared constant, with the same name, type, group and section', () => {
    expect(rows).toEqual(CHART_OF_ACCOUNTS_V2.map((a) => ({ ...a })))
  })

  it('is written to be run twice and to change nothing that exists', () => {
    expect(sql).toMatch(/WHERE NOT EXISTS \(SELECT 1 FROM "chart_of_accounts" c WHERE c\."code" = v\.code\)/)
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "isSystem"/)
    expect(sql).not.toMatch(/\bDROP\s+(COLUMN|TABLE)\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
    expect(sql).not.toMatch(/UPDATE "chart_of_accounts"[^;]*SET[^;]*"name"/i)
    expect(sql.trimStart().startsWith('--')).toBe(true)
  })

  it('flags as system every account the posting map points to at the start', () => {
    const flagged = new Set(rows.filter((r) => r.isSystem).map((r) => r.code))
    const pointedTo = new Set(ACCOUNT_MAPPING_KEYS.map((k) => ACCOUNT_MAPPING_RULES[k].defaultCode))
    // 5900 is the target of three keys and is flagged; 1200 (Library Inventory) is not pointed to by any key.
    for (const code of pointedTo) expect(flagged.has(code), code).toBe(true)
  })
})

describe('the posting map as data', () => {
  it('points every key at an account that exists and can serve it', () => {
    for (const key of ACCOUNT_MAPPING_KEYS) {
      const rule = ACCOUNT_MAPPING_RULES[key]
      const account = byCode.get(rule.defaultCode)
      expect(account, key).toBeDefined()
      expect(
        mappingTargetProblem(key as AccountMappingKey, { ...account!, isActive: true, isPostable: true }),
        key,
      ).toBeNull()
    }
  })

  it('has no key for manual salary expenses: payroll books salaries (X-32)', () => {
    expect(ACCOUNT_MAPPING_KEYS).not.toContain('EXPENSE.CATEGORY.SALARIES')
  })

  it('explains in words why an account cannot serve a key', () => {
    const revenue = { code: '4000', type: 'REVENUE', statementSection: 'OPERATING_REVENUE', isActive: true, isPostable: true }
    expect(mappingTargetProblem('AR.STUDENT', revenue)).toMatch(/is a revenue account; .* needs an asset account/)
    expect(mappingTargetProblem('CONTRA.SCHOLARSHIP', revenue)).toMatch(/contra revenue/)
    expect(mappingTargetProblem('REVENUE.FEE.TUITION', { ...revenue, isPostable: false })).toMatch(/heading/)
    expect(mappingTargetProblem('REVENUE.FEE.TUITION', { ...revenue, isActive: false })).toMatch(/not active/)
    expect(mappingTargetProblem('REVENUE.FEE.TUITION', revenue)).toBeNull()
  })
})

describe('the posting map in the migration', () => {
  const sql = read('20261202100000_account_mappings')
  const MAPPING_ROW = /^\s+\('([A-Z_.]+)', '(\d{4})'\),?$/gm
  const rows = [sql, ...ADDED_MIGRATIONS.map(read)].flatMap((text) => [...text.matchAll(MAPPING_ROW)]).map((m) => ({ key: m[1]!, code: m[2]! }))

  it('lists exactly the keys of the shared constant, each pointing at the same default account', () => {
    expect(rows).toEqual(ACCOUNT_MAPPING_KEYS.map((key) => ({ key, code: ACCOUNT_MAPPING_RULES[key].defaultCode })))
  })

  it('is written to be run twice, never rewrites history, and only adds', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "account_mappings"/)
    expect(sql).toMatch(/WHERE NOT EXISTS \(SELECT 1 FROM "account_mappings" x WHERE x\."key" = m\.key AND x\."status" = 'ACTIVE'\)/)
    expect(sql).toMatch(/UNIQUE INDEX IF NOT EXISTS "account_mappings_one_active_per_key"/)
    expect(sql).toMatch(/UNIQUE INDEX IF NOT EXISTS "account_mappings_one_pending_per_key"/)
    expect(sql).not.toMatch(/\bDROP\s+(COLUMN|TABLE)\b/i)
    expect(sql.trimStart().startsWith('--')).toBe(true)
  })
})
