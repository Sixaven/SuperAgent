import { Delegation } from '../src/delegate.ts'
import { link } from '../src/inbox.ts'
import { dispatchCard, inputResource } from '../src/worker-card.ts'
import { workerResource, workerRead } from '../src/resources.ts'

import { test, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { Server } from '../src/codex.ts'
import { config } from '../src/github.ts'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { local } from '../src/engine.ts'
import { command } from '../src/console.ts'
import { prompts, registerPrompts, policies } from '../src/history.ts'
import { instructions } from '../src/prompts.ts'
import { preview, followupRelay } from '../src/relay.ts'
import { transient } from '../src/transient.ts'

function fixture() {
  const db = new Store(':memory:')
  const server = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    approvals: new Map(),
  }) as unknown as Server
  return { db, server, h: new Host(db, 'demo', 'demo', undefined, server) }
}
test('settings and prompt revisions are atomic, immutable and survive reloading identical defaults', async () => {
  const { db, h } = fixture()
  try {
    expect(registerPrompts(db, instructions)).toBe(1)
    expect(() =>
      db.atomic(() => {
        registerPrompts(db, { main: 'aborted' })
        throw Error('rollback')
      }),
    ).toThrow()
    expect(prompts(db).list()).toHaveLength(1)
    expect(registerPrompts(db, { ...instructions, main: 'updated' })).toBe(2)
    expect(JSON.parse(await command(h, '/prompts 1')).config.main).toBe(instructions.main)
    expect(await command(h, '/prompts')).toContain('前版 1')
    h.engine.authorization.update({ delivery: 'local', evaluation: 'off' })
    h.engine.authorization.update({ delivery: 'local', evaluation: 'off' })
    expect(
      policies(db)
        .list()
        .map((x) => x.revision),
    ).toEqual([2, 1])
    expect(JSON.parse(await command(h, '/policies 2')).settings.eval.mode).toBe('off')
    expect(JSON.parse(await command(h, '/policies 1')).settings.eval.mode).toBe('observe')
  } finally {
    db.db.close()
  }
})
test('trace distinguishes pending, accepted, and consumed messages without logging prompt data', async () => {
  const { db, h } = fixture()
  try {
    h.engine.receive(local('private text', 'a'))
    h.engine.decide('a', { kind: 'accept', title: 'task', scope: 'task', reason: 'ok' })
    const [job] = db.list<Job>('queue')
    h.engine.assignmentStarted(job.id, job.ref)
    await command(h, '/tell ' + job.id + ' confidential')
    const key = h.delivery.begin(job.id, job.ref, 'thread', h.get(job.id).undelivered, 'steer')
    const trace = () => command(h, '/trace ' + job.id)
    expect(await trace()).toContain('回执待核对')
    h.delivery.confirm('thread', key, false)
    expect(await trace()).toContain('接口已接收')
    h.delivery.confirm('thread', key, true)
    expect(await trace()).toContain('已读 1')
    expect(await trace()).not.toMatch(/confidential|private text|接口已接收/)
  } finally {
    db.db.close()
  }
})
test('pinned DeepSeek cards, notices and transport examples', () => {
  expect(preview('a\n \t' + 'b'.repeat(170))).toBe('a ' + 'b'.repeat(158))
  expect(followupRelay({ trigger_id: 'abc' }, [])).toMatchObject({
    id: 'followup:abc',
    text: expect.stringContaining('"kind":"follow_up"'),
  })
  expect([408, 429, 500, 505, 403, 404].map((status) => transient({ status }))).toEqual([
    true,
    true,
    true,
    true,
    false,
    false,
  ])
  expect(transient(Object.assign(Error('error'), { code: 'EAI_AGAIN' }))).toBe(true)
  expect(transient('HTTP 505')).toBe(false)
})

test('policy history identifies individual allowlist changes', async () => {
  const { db, h } = fixture()
  try {
    for (const allowed of [
      ['alice', 'bob'],
      ['bob', 'charlie'],
    ])
      h.engine.authorization.update(
        config.parse({ github: { repository: 'org/demo', account: 'bot', allowed } }),
      )
    expect(JSON.parse(await command(h, '/policies 3')).changes).toEqual([
      { code: 'sourceRowsAdded', source: 'github', field: 'allowed', items: ['charlie'] },
      { code: 'sourceRowsRemoved', source: 'github', field: 'allowed', items: ['alice'] },
    ])
  } finally {
    db.db.close()
  }
})

test('stream status reports replay boundary and effective delay without leaking error bodies', async () => {
  const { db } = fixture()
  try {
    const { sourceHealth } = await import('../src/history.ts')
    db.set('githubStream', 'thread:1:review', {
      cursor: 'saved',
      attempts: 1,
      due: 2000,
      error: 'secret',
    })
    const line = sourceHealth(db, { next: 1000, limitedUntil: 3000 })
    expect(line).toContain(
      'thread:1:review 游标 saved 连续失败 1 次，复查 1970-01-01T00:00:03.000Z',
    )
    expect(line).not.toContain('secret')
  } finally {
    db.db.close()
  }
})

test.each(['early', 'late', 'stale', 'duplicate', 'empty', 'cancelled', 'bounded'])(
  'I: child answer belongs to the confirmed turn (%s)',
  async (order) => {
    const { server, db } = fixture()
    const d = new Delegation(
      server,
      db,
      'target',
      { thread: 'parent', ref: 'assignment', children: new Set() },
      'demo',
      'scope',
    )
    server.open = async () => 'child'
    server.run = Server.prototype.run
    server.input = Server.prototype.input
    server.call = async (method) => {
      if (method !== 'turn/start') return {}
      const item = (turnId: string, text: string, threadId = 'child', phase = 'final_answer') =>
        server.emit('event', 'item/completed', {
          threadId,
          turnId,
          item: { type: 'agentMessage', text, phase },
        })
      const send = () => {
        if (order !== 'stale') item('current', order === 'empty' ? ' ' : 'verified')
        if (order === 'duplicate') item('current', 'verified')
        item('current', 'draft', 'child', 'commentary')
        item('current', 'wrong worker', 'other')
        item('previous', 'wrong turn')
        if (order === 'bounded') for (let i = 0; i < 20; i++) item(String(i), 'stale')
        if (order === 'cancelled') d.stop()
        server.emit('event', 'turn/completed', {
          threadId: 'child',
          turn: { id: 'current', status: 'completed' },
        })
      }
      if (order === 'late') setImmediate(send)
      else send()
      return { turn: { id: 'current' } }
    }
    try {
      const result = JSON.parse(await d.launch(['inspect']))
      expect(result).toHaveLength(1)
      if (['early', 'late', 'duplicate'].includes(order))
        expect(result[0]).toMatchObject({ state: 'completed', result: 'verified' })
      else expect(result[0].state).toBe(order === 'cancelled' ? 'interrupted' : 'failed')
      expect(server.listenerCount('event')).toBe(1)
    } finally {
      db.close()
    }
  },
)

function workers() {
  const { db, h } = fixture()
  const e = h.engine
  const start = (id: string, goal = id) => {
    e.receive(local(goal, id))
    const ticket = e.decide(id, {
      kind: 'accept',
      scope: 'scope',
      title: 'task',
      reason: 'requested',
    }).ticketId!
    const ref = h.get(ticket).assignments[0].id
    e.assignmentStarted(ticket, ref)
    db.set('workerTools', ticket, 7)
    return ticket
  }
  const read = (id: string, path: string, page = 1) =>
    JSON.parse(workerResource(db, e, id, workerRead.name, { path, page }))
  return { db, h, e, start, read }
}
test('O: first assignment, subsequent triggers and paged worker resources share stable references', () => {
  const { db, h, e, start, read } = workers()
  try {
    const goal = 'x'.repeat(4100) + 'end'
    const a = start('origin', goal)
    const b = start('other')
    const t = h.get(a)
    const ref = t.assignments[0].id
    const card = dispatchCard(db, e, t, ref, true)
    expect(card).toMatchObject({
      ticket_id: a,
      assignment_id: ref,
      trigger: {
        trigger_id: 'origin',
        thread: 'local:origin',
        from: 'operator',
        read: 'trigger/origin',
        chars: goal.length,
      },
    })
    expect(JSON.stringify(card)).not.toContain(goal)
    const path = 'ticket/' + a
    expect(read(a, 'trigger/origin', 2)).toEqual({ text: goal.slice(4000), more: false })
    expect(read(a, path + '/assignment').text).toBe('scope')
    expect(read(a, path).threads).toContainEqual({ thread: 'local:origin' })
    expect(() => read(b, path)).toThrow()
    expect(() => read(b, 'thread/local:origin')).toThrow()
    e.receive(local(goal, 'more', 'origin'))
    const updated = h.get(a)
    expect(h.inputs(updated, updated.undelivered)).toContainEqual(
      expect.objectContaining({ triggerId: 'more', thread: 'local:origin', read: 'trigger/more' }),
    )
    expect(read(a, 'thread/local:origin').items[0].trigger_id).toBe('more')
    const input = inputResource(a, updated.inputs[0].id)
    expect(read(a, input).text).toContain('more')
    for (let i = 0; i < 12; i++) e.note(a, 'note ' + i)
    expect(read(a, path + '/inputs').items).toHaveLength(10)
    expect(read(a, path + '/inputs', 2).items).toHaveLength(3)
    e.report(a, { state: 'waiting', summary: 'report' })
    const report = read(a, path + '/assignments').items[0].report
    expect(read(a, report.read).text).toBe('report')
    expect(read(a, path + '/result').text).toBe('report')
    const latest = read(a, path + '/transcript').items[0]
    expect(read(a, latest.read).text).toBe('report')
    expect(() => read(b, latest.read)).toThrow()
    db.set('withdrawn', 'more', true)
    expect(() => read(a, input)).toThrow()
    expect(() => read(a, 'trigger/more')).toThrow()
    expect(read(a, 'thread/local:origin').items.map((m: any) => m.trigger_id)).toEqual(['origin'])
  } finally {
    db.close()
  }
})

test('J: shared version addresses immutable full text and checks active subscription on each page', () => {
  const { db, h, e, start, read } = workers()
  try {
    const a = start('source')
    const b = start('receiver')
    const outsider = start('outsider')
    link(db, b, a)
    for (const suffix of ['one', 'two', 'one'])
      e.report(a, { state: 'waiting', summary: 'x'.repeat(4100) + suffix })
    const t = h.get(b)
    const refs = t.inputs.flatMap((i) =>
      i.kind === 'note' ? [JSON.parse(i.text.slice(i.text.indexOf('{'))).read] : [],
    )
    expect(refs).toHaveLength(2)
    expect(read(b, refs[0], 2).text).toBe('x'.repeat(100) + 'one')
    expect(read(b, refs[1], 2).text).toBe('x'.repeat(100) + 'two')
    expect(() => read(outsider, refs[0])).toThrow()
    expect(() => read(b, 'ticket/' + a + '/result')).toThrow()
    db.remove('links', a + ':' + b)
    link(db, b, a)
    expect(() => read(b, refs[0], 2)).toThrow()
    expect(JSON.stringify(h.inputs(t, t.undelivered))).not.toContain('xxxx')
    expect(read(b, 'ticket/' + b + '/inputs').items).toEqual([])
  } finally {
    db.close()
  }
})

test('batch peers get read paths, never stale or unlisted instructions', () => {
  const { h, db, e, read } = workers()
  try {
    e.receive(local('start', 'primary', 'combined'))
    e.receive(local('more', 'peer', 'combined'))
    e.evaluateDue()
    const evalId = e.candidate('primary')!.evalId
    const id = e.decide('primary', {
      kind: 'accept',
      title: 'job',
      reason: 'test',
      scope: 'scope',
      evalId,
    }).ticketId!
    const t = h.get(id)
    const card = () => dispatchCard(db, e, t, t.assignments[0].id, true)
    const peer = t.origin.triggerIds.find((k) => k !== t.origin.triggerId)!
    const path = 'trigger/' + peer
    expect(card().batch.map((m) => m.read)).toEqual([path])
    expect(read(id, path).text).toBe(db.triggers.get(peer)!.text)
    db.set('withdrawn', peer, true)
    expect(card().batch).toEqual([])
    expect(() => read(id, path)).toThrow()
  } finally {
    db.close()
  }
})
