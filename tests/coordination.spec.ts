import { afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { Store, type Job } from '../src/store.ts'
import { Host } from '../src/host.ts'
import { local } from '../src/engine.ts'
import { command } from '../src/console.ts'
import { Github, config } from '../src/github.ts'
import { issueTrigger } from '../src/sources/github-trigger.ts'
import { threadWindow, admissionContext } from '../src/sources/admission-context.ts'
import { TextCache } from '../src/app/cache.ts'
import { coordinate } from '../src/feedback.ts'
import { Server } from '../src/codex.ts'
import * as ws from '../src/workspace.ts'
const stores = new Set<Store>()
afterEach(async () => {
  vi.restoreAllMocks()
  for (const db of stores) {
    await db.effects.drain()
    db.close()
  }
  stores.clear()
})
function fixture(db = new Store(':memory:'), options = config.parse({})) {
  stores.add(db)
  const server = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    init: async () => {},
    open: vi.fn(async () => 'main'),
    call: vi.fn(),
    run: vi.fn(),
    input: Server.prototype.input,
  })
  const h = new Host(db, 'demo', 'demo', options, server as any)
  const e = h.engine
  function accept(id = 'a') {
    e.receive(local('request', id))
    const ticket = e.decide(id, {
      kind: 'accept',
      title: id,
      reason: 'go',
      scope: 'work',
    }).ticketId!
    const job = db.list<Job>('queue').find((j) => j.id === ticket)!
    db.remove('queue', job.key)
    e.assignmentStarted(ticket, job.ref)
    return job
  }
  async function drain() {
    await vi.waitFor(() => expect(h.busy.has('main')).toBe(false))
    await db.effects.idle()
  }
  return { db, h, e, server, accept, drain }
}

test.each(['absent', 'seen', 'running', 'lost', 'committed'] as const)(
  'N: assessment restart, %s',
  async (state) => {
    const { h, e, db } = fixture()
    e.receive(local('request', 'task'))
    e.evaluateDue()
    const [j] = db.list<Job>('queue')
    db.remove('queue', j.key)
    db.set('inflight', j.key, j)
    db.set('session', 'main', 'main')
    db.set('routerTools', 'main', 5)
    const clientId = h.delivery.prepareBatch('main', j.ref, [])
    expect(clientId).toMatch(/^dsh-superagent:/)
    if (state === 'committed') e.decide(j.id, { kind: 'ignore', evalId: j.ref, reason: 'done' })
    const next = fixture(db)
    next.server.call.mockImplementation(async (method) => {
      if (method !== 'thread/read') return {}
      if (state === 'lost') throw Error('offline')
      return {
        thread: {
          id: 'main',
          turns: [
            {
              id: 't',
              status: state === 'running' ? 'inProgress' : 'completed',
              items: state === 'seen' ? [{ type: 'userMessage', clientId }] : [],
            },
          ],
        },
      }
    })
    await next.h.init()
    expect(db.list('inflight')).toEqual([])
    if (state === 'absent') {
      expect(db.list('queue')).toEqual([j])
      expect(next.h.delivery.prepareBatch('main', j.ref, [])).toBe(clientId)
    } else {
      expect(db.list('queue')).toEqual([])
      expect(db.decisions.byThread('local:task').map((d) => d.kind)).toEqual([
        state === 'committed' ? 'ignore' : 'unavailable',
      ])
    }
    expect(next.server.run).not.toHaveBeenCalled()
  },
)

test('turn/start id without an input item or step never reads the person message', async () => {
  const { h, accept, db, server } = fixture()
  const job = accept()
  await command(h, '/tell ' + job.id + ' next')
  const ids = h.get(job.id).undelivered
  vi.spyOn(ws, 'prepare').mockResolvedValue({
    path: 'demo',
    branch: 'b',
    target: 'main',
    base: 'a',
    id: job.id,
  })
  vi.spyOn(h, 'drain').mockResolvedValue()
  server.run.mockImplementation(async (_thread, _prompt, start) => {
    start('cut')
    return 'interrupted'
  })
  const delivery = db.list<Job>('queue')[0]
  await expect(h.execute(delivery)).rejects.toThrow('interrupted')
  expect(h.get(job.id).undelivered).toEqual(ids)
  expect(h.delivery.pending(job.id, job.ref)).toBe(true)
  server.call.mockResolvedValue({
    thread: { id: 'main', turns: [{ id: 'cut', status: 'interrupted', items: [] }] },
  })
  await h.delivery.reconcile(job.id, job.ref)
  expect(h.get(job.id).undelivered).toEqual(ids)
})

// Adapted from upstream tests/tools.spec.ts, one turn dedicated to the relay.
test('a question reaches the main agent without a second request, duplicate and stale calls are harmless', async () => {
  const { h, e, db, accept, server, drain } = fixture()
  const { id } = accept()
  const question = { state: 'progress' as const, summary: 'pending', question: 'A or B?' }
  e.report(id, question)
  e.report(id, question)
  let handle: any
  const seen: string[] = []
  server.run.mockImplementation(async (thread, prompt, start) => {
    start('turn')
    handle = server.handlers.get(thread)
    seen.push(prompt)
    await handle('orchestrator_reply', { ticket_id: id }, 'turn')
    await handle('orchestrator_reply', { ticket_id: id }, 'turn')
    return 'completed'
  })
  h.tick()
  await drain()
  expect(seen[0]).toContain('A or B?')
  expect(h.get(id).attention?.question).toBe('A or B?')
  expect(db.list('out')).toMatchObject([{ text: 'A or B?', status: 'sent' }])
  expect(db.list('feedbackDone')).toMatchObject([{ status: '完成' }])
  await expect(handle('orchestrator_reply', { ticket_id: id }, 'turn')).rejects.toThrow()
  e.report(id, question)
  h.tick()
  await drain()
  expect(server.run).toHaveBeenCalledTimes(1)
})
test('interrupted feedback falls back to a single durable reply; no second model turn', async () => {
  const { e, db, accept } = fixture()
  const { id } = accept()
  e.report(id, { state: 'ready', summary: 'result' })
  const [row] = db.list<any>('feedback')
  db.set('feedback', row.id, { ...row, started: true })
  const { h, server, drain } = fixture(db)
  await h.init()
  h.tick()
  await drain()
  expect(server.run).not.toHaveBeenCalled()
  expect(db.list('out')).toMatchObject([{ text: 'result' }])
})
test.each(['note', 'request_status'] as const)(
  'only offered related waiting workers can receive %s',
  async (action) => {
    const { accept, e, h, db, server, drain } = fixture()
    const { id } = accept(),
      target = accept('b').id,
      other = accept('c').id
    db.set('shared', 'link', { target, source: id })
    e.report(target, { state: 'waiting', summary: 'waiting' })
    e.report(id, { state: 'ready', summary: 'verified facts' })
    const attempted: string[] = []
    server.run.mockImplementation(async (thread, _, start) => {
      start('turn')
      const call = (name: string, args: any) =>
        server.handlers.get(thread)('orchestrator_' + name, args, 'turn')
      for (const [tool, data] of [
        ['read', { path: 'ticket/' + other }],
        ['ticket_note', { ticket_id: target, fact: 'invented' }],
        ['ticket_retry', { ticket_id: id }],
        ['ticket_request_status', { ticket_id: other }],
      ] as const) {
        await expect(call(tool, data)).rejects.toThrow()
        attempted.push(tool)
      }
      await call('ticket_' + action, { ticket_id: target, fact: 'verified facts' })
    })
    coordinate(h)
    await drain()
    expect(attempted).toHaveLength(4)
    expect(h.get(target).undelivered).toHaveLength(1)
    expect(h.get(other).undelivered).toHaveLength(0)
    expect(db.list('feedbackDone')).toMatchObject([{ status: '完成' }])
  },
)
test('one operator grant cannot retry a second failure', async () => {
  const { accept, e, h, db, server, drain } = fixture()
  const { id } = accept()
  e.report(id, { state: 'failed', summary: 'failure' })
  expect(db.list('feedback')).toEqual([])
  await command(h, '/allow-retry ' + id)
  await command(h, '/allow-retry ' + id)
  server.run.mockImplementation(async (thread, _, start) => {
    start('turn')
    await server.handlers.get(thread)('orchestrator_ticket_retry', { ticket_id: id }, 'turn')
  })
  coordinate(h)
  await drain()
  expect(h.get(id).assignments).toHaveLength(2)
  expect(db.list('feedback')).toEqual([])
  expect(db.list<Job>('queue').map((j) => j.kind)).toEqual(['stop', 'launch'])
})
test('pause before feedback start retains the question; superseded versions cannot reply', async () => {
  const { h, accept, e, db, server, drain } = fixture()
  const { id } = accept()
  e.report(id, { state: 'progress', summary: 'pending', question: 'old' })
  server.open.mockImplementationOnce(async () => {
    h.scheduler.pause(true)
    return 'main'
  })
  coordinate(h)
  await drain()
  expect(db.list('feedback')).toHaveLength(1)
  h.scheduler.pause(false)
  e.report(id, { state: 'progress', summary: 'done', question: null })
  coordinate(h)
  await drain()
  expect(db.list('out')).toHaveLength(0)
  expect(server.run).not.toHaveBeenCalled()
})
test('observe evaluates exactly the enabled rules and caches an authorized source window without launching', async () => {
  const options = config.parse({
    models: { observe: 'observe-model' },
    promptAppend: { observe: 'repo convention' },
    rules: [{ id: 'bug', name: 'bug', instruction: 'fix confirmed bug', enabled: true }],
    github: { repository: 'demo/repo', account: 'robot', allowed: ['alice'], observeIssues: true },
  })
  const { h, e, db, server, drain } = fixture(undefined, options)
  h.github = new Github(h, options.github!, 'fixture')
  const issue = {
    id: 4,
    number: 4,
    state: 'open',
    created_at: new Date().toISOString(),
    user: { login: 'alice' },
    title: 'bug',
    body: 'fix bug',
    html_url: 'https://github.com/demo/repo/issues/4',
  }
  const api = vi
    .spyOn(h.github, 'api')
    .mockImplementation(async (path) =>
      path.includes('comments')
        ? [{ id: 6, user: { login: 'mallory' }, body: 'hidden-text' }]
        : issue,
    )
  const trigger = issueTrigger(issue, 'robot')
  e.receive(trigger)
  const checks: string[] = []
  server.run.mockImplementation(async (thread, prompt, start, opts) => {
    start('t')
    expect(opts.model).toBe('observe-model')
    expect(prompt).toContain('repo convention')
    const call = (name: string, d: any) =>
      server.handlers.get(thread)('orchestrator_' + name, d, 't')
    await expect(call('eval_read', { trigger_id: 'unknown' })).rejects.toThrow()
    for (let i = 0; i < 2; i++) checks.push(await call('eval_read', { trigger_id: trigger.id }))
    const verdict = {
      decision: 'accept',
      rule_assessments: [{ rule_id: 'bug', matched: true, reason: 'confirmed' }],
      direction: {
        implementation_requested: true,
        target_basis: 'specified',
        requires_design_decision: false,
        evidence: 'fix',
      },
      intent_evidence: 'fix bug',
      title: 'bug',
      scope: 'fix',
      reason: 'clear',
    }
    await expect(call('eval_decide', { ...verdict, rule_assessments: [] })).rejects.toThrow()
    await expect(call('eval_decide', { ...verdict, intent_evidence: 'invented' })).rejects.toThrow()
    await call('eval_decide', verdict)
    return 'completed'
  })
  h.tick()
  await drain()
  expect(checks).toHaveLength(2)
  expect(checks[0]).toEqual(checks[1])
  expect(checks[0]).toContain('fix bug')
  expect(checks[0]).not.toContain('hidden-text')
  expect(api).toHaveBeenCalledTimes(2)
  expect(db.tickets.list()).toHaveLength(0)
  expect(await command(h, '/observations')).toContain('would_accept')
})

test('cache evicts least recently used and source window refuses a repeated cursor', async () => {
  const c = new TextCache(2)
  c.set('a', 'a')
  c.set('b', 'b')
  c.get('a')
  c.set('c', 'c')
  expect(c.get('b')).toBeUndefined()
  await expect(
    admissionContext(
      { messageId: 'a', read: async () => ({ messages: [], body: {}, next: 'x' }) },
      {} as any,
      3,
    ),
  ).rejects.toThrow(/cursor/)
})
// Unmodified window cases from DeepSeek tests/admission-context.spec.ts.
import { it } from 'vitest'
import type { ContextMessage } from '../src/sources/kind.ts'
const message = (index: number): ContextMessage => ({
  id: `om_${index}`,
  from: 'ou_user',
  at: String(index),
  text: `Message ${index}`,
})
it('returns the thread opening and trigger neighbors with exact internal and trailing gaps', () => {
  const result = threadWindow(
    Array.from({ length: 40 }, (_, i) => message(i)),
    'om_25',
  )
  expect(result.entries.map((item: { position: number }) => item.position)).toEqual([
    1, 2, 3, 4, 5, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
  ])
  expect(result.entries[5]?.omitted_before).toBe(15)
  expect(result.omitted_after).toBe(9)
  expect(result.source_found).toBe(true)
})
it('deduplicates overlapping windows and reports an absent source without inventing neighbors', () => {
  const messages = Array.from({ length: 12 }, (_, i) => message(i))
  expect(
    threadWindow(messages, 'om_3').entries.map((item: { position: number }) => item.position),
  ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  expect(threadWindow(messages, 'om_absent')).toMatchObject({
    source_found: false,
    loaded_messages: 12,
    omitted_after: 7,
  })
})

test('worker answer is bound to a read follow-up, then delivered by a separate feedback turn', async () => {
  const { h, db, accept, server, drain } = fixture()
  const { id } = accept()
  await command(h, '/tell ' + id + ' why?')
  const delivery = db.list<Job>('queue')[0]
  db.remove('queue', delivery.key)
  vi.spyOn(ws, 'prepare').mockResolvedValue({
    path: 'demo',
    branch: 'b',
    target: 'main',
    base: 'a',
    id,
  })
  vi.spyOn(h, 'drain').mockResolvedValue()
  const input = h.get(id).inputs.find((i) => i.kind === 'trigger')!
  if (input.kind !== 'trigger') throw Error('missing follow-up')
  server.run.mockImplementationOnce(async (thread, _, start) => {
    start('worker')
    const send = (trigger_id: string) =>
      server.handlers.get(thread)(
        'orchestrator_answer',
        { trigger_id, text: 'verified answer' },
        'worker',
      )
    await expect(send('original')).rejects.toThrow()
    await send(input.triggerId)
    return 'completed'
  })
  await h.execute(delivery)
  h.active.delete(id)
  expect(db.list('feedback')).toMatchObject([{ purpose: 'answer', trigger: input.triggerId }])
  server.run.mockImplementationOnce(async (thread, _, start) => {
    start('answer')
    await server.handlers.get(thread)('orchestrator_reply', { ticket_id: id }, 'answer')
    return 'completed'
  })
  h.tick()
  await drain()
  expect(h.get(id).answers).toEqual([])
  expect(db.list('out')).toMatchObject([{ text: 'verified answer', status: 'sent' }])
  expect(await command(h, '/feedback')).toContain('verified answer')
})

test('a relay bundled with a recovered candidate is not injected again after a lost start response', async () => {
  const { db, e, h, accept } = fixture()
  const { id } = accept()
  e.report(id, { state: 'waiting', summary: 'notice' })
  e.receive(local('request', 'task'))
  e.evaluateDue()
  const j = db.list<Job>('queue').find((j) => j.kind === 'assessment')!
  db.remove('queue', j.key)
  db.set('inflight', j.key, j)
  const clientId = h.delivery.prepareBatch('main', j.ref, db.list('inbox'))
  const next = fixture(db)
  next.server.call.mockImplementation(async () => ({
    thread: {
      id: 'main',
      turns: [{ id: 'active', status: 'inProgress', items: [{ type: 'userMessage', clientId }] }],
    },
  }))
  await next.h.init()
  expect(db.list('inbox')).toEqual([])
  expect(db.list('sent')).toEqual(['main'])
  expect(db.effects.pending('relay')).toBe(false)
  expect(next.server.call).toHaveBeenCalledWith('turn/interrupt', {
    threadId: 'main',
    turnId: 'active',
  })
  expect(db.decisions.byThread('local:task')).toMatchObject([{ kind: 'unavailable' }])
})

test('a steady candidate stream yields to feedback and regains the main slot', async () => {
  const { db, h, e, server, drain, accept } = fixture()
  const { id } = accept()
  const order: string[] = []
  server.run.mockImplementation(async (thread, prompt, start) => {
    start('t')
    const call = server.handlers.get(thread)
    if (prompt.includes('ticket_request_status') || prompt.includes('"purpose":"attention"')) {
      order.push('feedback')
      await call('orchestrator_reply', { ticket_id: id }, 't')
    } else {
      const trigger_id = order.length ? 'second' : 'first'
      order.push(trigger_id)
      await call(
        'orchestrator_route_batch',
        { decisions: [{ kind: 'ignore', trigger_id, reason: 'test' }] },
        't',
      )
    }
    return 'completed'
  })
  h.submit('first', 'first')
  await drain()
  e.report(id, { state: 'progress', summary: 'pending', question: 'A or B?' })
  h.submit('second', 'second')
  await drain()
  h.tick()
  await drain()
  expect(order).toEqual(['first', 'feedback', 'second'])
  expect(db.list('feedback')).toEqual([])
})

test('a stop during feedback opening suppresses stale tools and reply', async () => {
  const { accept, server, e, h, db, drain } = fixture()
  const { id } = accept()
  e.report(id, { state: 'progress', summary: 'waiting', question: 'old' })
  server.open.mockImplementationOnce(async () => {
    e.stopTicket(id, 'cancel')
    return 'new'
  })
  coordinate(h)
  await drain()
  expect(server.run).not.toHaveBeenCalled()
  expect(db.list('out')).toEqual([])
  expect(db.list('feedbackDone')).toMatchObject([{ status: '已失效' }])
})
