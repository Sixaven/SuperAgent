import { Later } from './app/effects.ts'
import { priority } from './inbox.ts'
import { ExecutorConfigSchema } from './policy.ts'
import { retryAt } from './recovery.ts'
import type { Job, Store } from './store.ts'

// DeepSeek 8c32a9d src/executor/dsh.ts:166–199.
/**
 * Tracks active and starting worker sessions against the configured concurrency limit: a ticket holds a slot while its
 * worker's turn runs, while its shell jobs or subagents run after that turn ended, and while a launch or wake starts that worker.
 * DshExecutor reserves slots synchronously before awaiting launch or wake work so two starts cannot take the last slot,
 * and allows one extra slot beyond the limit for human follow-ups (`by === 'person'`) so they never wait behind new launches.
 */
export class WorkerSlots {
  /** Tickets currently holding a startup slot, mapped to whether the start is a launch, a wake, or a wake for a person's message. */
  private readonly starting = new Map<string, 'launch' | 'wake' | 'person'>()
  /**
   * @param running - Returns the ticket IDs whose worker holds a slot (see `DshExecutor.running`).
   * @param max - Returns the configured maximum number of concurrent worker slots.
   */
  constructor(
    private readonly running: () => string[],
    private readonly max: () => number,
  ) {}
  /** Number of slots currently in use across running workers and starting reservations. */
  used(): number {
    return new Set([...this.running(), ...this.starting.keys()]).size
  }
  /** How many launches may run concurrently: the slots not held by a running worker or a wake reservation. */
  launches(): number {
    const wakes = [...this.starting].flatMap(([ticketId, by]) =>
      by !== 'launch' ? [ticketId] : [],
    )
    return this.max() - new Set([...this.running(), ...wakes]).size
  }
  /**
   * Reserves a startup slot for `ticketId`; idempotent if `ticketId` already holds a starting slot.
   * A wake for a person's message (`by === 'person'`) may use one extra slot beyond `max()`.
   * Call `free(ticketId)` once the worker turn is running or the launch/wake attempt ends.
   * @throws Later when no slot is free.
   */
  reserve(ticketId: string, by: 'launch' | 'wake' | 'person'): void {
    if (this.starting.has(ticketId)) return
    if (this.used() >= this.max() + (by === 'person' ? 1 : 0))
      throw new Later('No worker slot is free')
    this.starting.set(ticketId, by)
  }
  /** Releases `ticketId`'s starting slot once its worker session is running or the launch/wake attempt has ended. */
  free(ticketId: string): void {
    this.starting.delete(ticketId)
  }
}

// Store.list uses rowid order, and queue upserts retain that position.
// Launches and normal wakes therefore share FIFO even under repeated notes.
// Try human wakes last so they can also use the extra reservation when full.
export class Scheduler {
  readonly slots: WorkerSlots
  private maximum: number
  constructor(
    private db: Store,
    private busy: () => Set<string>,
    maxWorkers?: number,
  ) {
    this.maximum = ExecutorConfigSchema.shape.maxWorkers.parse(maxWorkers)
    this.slots = new WorkerSlots(
      () => [...busy()].filter((key) => key !== 'main'),
      () => this.maximum,
    )
  }

  configure(maxWorkers?: number) {
    this.maximum = ExecutorConfigSchema.shape.maxWorkers.parse(maxWorkers)
  }
  get paused() {
    return this.db.get<boolean>('scheduler', 'paused') === true
  }
  pause(value: boolean) {
    if (this.paused === value) return
    this.db.set('scheduler', 'paused', value)
    this.db.log('', value ? '暂停新轮次，继续接收消息' : '恢复调度')
  }
  check() {
    if (this.paused) throw new Later('Processing is paused')
  }
  jobs() {
    const order = { stop: 0, main: 1, launch: 2, wake: 2, person: 3 }
    return this.db
      .list<Job>('queue')
      .map((job) => ({ job, by: priority(this.db, job) }) as const)
      .sort((a, b) => order[a.by] - order[b.by])
  }
  claim(job: Job, id: string, by: ReturnType<typeof priority>) {
    if (by === 'stop') return false
    try {
      if (by !== 'main') this.slots.reserve(id, by)
      this.db.atomic(() => {
        this.db.remove('queue', job.key)
        this.db.set('inflight', job.key, job)
      })
      return true
    } catch (e) {
      if (e instanceof Later) return false
      this.slots.free(id)
      throw e
    }
  }

  describe() {
    const used = this.slots.used()
    const waiting = this.db.threads.active().reduce((count, t) => count + t.pending.length, 0)
    const jobs = this.jobs()
    const output = [
      (this.paused ? '已暂停' : '调度中') +
        ' · 主会话 ' +
        (this.busy().has('main') ? '忙' : '空闲') +
        ' · Worker ' +
        used +
        '/' +
        this.maximum +
        '（人工追加可额外使用 1 个）',
      '待研判消息 ' +
        waiting +
        ' · 排队 ' +
        jobs.length +
        ' · 执行中 ' +
        this.db.list('inflight').length +
        ' · 待协调 ' +
        this.db.list('feedback').length,
    ]
    const reason = (job: Job, by: ReturnType<typeof priority>) => {
      if (by === 'stop') return '优先停止'
      if (this.paused) return '等待继续'
      if (this.busy().has(by === 'main' ? 'main' : job.id)) return '会话占用'
      if (this.db.get('limits', 'until')) return '等待模型额度'
      const due = retryAt(this.db, job.ref)
      if (due > Date.now()) return '退避至 ' + new Date(due).toISOString()
      if (by !== 'main' && used >= this.maximum + Number(by === 'person')) return '等待执行槽'
      return '待调度'
    }
    for (const { job, by } of jobs.slice(0, 50))
      output.push([job.id.slice(0, 12), by, reason(job, by)].join('  '))
    if (jobs.length > 50) output.push('仅显示前 50 项')
    return output.join('\n')
  }
}
