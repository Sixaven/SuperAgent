// Adapted from tests/tools.spec.ts at DeepSeek 8c32a9d.
import { test, expect, afterEach } from 'vitest'
import { Store } from '../src/store.ts'
import { build, local } from '../src/engine.ts'
import { applyBatch, applyLegacy, names } from '../src/routing.ts'
import { workerResource, ack, workerRead, unrelated } from '../src/resources.ts'
import { RoutingContext } from '../src/context.ts'
const databases: Store[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.db.close()
})
function fixture() {
  const db = new Store(':memory:')
  databases.push(db)
  const e = build(db)
  function offer(id: string, text = id) {
    e.receive(local(text, id))
    e.evaluateDue()
    return e.candidate(id)!
  }
  function decide(cards: ReturnType<typeof offer>[], items: unknown[]) {
    return applyBatch(e, cards, items, db, () => {})
  }
  const accept = (trigger_id: string) => ({
    trigger_id,
    kind: 'accept',
    title: 'test',
    worktree_name: 'test-case',
    acknowledgement: '修复测试',
  })
  const start = (id: string) => decide([offer(id)], [accept(id)]).results[0].ticket_id!
  return { db, e, offer, decide, accept, start }
}
test('batch commits valid siblings independently and never repeats stale work', () => {
  const { db, offer, decide, accept } = fixture()
  const cards = ['a', 'b', 'c'].map((x) => offer(x))
  const r = decide(cards, [
    accept('a'),
    accept('a'),
    { ...accept('b'), note: '测试'.repeat(100) },
    accept('c'),
    accept('unknown'),
  ])
  expect(r.results.map((x) => x.ok)).toEqual([true, false, false, true, false])
  expect(decide(cards, [accept('a')]).decided).toBe(false)
  expect(db.list('out')).toHaveLength(2)
  expect(db.tickets.list()).toHaveLength(2)
})
test('operator can name an exact ticket across threads, not a substring or an unoffered target', () => {
  const { e, offer, decide, start } = fixture()
  const id = start('a')
  expect(names('a' + id)).toEqual([])
  const stop = { kind: 'stop', trigger_id: 'b', ticket_id: id }
  expect(decide([offer('b', 'stop ' + id.slice(0, 8))], [stop]).decided).toBe(false)
  const card = offer('c', 'stop ' + id)
  expect(card.tickets.map((t) => t.id)).toContain(id)
  expect(decide([card], [{ ...stop, trigger_id: 'c' }]).decided).toBe(true)
  expect(e.candidate('c')).toBeUndefined()
})
test('worker reads reached text only, cannot drop origin, ack is idempotent', () => {
  const { db, e, start } = fixture()
  const id = start('a')
  start('b')
  const call = (name: string, d: Record<string, unknown>) => workerResource(db, e, id, name, d)
  expect(() => call(workerRead.name, { path: 'triggers/b', page: 1 })).toThrow()
  expect(call(workerRead.name, { path: 'triggers/a', page: 1 })).toContain('"text":"a"')
  expect(() => call(unrelated.name, { thread: 'local:a', reason: 'wrong' })).toThrow()
  e.receive(local('new', 'add', 'a'))
  const data = { trigger_id: 'add', text: '补充测试' }
  expect(() => call(ack.name, { ...data, text: '测试'.repeat(220) })).toThrow()
  expect(JSON.parse(call(ack.name, data)).reused).toBe(false)
  expect(JSON.parse(call(ack.name, data)).reused).toBe(true)
  expect(db.triggers.disposition('add')?.acked).toEqual([id])
})
test('Chinese quotes count segmented words, context subscription can be dropped', () => {
  const { db, e, start } = fixture()
  const id = start('a'),
    watcher = start('w')
  e.followForContext(watcher, { source: 'local', id: 'a' })
  workerResource(db, e, watcher, unrelated.name, { thread: 'local:a', reason: 'not related' })
  expect(db.threads.get('local:a')?.subscriptions).not.toContain(watcher)
  const text = '教师教材'.repeat(120)
  e.report(id, { state: 'waiting', summary: text })
  const ctx = new RoutingContext(db)
  expect(() => ctx.stage(id, text)).toThrow()
  expect(() => ctx.stage(id, '教师教材')).not.toThrow()
})

test.each(['attach', 'stop'])(
  'rejects a stale %s after a manual retry in both tool versions',
  (kind) => {
    const { db, e, offer, decide, start } = fixture()
    const id = start('a')
    e.assignmentStarted(id, db.tickets.get(id)!.assignments[0].id)
    e.report(id, { state: 'failed', summary: 'offline' })
    const card = offer('b', kind + ' ' + id)
    e.retryTicket(id)
    const item = { kind, trigger_id: 'b', ticket_id: id }
    expect(decide([card], [item])).toMatchObject({
      decided: false,
      results: [{ ok: false, error: expect.stringContaining('状态已变化') }],
    })
    expect(() =>
      applyLegacy(e, card, { kind, target: id, reason: 'user request' }, db, () => {}),
    ).toThrow(/状态已变化/)
    expect(db.tickets.get(id)?.ended).toBeUndefined()
    expect(e.candidate('b')?.evalId).toBe(card.evalId)
  },
)
test('a concurrent stop invalidates the card and a new stop on an ended ticket reports ignore', () => {
  const { db, e, offer, decide, start } = fixture()
  const id = start('a')
  const card = offer('b', 'stop ' + id)
  const item = { kind: 'stop', trigger_id: 'b', ticket_id: id }
  e.stopTicket(id, 'earlier')
  expect(decide([card], [item]).decided).toBe(false)
  expect(decide([e.candidate('b')!], [item])).toMatchObject({
    decided: true,
    results: [{ ok: false, decision: 'ignore', reason: expect.any(String) }],
  })
  expect(db.tickets.get(id)?.ended?.reason).toBe('earlier')
})
test('legacy attachment cannot bypass the upstream note limit', () => {
  const { db, e, offer, start } = fixture()
  const id = start('a')
  const card = offer('b', 'attach ' + id)
  expect(() =>
    applyLegacy(e, card, { kind: 'attach', target: id, reason: 'word '.repeat(31) }, db, () => {}),
  ).toThrow(/note/)
  expect(e.candidate('b')?.evalId).toBe(card.evalId)
})
