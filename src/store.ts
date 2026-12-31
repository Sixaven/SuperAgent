import { Effects } from './app/effects.ts'
import { HealthBoard } from './infra/health.ts'
import { DatabaseSync } from 'node:sqlite'
import {
  latestAssignment,
  type Repositories,
  type Ticket,
  type Thread,
  type Trigger,
  type Decision,
  type TriggerDisposition,
} from './core/index.ts'
export type Job = {
  phase?: 'opening' | 'executing' | 'handoff' | 'settling' | 'publishing'
  key: string
  kind: 'launch' | 'delivery' | 'assessment' | 'stop'
  id: string
  ref: string
}
export class Store implements Repositories {
  board = new HealthBoard()
  private attached = false
  resetEffects() {
    // A new host may take over the same store during an in-process restart.
    if (!this.attached) {
      this.attached = true
      return
    }
    void this.effects.drain()
    this.board = new HealthBoard()
    this.effects = new Effects(this, this.board)
  }
  effects: Effects
  db: DatabaseSync
  depth = 0
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(
      'pragma journal_mode=WAL; pragma busy_timeout=3000; create table if not exists records (bucket text, id text, body text not null, primary key(bucket,id)); create table if not exists events (at text, ticket text, message text)',
    )
    // DeepSeek src/app/store.ts effect schema, shared with the unmodified dispatcher.
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS effect (kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, seq INTEGER NOT NULL,\n              generation INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', due INTEGER NOT NULL,\n              since TEXT NOT NULL, PRIMARY KEY (kind, key)); CREATE INDEX IF NOT EXISTS effect_due ON effect(kind, due, seq);",
    )
    this.effects = new Effects(this, this.board)
  }
  afterCommit(action: () => void) {
    if (this.depth) this.callbacks.push(action)
    else action()
  }
  private callbacks: (() => void)[] = []
  close() {
    this.db.close()
  }
  atomic<T>(work: () => T): T {
    const offset = this.callbacks.length
    const name = 'unit' + this.depth
    this.db.exec('SAVEPOINT ' + name)
    this.depth++
    try {
      const result = work()
      if (result instanceof Promise) throw Error('Async transaction')
      this.db.exec('RELEASE ' + name)
      return result
    } catch (e) {
      this.callbacks.length = offset
      this.db.exec('ROLLBACK TO ' + name + '; RELEASE ' + name)
      throw e
    } finally {
      this.depth--
      if (!this.depth) for (const fn of this.callbacks.splice(0)) fn()
    }
  }
  get<T>(bucket: string, id: string): T | undefined {
    const row = this.db.prepare('select body from records where bucket=? and id=?').get(bucket, id)
    if (row) return JSON.parse(String(row.body))
  }
  set(bucket: string, id: string, obj: unknown) {
    this.db
      .prepare(
        'insert into records values(?,?,?) on conflict(bucket,id) do update set body=excluded.body',
      )
      .run(bucket, id, JSON.stringify(obj))
  }
  remove(bucket: string, id: string) {
    this.db.prepare('delete from records where bucket=? and id=?').run(bucket, id)
  }
  keys(bucket: string, prefix = '') {
    return this.db
      .prepare('select id from records where bucket=? and substr(id,1,length(?))=? order by rowid')
      .all(bucket, prefix, prefix)
      .map((row) => String(row.id))
  }
  list<T>(bucket: string): T[] {
    return this.db
      .prepare('select body from records where bucket=? order by rowid')
      .all(bucket)
      .map((r) => JSON.parse(String(r.body)))
  }
  log(ticket: string, message: string) {
    this.db
      .prepare('insert into events values(?,?,?)')
      .run(new Date().toISOString(), ticket, message.slice(0, 6000))
  }
  events(ticket = '') {
    return this.db
      .prepare("select * from events where ticket=? or ?='' order by rowid desc limit 50")
      .all(ticket, ticket)
      .reverse()
  }
  queue(kind: Job['kind'], id: string, ref: string) {
    const key = kind + ':' + ref
    this.set('queue', key, { kind, id, ref, key })
  }
  triggers = {
    get: (id: string) => this.get<Trigger>('trigger', id),
    save: (t: Trigger) => this.set('trigger', t.id, t),
    disposition: (id: string) => this.get<TriggerDisposition>('disposition', id),
    saveDisposition: (id: string, d: TriggerDisposition) => this.set('disposition', id, d),
  }
  threads = {
    get: (id: string) => this.get<Thread>('thread', id),
    save: (t: Thread) => this.set('thread', t.key, t),
    list: () => this.list<Thread>('thread'),
    active: (): Thread[] => this.threads.list().filter((t) => t.pending.length || t.evaluating),
  }
  tickets = {
    get: (id: string) => this.get<Ticket>('ticket', id),
    save: (t: Ticket) => this.set('ticket', t.id, t),
    list: () => this.list<Ticket>('ticket').reverse(),
    open: (): Ticket[] => this.tickets.list().filter((t) => !t.ended),
    active: (): Ticket[] =>
      this.tickets
        .list()
        .filter(
          (t) =>
            t.undelivered.length ||
            ['running', 'pending'].includes(latestAssignment(t)?.state ?? ''),
        ),
  }
  decisions = {
    get: (id: string) => this.get<Decision>('decision', id),
    save: (t: Decision) => this.set('decision', t.id, t),
    byThread: (id: string) => this.list<Decision>('decision').filter((d) => d.threadKey === id),
  }
}
