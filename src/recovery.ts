import { RetryHealth } from './app/retry-health.ts'
import { transient, TRANSIENT_TRIES, TRANSIENT_BACKOFF_MS } from './transient.ts'
import type { Job, Store } from './store.ts'

// Only explicit App Server rejections and terminal model failures are eligible.
// A lost RPC acknowledgement, workspace failure or publishing error is ambiguous.
export class ModelFailure extends Error {
  kind: string
  status?: number
  constructor(detail: any) {
    super(detail?.message || 'Turn failed')
    const info = detail?.codexErrorInfo ?? detail?.data?.codexErrorInfo
    this.kind = typeof info === 'string' ? info : (Object.keys(info ?? {})[0] ?? 'other')
    const status =
      info?.[this.kind]?.httpStatusCode ?? detail?.data?.httpStatusCode ?? detail?.status
    if (typeof status === 'number') this.status = status
  }
}
type Mode = '瞬时错误' | '额度等待' | '上下文交接'
export type Retry = {
  id: string
  ref: string
  attempt: number
  due: number
  mode: Mode
  rotated: boolean
  since: number
}
export function retryAt(db: Store, ref: string) {
  return Math.max(db.get<Retry>('retry', ref)?.due ?? 0, db.get<number>('limits', 'until') ?? 0)
}
export class Recovery {
  native = new RetryHealth()
  private seq = 0
  private turns = new Map<string, { turnId: string; attempt: number; turn: number }>()
  constructor(private db: Store) {}
  observe(method: string, p: any) {
    if (method === 'account/rateLimits/updated') {
      const r = p.rateLimits
      for (const name of ['primary', 'secondary']) {
        const w = r?.[name]
        if (!w || !Number.isFinite(w.usedPercent) || w.usedPercent < 0) continue
        const id = (r.limitId ?? 'codex') + ':' + name
        if (
          w.usedPercent >= 100 &&
          Number.isSafeInteger(w.resetsAt) &&
          w.resetsAt > 0 &&
          w.resetsAt <= 8640000000000
        )
          this.db.set('windows', id, w.resetsAt * 1000)
        else if (w.usedPercent < 100) this.db.remove('windows', id)
      }
      return
    }
    const id = p.threadId
    if (!id) return
    if (method === 'turn/started') {
      this.turns.set(id, { turnId: p.turn.id, attempt: 0, turn: ++this.seq })
      this.native.clear(id)
      return
    }
    const t = this.turns.get(id)
    if (!t) return
    if (method === 'turn/completed' && p.turn.id === t.turnId) {
      this.native.clear(id)
      this.turns.delete(id)
    } else if (method === 'error' && p.willRetry && p.turnId === t.turnId) {
      // Native retries are diagnostics only. Never schedule another parallel turn.
      const e = new ModelFailure(p.error)
      const failure = isUsage(e)
        ? { type: 'budget_exceeded' }
        : { message: e.message, status: e.status, code: e.kind }
      this.native.observe(id, {
        seq: ++this.seq,
        time: Date.now(),
        type: 'llm/retry',
        data: {
          turn: t.turn,
          step: 0,
          provider: 'codex',
          retryId: t.turnId,
          retry: ++t.attempt,
          failure,
        },
      })
    }
  }
  checking = false
  // Reset timestamps schedule a permission read. Only the account's explicit
  // ordinary-usage allowance releases the queue. Do not opt in to extra credits.
  async recheck(server: Pick<import('./codex.ts').Server, 'call'>) {
    const until = this.db.get<number>('limits', 'until')
    if (!until || until > Date.now() || this.checking) return
    this.checking = true
    try {
      const result = await server.call('account/rateLimits/read', {
        supportsLunaReserve: false,
        excludeResetCreditDetails: true,
      })
      if (this.db.get('limits', 'until') !== until) return
      if (result.ordinaryUsageAllowed === true) {
        this.db.remove('limits', 'until')
        this.db.log('', '常规额度已恢复')
      } else {
        this.db.set('limits', 'until', Date.now() + 300000)
        this.db.log('', '未确认常规额度恢复，五分钟后复查')
      }
    } catch {
      if (this.db.get('limits', 'until') === until)
        this.db.set('limits', 'until', Date.now() + 300000)
      this.db.log('', '额度查询失败，五分钟后复查')
    } finally {
      this.checking = false
    }
  }
  noteUsageFailure(error: unknown) {
    if (!(error instanceof ModelFailure) || error.kind !== 'usageLimitExceeded') return
    const reset = Math.max(0, ...this.db.list<number>('windows'))
    this.db.set(
      'limits',
      'until',
      Math.max(Date.now() + 60000, reset + 1000, this.db.get<number>('limits', 'until') ?? 0),
    )
  }
  schedule(job: Job, error: unknown): Retry | undefined {
    if (!(error instanceof ModelFailure)) return
    const { db } = this
    const prior = db.get<Retry>('retry', job.ref)
    const now = Date.now()
    const attempt = (prior?.attempt ?? 0) + 1
    if (attempt > TRANSIENT_TRIES) return
    let due = now + TRANSIENT_BACKOFF_MS * 2 ** (attempt - 1)
    let mode: Mode = '瞬时错误'
    const main = job.kind === 'assessment'
    const session = main ? 'main' : job.id
    if (error.kind === 'contextWindowExceeded') {
      if (
        prior?.rotated ||
        db.get('rotated', job.ref) ||
        (!main && db.get<{ ref: string }>('handoff', job.id)?.ref !== job.ref)
      )
        return
      mode = '上下文交接'
      due = now
    } else if (isUsage(error)) {
      if (error.kind === 'sessionBudgetExceeded' || /SpendLimitExceeded$/.test(error.kind)) return
      const reset = Math.max(0, ...db.list<number>('windows'))
      mode = '额度等待'
      due = Math.max(now + 60000, reset + 1000, db.get<number>('limits', 'until') ?? 0)
    } else if (!passing(error)) return
    const retry = {
      id: job.id,
      ref: job.ref,
      mode,
      attempt,
      due,
      since: prior?.since ?? now,
      rotated: !!prior?.rotated || mode === '上下文交接',
    }
    db.atomic(() => {
      if (mode === '额度等待') db.set('limits', 'until', due)
      if (mode === '上下文交接') {
        db.set('rotated', job.ref, true)
        const thread = db.get<string>('session', session)
        if (thread) db.set('retired', thread, { session, ref: job.ref })
        db.remove('session', session)
      }
      db.set('retry', job.ref, retry)
      db.queue(main ? 'assessment' : 'delivery', job.id, job.ref)
      db.remove('inflight', job.key)
      db.log(job.id, mode + '，第 ' + attempt + ' 次恢复时间 ' + new Date(due).toISOString())
    })
    return retry
  }
  health() {
    const lines = this.native
      .list()
      .map((s) => 'Codex 内部额度退避 ' + s.sessionId.slice(-8) + ' ×' + s.attempts + ' ' + s.since)
    const until = this.db.get<number>('limits', 'until') ?? 0
    if (until) lines.push('常规额度复查时间 ' + new Date(until).toISOString())
    for (const r of this.db.list<Retry>('retry'))
      lines.push(
        [
          r.id.slice(0, 8),
          r.mode,
          r.attempt + '/' + TRANSIENT_TRIES,
          new Date(Math.max(until, r.due)).toISOString(),
        ].join('  '),
      )
    return lines.join('\n') || '暂无模型退避任务'
  }
}
function isUsage(e: ModelFailure) {
  return (
    ['usageLimitExceeded', 'sessionBudgetExceeded'].includes(e.kind) ||
    /SpendLimitExceeded$/.test(e.kind)
  )
}
function passing(e: ModelFailure) {
  if (
    ['serverOverloaded', 'rateLimitExceeded', 'internalServerError', 'flexUnavailable'].includes(
      e.kind,
    )
  )
    return true
  if (
    [
      'httpConnectionFailed',
      'responseStreamConnectionFailed',
      'responseStreamDisconnected',
      'responseTooManyFailedAttempts',
    ].includes(e.kind)
  )
    return e.status === undefined || transient(e)
  return e.kind === 'other' && transient(e)
}
