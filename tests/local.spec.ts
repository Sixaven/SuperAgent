import { test, expect, afterEach, describe, it, vi } from 'vitest'
import { build, local } from '../src/engine.ts'
import { Store, type Job } from '../src/store.ts'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Later } from '../src/app/effects.ts'
import { WorkerSlots } from '../src/scheduler.ts'
import { command } from '../src/console.ts'
import { config } from '../src/github.ts'
import { Host } from '../src/host.ts'
import type { Server } from '../src/codex.ts'
import * as workspace from '../src/workspace.ts'

test('rollback cancels queued assessment; replay starts a single worker', () => {
  const db = new Store(':memory:'),
    e = build(db),
    t = local('测试', 'a')
  expect(() =>
    db.atomic(() => {
      e.receive(t)
      throw Error('rollback')
    }),
  ).toThrow()
  expect(db.list('queue')).toEqual([])
  expect(e.receive(t)).toBe('stored')
  expect(e.receive(t)).toBe('duplicate')
  e.evaluateDue()
  const job = db.list<Job>('queue')[0]
  expect(job.kind).toBe('assessment')
  e.candidateDelivered(job.ref)
  e.decide('a', { kind: 'accept', reason: 'test', evalId: job.ref, title: 'title', scope: 'scope' })
  const [launch] = db.list<Job>('queue')
  expect(launch.kind).toBe('launch')
  e.assignmentStarted(launch.id, launch.ref)
  e.report(launch.id, { state: 'ready', summary: 'done' })
  expect(db.tickets.get(launch.id)?.ended?.outcome).toBe('completed')
  db.db.close()
})

// DeepSeek 8c32a9d tests/runtime-concurrency.spec.ts:852–882.
describe("the Executor's parts", () => {
  it('holds one worker slot per ticket that runs or starts, and lets launches take the slots no worker or wake holds', () => {
    const running = ['t1']
    const slots = new WorkerSlots(
      () => running,
      () => 3,
    )
    slots.reserve('t2', 'launch')
    slots.reserve('t3', 'wake')
    expect(slots.used()).toBe(3)
    // launches() excludes 'launch' reservations because the launch queue tracks active launches separately.
    expect(slots.launches()).toBe(1)
    expect(() => slots.reserve('t4', 'wake')).toThrow(Later)
    expect(() => slots.reserve('t3', 'wake')).not.toThrow()
    slots.free('t3')
    expect(slots.used()).toBe(2)
    slots.reserve('t4', 'launch')
    expect(slots.used()).toBe(3)
  })
  it("wakes a worker for a person's message in the one slot beyond the limit, and ahead of launches once a slot frees up", () => {
    const running = ['t1', 't2', 't3']
    const slots = new WorkerSlots(
      () => running,
      () => 3,
    )
    expect(() => slots.reserve('t4', 'launch')).toThrow(Later)
    expect(() => slots.reserve('t4', 'wake')).toThrow(Later)
    slots.reserve('t5', 'person')
    expect(slots.used()).toBe(4)
    expect(slots.launches()).toBeLessThanOrEqual(0)
    // No second person's wake fits beyond the limit; once a worker ends, it does, while a launch still waits.
    expect(() => slots.reserve('t6', 'person')).toThrow(Later)
    running.splice(0, 1)
    expect(() => slots.reserve('t7', 'launch')).toThrow(Later)
    slots.reserve('t6', 'person')
    expect(slots.used()).toBe(4)
  })
})

const databases = new Set<Store>()
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const db of databases) {
    await db.effects.drain()
    db.close()
  }
  databases.clear()
})

function fixture(maxWorkers = 1, db = new Store(':memory:')) {
  databases.add(db)
  const server = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    init: async () => {},
    call: vi.fn(),
  }) as unknown as Server
  const h = new Host(db, 'demo', 'demo', config.parse({ executor: { maxWorkers } }), server)
  const e = h.engine
  function create(key: string, running = false) {
    e.receive(local(key, key))
    const id = e.decide(key, {
      kind: 'accept',
      title: key,
      scope: key,
      reason: 'request',
    }).ticketId!
    const job = db.list<Job>('queue').find((j) => j.id === id)!
    if (running) {
      db.remove('queue', job.key)
      e.assignmentStarted(id, job.ref)
    }
    return job
  }
  return { db, h, e, server, create }
}

test('maxWorkers uses the original executor range, default and strict schema', () => {
  for (const value of [0, 17, 1.5, '4'])
    expect(() => config.parse({ executor: { maxWorkers: value } })).toThrow()
  expect(config.parse({ executor: {} }).executor?.maxWorkers).toBe(3)
  expect(config.parse({ executor: { maxWorkers: 16 } }).executor?.maxWorkers).toBe(16)
  expect(() => config.parse({ executor: { directory: 'invalid' } })).toThrow()
})

test('M: steady arrivals of launches, notes and human follow-ups all make progress at maxWorkers=1', async () => {
  const { db, h, e, create } = fixture()
  const regular = create('worker', true)
  const person = create('urgent', true)
  const history: string[] = []
  vi.spyOn(h, 'execute').mockImplementation(async (job) => {
    history.push(job.id)
    if (job.kind === 'launch') e.assignmentStarted(job.id, job.ref)
    const ids = h.get(job.id).undelivered
    e.inputsDelivered(job.id, job.ref, ids)
    e.inputsRead(job.id, ids)
  })
  const oldest = create('oldest')
  for (let i = 0; i < 15; i++) {
    e.note(regular.id, 'note ' + i)
    create('launch-' + i)
    e.receive(local('urgent ' + i, 'ask-' + i, 'urgent'))
    h.tick()
    h.tick()
    expect(h.scheduler.slots.used()).toBe(2)
    await flush()
    expect(h.scheduler.slots.used()).toBe(0)
  }
  expect(history[0]).toBe(oldest.id)
  expect(history.filter((id) => id === person.id)).toHaveLength(15)
  expect(history.filter((id) => id === regular.id).length).toBeGreaterThan(1)
  expect(history.length).toBe(30)
  expect(db.list('inflight')).toEqual([])
})

test('resizing never interrupts running jobs or allocates the same slot twice', async () => {
  const { h, create } = fixture(2)
  for (const key of ['one', 'two', 'three', 'four']) create(key)
  const waiting: (() => void)[] = []
  const work = vi
    .spyOn(h, 'execute')
    .mockImplementation(() => new Promise<void>((ok) => waiting.push(ok)))
  h.tick()
  expect(work).toHaveBeenCalledTimes(2)
  h.scheduler.configure(1)
  expect(await command(h, '/queue')).toContain('等待执行槽')
  waiting[0]()
  await flush()
  h.tick()
  expect(work).toHaveBeenCalledTimes(2)
  h.scheduler.configure(3)
  h.tick()
  h.tick()
  expect(work).toHaveBeenCalledTimes(4)
  for (const ok of waiting) ok()
  await flush()
  expect(h.scheduler.slots.used()).toBe(0)
})

// Upstream tests/runtime-concurrency.spec.ts:108–127, plus an App Server open race.
test.each(['prepare', 'session'])(
  'pause while awaiting %s keeps one launch until resume',
  async (stage) => {
    const { h, db, create, server } = fixture()
    const j = create('one')
    let release!: () => void
    const gate = new Promise<void>((ok) => {
      release = ok
    })
    const prepare = vi.spyOn(workspace, 'prepare').mockImplementation(async () => {
      if (stage === 'prepare') await gate
      return { id: j.id, path: 'demo', branch: 'test', base: 'base', target: 'main' }
    })
    vi.spyOn(h, 'drain').mockResolvedValue()
    server.open = vi.fn(async () => {
      if (stage === 'session') await gate
      return 'thread'
    })
    let runs = 0
    server.run = async (thread, _, start) => {
      runs++
      start!('turn')
      await server.handlers.get(thread)!(
        'orchestrator_report',
        { state: 'waiting', summary: 'waiting' },
        'turn',
      )
      return 'completed'
    }
    h.tick()
    await flush()
    expect(prepare).toHaveBeenCalledOnce()
    expect(await command(h, '/pause')).toContain('已暂停')
    release()
    await flush()
    if (stage === 'prepare') expect(h.get(j.id).assignments[0].state).toBe('pending')
    expect(db.list<Job>('queue')).toEqual([j])
    expect(db.list('inflight')).toEqual([])
    expect(runs).toBe(0)
    await command(h, '/resume')
    h.tick()
    await flush()
    expect(runs).toBe(1)
    expect(h.get(j.id).assignments).toHaveLength(1)
    expect(h.get(j.id).assignments[0].state).toBe('running')
    expect(db.list('queue')).toEqual([])
  },
)

test('pause survives restart and freezes Eval deadlines while new requests keep arriving', async () => {
  const { db, h, e } = fixture()
  vi.useFakeTimers({ toFake: ['Date'] })
  e.receive(local('first', 'a'))
  e.evaluateDue()
  const before = e.candidate('a')!
  e.candidateDelivered(before.evalId)
  const deadline = Date.parse(db.threads.get('local:a')!.evaluating!.deadline)
  await command(h, '/pause')
  const next = fixture(1, db).h
  await next.init()
  next.submit('second', 'b')
  vi.setSystemTime(Date.now() + 3600000)
  next.tick()
  expect(next.engine.candidate('b')).toBeUndefined()
  expect(await command(next, '/queue')).toContain('待研判消息 1')
  const execute = vi.spyOn(next, 'execute').mockResolvedValue()
  await command(next, '/resume')
  await flush()
  expect(next.engine.candidate('a')?.evalId).toBe(before.evalId)
  expect(Date.parse(db.threads.get('local:a')!.evaluating!.deadline)).toBe(deadline + 3600000)
  expect(next.engine.candidate('b')).toBeTruthy()
  expect(execute).toHaveBeenCalledOnce()
})

test('pause holds due retries and steering, but still processes explicit stops', async () => {
  const { db, h, e, create, server } = fixture()
  const j = create('one', true)
  const other = create('other', true)
  const execute = vi.spyOn(h, 'execute').mockResolvedValue()
  const interrupt = vi.spyOn(h, 'interrupt').mockResolvedValue()
  h.active.set(other.id, { thread: 'thread', turn: 'turn', children: new Set(), ref: other.ref })
  await command(h, '/pause')
  e.note(j.id, 'context')
  const retry = { due: Date.now() - 1, attempt: 2 }
  db.set('retry', j.ref, retry)
  await command(h, '/tell ' + other.id + ' urgent')
  h.tick()
  expect(server.call).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  expect(db.get('retry', j.ref)).toEqual(retry)
  e.stopTicket(other.id, 'stop')
  h.tick()
  expect(interrupt).toHaveBeenCalledOnce()
  expect(execute).not.toHaveBeenCalled()
  await command(h, '/resume')
  await flush()
  // Engine can return the stopped ticket's unread /tell to the assessor.
  expect(
    execute.mock.calls.filter(([job]) => job.kind !== 'assessment').map(([job]) => job.id),
  ).toEqual([j.id])
  expect(db.get('retry', j.ref)).toBeUndefined()
})

test('a failed queue claim releases its worker slot without dropping the launch', async () => {
  const { h, db, create } = fixture()
  const job = create('one')
  db.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON records WHEN NEW.bucket='inflight' BEGIN SELECT RAISE(ABORT,'simulated'); END",
  )
  const execute = vi.spyOn(h, 'execute').mockResolvedValue()
  expect(() => h.tick()).toThrow('simulated')
  expect(execute).not.toHaveBeenCalled()
  expect(db.list('queue')).toEqual([job])
  expect(h.scheduler.slots.used()).toBe(0)
  db.db.exec('DROP TRIGGER fail')
  h.tick()
  await flush()
  expect(execute).toHaveBeenCalledOnce()
})

test('the upstream reply pause guard retains pending local acknowledgements', async () => {
  const { db, h, create } = fixture()
  const job = create('one', true)
  await command(h, '/pause')
  const t = local('question', 'q', 'one')
  h.engine.receive(t)
  h.engine.reply({
    purpose: 'acknowledgement',
    ticketId: job.id,
    triggerId: t.id,
    text: 'received',
  })
  await db.effects.idle('reply')
  expect(db.effects.pending('reply')).toBe(true)
  expect(db.list<{ status: string }>('out').map((x) => x.status)).toEqual(['pending'])
  vi.spyOn(h, 'execute').mockResolvedValue()
  await command(h, '/resume')
  await flush()
  await db.effects.idle('reply')
  expect(db.list<{ status: string }>('out').map((x) => x.status)).toEqual(['sent'])
})

test('a pause during assessor opening defers the same candidate and preserves its retry', async () => {
  const { db, h, e, server } = fixture()
  let release!: (thread: string) => void
  server.open = () =>
    new Promise<string>((ok) => {
      release = ok
    })
  const execute = vi.spyOn(server, 'open')
  const run = vi.fn()
  server.run = run
  e.receive(local('one', 'a'))
  e.evaluateDue()
  const [job] = db.list<Job>('queue')
  db.set('retry', job.ref, { attempt: 1, due: 1 })
  h.tick()
  expect(execute).toHaveBeenCalledOnce()
  await command(h, '/pause')
  release('main-thread')
  await flush()
  expect(run).not.toHaveBeenCalled()
  expect(db.list('queue')).toEqual([job])
  expect(db.get('retry', job.ref)).toEqual({ attempt: 1, due: 1 })
  expect(e.candidate('a')?.evalId).toBe(job.ref)
})
