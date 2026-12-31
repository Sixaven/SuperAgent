// Adapted from DeepSeek tests/delivery.spec.ts and tests/outbox.spec.ts.
import { test, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { local } from '../src/engine.ts'
import { mail } from '../src/inbox.ts'
import { Outbox } from '../src/outbox.ts'
import { Server } from '../src/codex.ts'
import { holds } from '../src/delivery.ts'
const thread = '12345678-1111-2222-3333-444444444444'
const dirs: string[] = []
const stores = new Set<Store>()
afterEach(async () => {
  for (const db of stores) {
    await db.effects.drain()
    db.close()
  }
  stores.clear()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function fixture(file = ':memory:') {
  const db = new Store(file)
  stores.add(db)
  const server = Object.assign(new EventEmitter(), {
    call: vi.fn(),
    input: Server.prototype.input,
    handlers: new Map(),
    init: async () => {},
  })
  const h = new Host(db, 'repo', 'dir', undefined, server as any)
  db.set('session', 'main', thread)
  h.threads.set('main', thread)
  return { db, h, server }
}
function accepted(h: Host) {
  h.engine.receive(local('goal', 'original'))
  const id = h.engine.decide('original', {
    kind: 'accept',
    scope: 'a',
    title: 'a',
    reason: 'a',
  }).ticketId!
  const [j] = h.db.list<Job>('queue')
  h.db.remove('queue', j.key)
  h.engine.assignmentStarted(id, j.ref)
  return j
}
test.each([true, false])(
  'lost injection response across actual SQLite reopen, persisted=%s',
  async (seen) => {
    const dir = mkdtempSync(join(tmpdir(), 'delivery-'))
    dirs.push(dir)
    const file = join(dir, 'db.sqlite')
    const path = join(dir, 'rollout-' + thread + '.jsonl')
    const { db, h, server } = fixture(file)
    const job = accepted(h)
    h.engine.report(job.id, { state: 'waiting', summary: 'notice' })
    server.call.mockImplementation(async (_, args) => {
      writeFileSync(
        path,
        seen ? JSON.stringify({ type: 'response_item', payload: args.items[0] }) + '\n' : '',
      )
      throw Error('disconnected')
    })
    h.tick()
    await db.effects.idle()
    expect(mail(db)).toHaveLength(1)
    expect(db.effects.pending('relay')).toBe(true)
    const first = server.call.mock.calls[0][1].items[0]
    await db.effects.drain()
    db.close()
    stores.delete(db)
    const next = fixture(file)
    next.server.call.mockImplementation(async (method) =>
      method === 'thread/read' ? { thread: { id: thread, path, turns: [] } } : {},
    )
    next.db.db.exec('UPDATE effect SET due=0')
    next.h.tick()
    await next.db.effects.idle()
    const calls = next.server.call.mock.calls.filter(([m]) => m === 'thread/inject_items')
    expect(calls).toHaveLength(seen ? 0 : 1)
    if (!seen) expect(calls[0][1].items[0]).toEqual(first)
    expect(mail(next.db)).toHaveLength(0)
    expect(next.db.list('sent')).toEqual([thread])
  },
)
test('history failures do not poison retries or acknowledge a different thread', async () => {
  const { h, server } = fixture()
  server.call
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce({ thread: { id: 'wrong', turns: [] } })
    .mockResolvedValueOnce({
      thread: { id: thread, turns: [{ items: [{ type: 'userMessage', clientId: 'x' }] }] },
    })
  await expect(holds(h.server, thread, 'x')).rejects.toThrow()
  await expect(holds(h.server, thread, 'x')).rejects.toThrow()
  expect(await holds(h.server, thread, 'x')).toBe(true)
})
test('steer RPC only accepts, a matching live message claims exactly its snapshot', async () => {
  const { h, server } = fixture()
  const { id, ref } = accepted(h)
  h.active.set(id, { thread, ref, turn: 't', children: new Set() })
  h.engine.note(id, 'first')
  server.call.mockResolvedValue({})
  await h.steer(id)
  const clientId = server.call.mock.calls[0][1].clientUserMessageId
  expect(clientId).toMatch(/^dsh-superagent:/)
  expect(h.get(id).undelivered).toHaveLength(1)
  h.engine.note(id, 'second')
  await h.steer(id)
  expect(server.call).toHaveBeenCalledTimes(1)
  const item = { type: 'userMessage', clientId }
  server.emit('event', 'item/completed', { threadId: 'other', item })
  expect(h.get(id).undelivered).toHaveLength(2)
  for (let i = 0; i < 2; i++) server.emit('event', 'item/completed', { threadId: thread, item })
  expect(h.get(id).undelivered).toEqual([h.get(id).inputs.at(-1)!.id])
})
test.each([true, false])(
  'disconnected Worker checks history before retrying pending input, seen=%s',
  async (seen) => {
    const { db, h, server } = fixture()
    const { id, ref } = accepted(h)
    h.engine.note(id, 'continue')
    const ids = h.get(id).undelivered
    const clientId = h.delivery.begin(id, ref, thread, ids, 'start')
    const j = db.list<Job>('queue')[0]
    db.remove('queue', j.key)
    db.set('inflight', j.key, { ...j, phase: 'executing' })
    server.call.mockResolvedValue({
      thread: { id: thread, turns: [{ items: seen ? [{ type: 'userMessage', clientId }] : [] }] },
    })
    await h.init()
    expect(db.list('inflight')).toEqual([])
    expect(db.list('queue')).toHaveLength(seen ? 0 : 1)
    expect(h.get(id).undelivered).toEqual(seen ? [] : ids)
    if (seen) expect(h.get(id).attention).toBeTruthy()
  },
)
test('a reply receipt retains the first payload, rolls back, withdraws and cannot claim external delivery', async () => {
  const db = new Store(':memory:')
  stores.add(db)
  const out = new Outbox(db)
  const m = {
    id: 'a',
    channel: { source: 'local', thread: 't', address: {} },
    kind: 'reply' as const,
    text: 'first',
  }
  expect(() =>
    db.atomic(() => {
      out.send(m)
      throw Error('rollback')
    }),
  ).toThrow()
  expect(out.status('a')).toBeUndefined()
  out.send(m)
  out.send({ ...m, text: 'second' })
  out.send({ ...m, id: 'b' })
  out.withdraw('b')
  out.send({ ...m, id: 'external', channel: { ...m.channel, source: 'github' } })
  expect(out.status('a')).toBe('pending')
  db.effects.start()
  await db.effects.idle()
  expect(out.status('a')).toBe('sent')
  expect(out.status('b')).toBeUndefined()
  expect(out.status('external')).toBe('dropped')
  expect(db.events().map((r) => r.message)).toContain('first')
  expect(db.events().map((r) => r.message)).not.toContain('second')
})

test.each([{ itemsView: 'summary' }, { status: 'inProgress' }])(
  'incomplete history cannot prove absence %j',
  async (extra) => {
    const { h, server } = fixture()
    server.call.mockResolvedValue({ thread: { id: thread, turns: [{ ...extra, items: [] }] } })
    await expect(holds(h.server, thread, 'x')).rejects.toThrow(/完整/)
  },
)
test('a notice included with an assessment is recovered by client id without injection', async () => {
  const { h, db, server } = fixture()
  const j = accepted(h)
  h.engine.report(j.id, { state: 'waiting', summary: 'notice' })
  const clientId = h.delivery.prepareBatch(thread, 'eval', mail(db))
  server.call.mockResolvedValue({
    thread: { id: thread, turns: [{ items: [{ type: 'userMessage', clientId }] }] },
  })
  h.tick()
  await db.effects.idle()
  expect(mail(db)).toEqual([])
  expect(server.call.mock.calls.map(([method]) => method)).toEqual(['thread/read'])
})

test.each([true, false])(
  'turn/start response and notification confirm once, event first=%s',
  async (first) => {
    const { server } = fixture()
    const started = vi.fn()
    const event = () =>
      server.emit('event', 'turn/started', { threadId: thread, turn: { id: 'one' } })
    server.call.mockImplementation(async (method, params) => {
      expect(params.clientUserMessageId).toBe('stable')
      if (first) event()
      return { turn: { id: 'one' } }
    })
    const result = Server.prototype.run.call(server, thread, 'test', started, {
      clientUserMessageId: 'stable',
    })
    await new Promise((resolve) => setImmediate(resolve))
    event()
    server.emit('event', 'turn/completed', {
      threadId: thread,
      turn: { id: 'one', status: 'completed' },
    })
    expect(await result).toBe('completed')
    expect(started).toHaveBeenCalledTimes(1)
  },
)

// Audit H. Run the actual Server.run listener, including late events from an old turn.
test.each(['completed', 'inProgress', 'offline', 'hung', 'late', 'noticeOnly'] as const)(
  'committed assessment releases main independently of Eval, history=%s',
  async (mode) => {
    const { db, h, server } = fixture()
    db.set('routerTools', 'main', 5)
    const open = vi.fn(async () => 'replacement')
    Object.assign(server, { open, run: Server.prototype.run, approvals: new Map() })
    let turns = 0
    let resolve!: (data: any) => void
    server.call.mockImplementation(async (method, params) => {
      if (method === 'turn/start') return { turn: { id: 'turn-' + ++turns } }
      if (method === 'thread/read') {
        if (mode === 'offline') throw Error('offline')
        if (mode === 'hung' || mode === 'late')
          return new Promise((ok) => {
            resolve = ok
          })
        return { thread: { id: params.threadId, turns: [{ id: 'turn-1', status: mode }] } }
      }
      return {}
    })
    const flush = () => new Promise<void>((ok) => setImmediate(ok))
    const end = (threadId: string, id: string) =>
      server.emit('event', 'turn/completed', { threadId, turn: { id, status: 'completed' } })
    const ignore = (key: string, id: string, turn: string) =>
      server.handlers.get(key)(
        'orchestrator_route_batch',
        { decisions: [{ trigger_id: id, kind: 'ignore', reason: 'nothing requested' }] },
        turn,
      )
    const job = accepted(h)
    h.submit('first', 'first')
    await flush()
    await ignore(thread, 'first', 'turn-1')
    if (mode !== 'noticeOnly') h.submit('second', 'second')
    h.engine.report(job.id, { state: 'waiting', summary: 'notice' })
    h.tick()
    expect(h.busy.has('main')).toBe(true)
    expect(server.call.mock.calls.map(([m]) => m)).toEqual(['turn/start'])
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      vi.advanceTimersByTime(31000)
      h.tick()
      h.tick()
      await flush()
      if (mode === 'hung') await vi.advanceTimersByTimeAsync(3100)
      if (mode === 'late') end(thread, 'turn-1')
      await flush()
      expect(h.busy.has('main')).toBe(false)
      expect(db.list('inflight')).toEqual([])
      if (mode === 'noticeOnly') {
        h.tick()
        await db.effects.idle('relay')
        expect(mail(db)).toEqual([])
        expect(server.call).toHaveBeenCalledWith(
          'thread/inject_items',
          expect.objectContaining({ threadId: 'replacement' }),
        )
        expect(turns).toBe(1)
        return
      }
      expect(db.list<Job>('queue').map((j) => j.id)).toEqual(['second'])
      expect(db.decisions.byThread('local:first')).toHaveLength(1)
      expect(server.call.mock.calls.filter(([m]) => m === 'thread/read')).toHaveLength(1)
      h.tick()
      await flush()
      const current = mode === 'completed' || mode === 'late' ? thread : 'replacement'
      expect(h.assessing?.thread).toBe(current)
      expect(mail(db)).toEqual([])
      if (mode === 'late' || mode === 'hung') resolve({})
      end(thread, 'turn-1')
      await flush()
      expect(h.assessing?.turn).toBe('turn-2')
      await ignore(current, 'second', 'turn-2')
      end(current, 'turn-2')
      await flush()
      expect(h.busy.size).toBe(0)
      expect(db.decisions.byThread('local:first')).toHaveLength(1)
      expect(db.decisions.byThread('local:second')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  },
)

test('a /tell stop only reaches its explicitly selected worker', async () => {
  const { h } = fixture()
  const { id } = accepted(h)
  const { command } = await import('../src/console.ts')
  expect(await command(h, '/tell ' + id + ' stop')).toContain('已停止')
  expect(h.get(id).ended?.outcome).toBe('stopped')
})

test('legacy follow-up receipt is reconciled with its original envelope', async () => {
  const { db, h, server } = fixture()
  accepted(h)
  h.engine.receive(local('more', 'follow', 'original'))
  const [relay] = mail(db)
  const { envelope, relayId } = await import('../src/inbox.ts')
  const clientId = relayId(relay)
  const dir = mkdtempSync(join(tmpdir(), 'legacy-'))
  dirs.push(dir)
  const path = join(dir, 'rollout-' + thread + '.jsonl')
  const text = clientId + '\n' + envelope([relay], true)
  expect(text).toContain('orchestrator_route')
  expect(envelope([relay])).not.toContain('orchestrator_route')
  writeFileSync(
    path,
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
    }) + '\n',
  )
  db.set('sending', clientId, { thread })
  server.call.mockResolvedValue({ thread: { id: thread, path, turns: [] } })
  db.effects.start()
  await db.effects.idle()
  expect(server.call.mock.calls.map(([m]) => m)).toEqual(['thread/read'])
  expect(mail(db)).toEqual([])
})
