import Worker, { type TestEnv } from '../build/index.js'
import type { D1Database, D1PreparedStatement, ExecutionContext } from '@cloudflare/workers-types'

const SystemDate = Date

// Miniflare 不自动模拟套餐额度；在真实 D1 binding 外统计每次执行的调用次数。
// batch 算一次，prepare/bind 本身不产生数据库调用。
function budget(database: D1Database): D1Database {
  let calls = 0
  function count() {
    if (++calls > 50) throw new Error('Exceeded free-plan D1 invocation budget (50)')
  }
  function statement(value: D1PreparedStatement): D1PreparedStatement {
    return new Proxy(value, {
      get(target, key) {
        if (key === 'bind') return (...args: Parameters<D1PreparedStatement['bind']>) => statement(target.bind(...args))
        const item: unknown = Reflect.get(target, key)
        if (['first', 'all', 'run', 'raw'].includes(String(key)) && typeof item === 'function') return (...args: unknown[]) => {
          count()
          return Reflect.apply(item, target, args)
        }
        return typeof item === 'function' && key !== 'constructor' ? item.bind(target) : item
      },
    })
  }
  return new Proxy(database, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => statement(target.prepare(sql))
      const item: unknown = Reflect.get(target, key)
      if (['batch', 'exec'].includes(String(key)) && typeof item === 'function') return (...args: unknown[]) => {
        count()
        return Reflect.apply(item, target, args)
      }
      return typeof item === 'function' && key !== 'constructor' ? item.bind(target) : item
    },
  })
}

export default class BudgetWorker extends Worker {
  constructor(ctx: ExecutionContext, env: TestEnv) {
    super(ctx, { ...env, DB: budget(env.DB) })
    if (env.FIXED_TIME_MS !== undefined) {
      const now = env.FIXED_TIME_MS
      globalThis.Date = new Proxy(SystemDate, {
        construct(target, args, newTarget) {
          return Reflect.construct(target, args.length ? args : [now], newTarget)
        },
        get(target, key, receiver) {
          return key === 'now' ? () => now : Reflect.get(target, key, receiver)
        },
      })
    }
  }
}
