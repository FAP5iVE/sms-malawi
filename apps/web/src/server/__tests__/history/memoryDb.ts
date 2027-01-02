/**
 * apps/web/src/server/__tests__/history/memoryDb.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.
 * [PURPOSE]: A small in-memory stand-in for the Prisma client, so the HC-2 tests run the real services end to end.
 *   It knows only the query shapes those services use. Transactions roll back; unique keys are enforced where the
 *   behaviour under test depends on them. Test code only.
 */
export type Row = Record<string, unknown>

/** Column defaults that the services rely on. */
const DEFAULTS: Record<string, () => Row> = {
  termResult: () => ({
    position: null, classPosition: 0, classTotal: 0, releasedAt: null, currentRevisionId: null, reportCardKey: null,
    gradingTrack: null, aggregatePoints: null, aggregateSubjects: null,
  }),
  termResultRevision: () => ({ policyRevisionId: null, releasedByUid: null, supersedesRevisionId: null, changeReasons: [] }),
  academicPolicyRevision: () => ({ reason: null, createdByUid: null }),
  studentDocument: () => ({ supersededById: null, supersededAt: null }),
  asset: () => ({ status: 'IN_STORE' }),
  assetAssignment: () => ({ status: 'ACTIVE', returnedAt: null }),
}

/** Field groups that must be unique, per model. */
const UNIQUE: Record<string, string[][]> = {
  termResult: [['studentId', 'academicYear', 'term']],
  termResultRevision: [['termResultId', 'revisionNo']],
  studentDocument: [['studentId', 'kind', 'scopeKey', 'templateVersion', 'inputHash']],
}

const comparable = (v: unknown) => (v instanceof Date ? v.getTime() : (v as number | string))

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true
  return Object.entries(where).every(([key, want]) => {
    if (want === undefined) return true
    if (key === 'OR') return (want as Row[]).some((w) => matches(row, w))
    const have = row[key] ?? null
    if (want === null) return have === null
    if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime()
    if (typeof want === 'object') {
      // A compound unique key such as studentId_academicYear_term.
      if (key.includes('_') && !(key in row)) return matches(row, want as Row)
      const f = want as { in?: unknown[]; not?: unknown; gt?: unknown; gte?: unknown; lt?: unknown; lte?: unknown }
      if ('in' in f && !f.in!.includes(have)) return false
      if ('not' in f && have === f.not) return false
      if ('gt' in f && !(have !== null && comparable(have) > comparable(f.gt))) return false
      if ('gte' in f && !(have !== null && comparable(have) >= comparable(f.gte))) return false
      if ('lt' in f && !(have !== null && comparable(have) < comparable(f.lt))) return false
      if ('lte' in f && !(have !== null && comparable(have) <= comparable(f.lte))) return false
      return true
    }
    return have === want
  })
}

function sorted(rows: Row[], orderBy: unknown): Row[] {
  const orders = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Array<Record<string, 'asc' | 'desc'>>
  if (orders.length === 0) return rows
  return [...rows].sort((a, b) => {
    for (const order of orders) {
      const [key, direction] = Object.entries(order)[0]!
      const [x, y] = [comparable(a[key]), comparable(b[key])]
      if (x === y) continue
      return (x < y ? -1 : 1) * (direction === 'asc' ? 1 : -1)
    }
    return 0
  })
}

interface Args { where?: Row; orderBy?: unknown; take?: number; include?: Row; select?: Row }

export function createMemoryDb() {
  const tables: Record<string, Row[]> = {}
  /** "<model>.<method>" → how many times the next calls should fail. */
  const failures: Record<string, number> = {}
  let clock = Date.parse('2026-01-01T00:00:00Z')
  let serial = 0

  const rowsOf = (model: string) => (tables[model] ??= [])
  const copy = <T>(value: T): T => structuredClone(value)

  const insert = (model: string, data: Row): Row => {
    const now = new Date((clock += 1000))
    const row: Row = { ...DEFAULTS[model]?.(), id: `${model}-${++serial}`, createdAt: now, updatedAt: now, ...copy(data) }
    for (const keys of UNIQUE[model] ?? []) {
      if (rowsOf(model).some((r) => keys.every((k) => r[k] === row[k]))) {
        throw Object.assign(new Error(`Unique constraint failed on ${model}(${keys.join(',')})`), { code: 'P2002' })
      }
    }
    rowsOf(model).push(row)
    return row
  }

  const delegate = (model: string) => {
    const find = (args: Args = {}) => {
      const found = sorted(rowsOf(model).filter((r) => matches(r, args.where)), args.orderBy).slice(0, args.take)
      return found.map((r) => {
        const out = copy(r)
        if (model === 'exam' && args.include?.marks) out.marks = copy(rowsOf('examMark').filter((m) => m.examId === r.id))
        if (model === 'student' && (args.include?.class || args.select?.class)) out.class = copy(rowsOf('class').find((c) => c.id === r.classId) ?? null)
        return out
      })
    }
    const one = (where?: Row) => {
      const row = rowsOf(model).find((r) => matches(r, where))
      if (!row) throw Object.assign(new Error(`${model} not found`), { code: 'P2025' })
      return row
    }
    const failIfAsked = (method: string) => {
      const key = `${model}.${method}`
      if ((failures[key] ?? 0) > 0) {
        failures[key]!--
        throw new Error(`${key} failed`)
      }
    }
    return {
      findMany: async (args?: Args) => find(args),
      findFirst: async (args?: Args) => find(args)[0] ?? null,
      findUnique: async (args: Args) => find(args)[0] ?? null,
      findUniqueOrThrow: async (args: Args) => {
        one(args.where)
        return find(args)[0]!
      },
      count: async (args?: Args) => find(args).length,
      groupBy: async ({ by, where, _max }: { by: string[]; where?: Row; _max?: Row }) => {
        const groups = new Map<string, Row & { _count: { _all: number }; _max: Row }>()
        for (const r of find({ where })) {
          const key = JSON.stringify(by.map((k) => r[k]))
          const group = groups.get(key) ?? { ...Object.fromEntries(by.map((k) => [k, r[k]])), _count: { _all: 0 }, _max: {} }
          group._count._all++
          for (const field of Object.keys(_max ?? {})) {
            if (group._max[field] === undefined || comparable(r[field]) > comparable(group._max[field])) group._max[field] = r[field]
          }
          groups.set(key, group)
        }
        return [...groups.values()]
      },
      create: async ({ data }: { data: Row }) => {
        failIfAsked('create')
        return copy(insert(model, data))
      },
      createMany: async ({ data }: { data: Row[] }) => {
        failIfAsked('createMany')
        data.forEach((d) => insert(model, d))
        return { count: data.length }
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        failIfAsked('update')
        return copy(Object.assign(one(where), copy(data), { updatedAt: new Date((clock += 1000)) }))
      },
      updateMany: async ({ where, data }: { where?: Row; data: Row }) => {
        failIfAsked('updateMany')
        const rows = rowsOf(model).filter((r) => matches(r, where))
        rows.forEach((r) => Object.assign(r, copy(data)))
        return { count: rows.length }
      },
      upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
        failIfAsked('upsert')
        const row = rowsOf(model).find((r) => matches(r, where))
        return copy(row ? Object.assign(row, copy(update)) : insert(model, create))
      },
      delete: async ({ where }: { where: Row }) => {
        const row = one(where)
        tables[model] = rowsOf(model).filter((r) => r !== row)
        return copy(row)
      },
    }
  }

  const delegates = new Map<string, ReturnType<typeof delegate>>()
  const client: unknown = new Proxy({}, {
    get(_target, property: string) {
      if (property === 'then') return undefined
      if (property === '$queryRaw') return async () => []
      if (property === '$transaction') {
        return async (work: unknown) => {
          if (Array.isArray(work)) return Promise.all(work)
          const before = copy(tables)
          try {
            return await (work as (tx: unknown) => Promise<unknown>)(client)
          } catch (error) {
            for (const key of Object.keys(tables)) delete tables[key]
            Object.assign(tables, before)
            throw error
          }
        }
      }
      let found = delegates.get(property)
      if (!found) delegates.set(property, (found = delegate(property)))
      return found
    },
  })

  return {
    client,
    tables,
    failures,
    rows: rowsOf,
    insert,
    reset() {
      for (const key of Object.keys(tables)) delete tables[key]
      for (const key of Object.keys(failures)) delete failures[key]
    },
  }
}
