import { mail, acknowledge } from '../src/inbox.ts'
import { untilQuiet, type Execution } from '../src/settle.ts'
import { RoutingContext, reports } from '../src/context.ts'
import { Delegation } from '../src/delegate.ts'
import { EventEmitter } from 'node:events'
import { test, expect, vi } from 'vitest'
import { Server } from '../src/codex.ts'
import { command } from '../src/console.ts'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { local } from '../src/engine.ts'
import { Github, config } from '../src/github.ts'
import * as ws from '../src/workspace.ts'
function fixture() {
  const server = Object.assign(new EventEmitter(), {
    approvals: new Map(),
    handlers: new Map(),
    init: async () => {},
    send: vi.fn(),
  }) as any as Server
  const db = new Store(':memory:')
  const h = new Host(db, 'demo', 'demo', [], server)
  return { h, db, server }
}
test('disconnected TUI does not grant approval, reply is one shot', async () => {
  const { h, server, db } = fixture()
  const answer = Server.prototype.receive.call(server, {
    id: 45,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: 't', turnId: 'r', command: 'echo test' },
  })
  expect(await command(h, '/approvals')).toContain('echo test')
  expect(server.send).not.toHaveBeenCalled()
  await command(h, '/deny 45')
  await answer
  expect(server.send).toHaveBeenCalledWith({ id: 45, result: { decision: 'decline' } })
  await expect(command(h, '/approve 45')).rejects.toThrow()
  db.db.close()
})
test('interrupted work requires a human before retry and preserves assignment history', async () => {
  const { h, db } = fixture(),
    e = h.engine
  e.receive(local('check', 'a'))
  e.evaluateDue()
  const [j] = db.list<Job>('queue')
  e.decide(j.id, { evalId: j.ref, kind: 'accept', title: 'check', scope: 'check', reason: 'ok' })
  const [job] = db.list<Job>('queue')
  e.assignmentStarted(job.id, job.ref)
  db.set('inflight', job.key, job)
  db.set('delegates:' + job.id, 'sub', { id: 'sub', task: 'inspect', state: 'running' })
  await h.init()
  expect(await command(h, '/tasks ' + job.id)).toContain('宿主中断')
  expect(db.list('queue')).toHaveLength(0)
  expect(h.get(job.id).attention).toBeTruthy()
  await command(h, '/retry ' + job.id)
  expect(h.get(job.id).assignments).toHaveLength(2)
  expect(h.current(job)).toBeUndefined()
  db.db.close()
})
test('publication reconciles an existing PR and refuses a mismatched remote', async () => {
  const { h, db } = fixture()
  const cfg = config.parse({ github: { repository: 'sample/demo', account: 'dev' } }).github!
  const hub = new Github(h, cfg, 'test')
  const git = vi.spyOn(ws, 'git').mockResolvedValue('https://github.com/sample/demo.git')
  try {
    const api = vi
      .spyOn(hub, 'api')
      .mockResolvedValue([{ state: 'open', base: { ref: 'main' }, number: 11, html_url: 'mock' }])
    const w = { path: 'dir', id: 'ticket', branch: 'superagent/test', base: 'base', target: 'main' }
    expect(await hub.publish(w, 'ok')).toBe('11')
    expect(api).toHaveBeenCalledTimes(1)
    expect(git).toHaveBeenCalledWith('dir', 'push', 'origin', 'HEAD:refs/heads/superagent/test')
    git.mockResolvedValue('https://github.com/other/project.git')
    await expect(hub.publish(w, 'ok')).rejects.toThrow()
    expect(api).toHaveBeenCalledTimes(1)
  } finally {
    git.mockRestore()
    db.db.close()
  }
})
test('terminal cleanup waits for the child even after its turn is idle', async () => {
  const { h, db, server } = fixture()
  server.cancelApprovals = vi.fn()
  const calls: string[] = []
  let cleaned = false
  server.call = vi.fn(async (method: string, p: { threadId: string }) => {
    calls.push(method + ':' + p.threadId)
    if (method === 'thread/read') return { thread: { status: { type: 'idle' } } }
    if (method === 'thread/backgroundTerminals/clean') {
      cleaned = true
      return {}
    }
    if (method === 'thread/backgroundTerminals/list')
      return { data: p.threadId === 'child' && !cleaned ? [{ itemId: 'busy' }] : [] }
    throw Error(method)
  })
  await h.drain({ thread: 'parent', ref: 'test', children: new Set(['child']), stopping: true })
  expect(calls.filter((x) => x.endsWith(':child'))).toEqual([
    'thread/read:child',
    'thread/backgroundTerminals/list:child',
    'thread/backgroundTerminals/clean:child',
    'thread/backgroundTerminals/list:child',
  ])
  expect(calls).not.toContain('thread/backgroundTerminals/clean:parent')
  db.db.close()
})
test('a failed child check does not prevent sibling cleanup', async () => {
  const { h, db, server } = fixture()
  server.cancelApprovals = vi.fn()
  const inspected = new Set<string>()
  server.call = vi.fn(async (method: string, p: { threadId: string }) => {
    if (p.threadId === 'bad') throw Error('cannot inspect')
    if (method === 'thread/read') return { thread: { status: { type: 'idle' } } }
    inspected.add(p.threadId)
    return { data: [] }
  })
  await expect(
    h.drain({ thread: 'parent', ref: 'test', children: new Set(['bad', 'good']), stopping: true }),
  ).rejects.toThrow('cannot inspect')
  expect(inspected).toEqual(new Set(['parent', 'good']))
  db.db.close()
})
test('PR publication retries after lost create response without a second POST', async () => {
  const { h, db } = fixture()
  const hub = new Github(
    h,
    config.parse({ github: { repository: 'sample/demo', account: 'dev' } }).github!,
    'fixture',
  )
  const git = vi.spyOn(ws, 'git').mockResolvedValue('https://github.com/sample/demo.git')
  const w = { path: 'dir', id: 'job', branch: 'superagent/job', base: 'base', target: 'main' }
  const api = vi.spyOn(hub, 'api')
  let created = false
  api.mockImplementation(async (path, body) => {
    if (path === '/pulls' && body) {
      created = true
      throw Error('lost response')
    }
    return created ? [{ number: 13, state: 'open', base: { ref: 'main' }, html_url: 'pr' }] : []
  })
  try {
    vi.spyOn(h, 'get').mockReturnValue({ title: 'example' } as ReturnType<Host['get']>)
    await expect(hub.publish(w, 'summary')).rejects.toThrow('lost response')
    expect(await hub.publish(w, 'summary')).toBe('13')
    expect(api.mock.calls.filter(([path]) => path === '/pulls')).toHaveLength(1)
    git.mockResolvedValue('https://github.com/sample/demo.git\nhttps://github.com/extra/demo.git')
    await expect(hub.publish(w, 'summary')).rejects.toThrow('origin')
    expect(git.mock.calls.filter(([, action]) => action === 'push')).toHaveLength(2)
  } finally {
    git.mockRestore()
    db.db.close()
  }
})
test('TUI retains unsettled state after failure and supports explicit cleanup on a stopped ticket', async () => {
  const { h, db } = fixture()
  h.engine.receive(local('check', 'a'))
  h.engine.evaluateDue()
  const [j] = db.list<Job>('queue')
  h.engine.decide(j.id, {
    kind: 'accept',
    title: 'cleanup',
    scope: 'demo',
    reason: 'test',
    evalId: j.ref,
  })
  const [t] = db.tickets.list()
  h.engine.stopTicket(t.id)
  db.set('unsettled', t.id, { thread: 'parent', ref: t.assignments[0].id, children: ['child'] })
  const drain = vi.spyOn(h, 'drain').mockRejectedValueOnce(Error('busy')).mockResolvedValueOnce()
  expect(await command(h, '/list')).toContain('/settle')
  await expect(command(h, '/settle ' + t.id)).rejects.toThrow('busy')
  expect(h.busy.size).toBe(0)
  expect(db.get('unsettled', t.id)).toBeTruthy()
  expect(await command(h, '/settle ' + t.id)).toBe('已收尾')
  expect(drain).toHaveBeenCalledWith(
    expect.objectContaining({ thread: 'parent', stopping: true, children: new Set(['child']) }),
  )
  expect(db.get('unsettled', t.id)).toBeUndefined()
  expect(h.get(t.id).ended?.outcome).toBe('stopped')
  db.db.close()
})

function accepted() {
  const f = fixture()
  const { h, db } = f
  h.engine.receive(local('original', 'original'))
  h.engine.evaluateDue()
  h.engine.decide('original', {
    kind: 'accept',
    title: 'first',
    scope: 'original',
    reason: 'request',
  })
  const [job] = db.list<Job>('queue')
  db.remove('queue', job.key)
  h.engine.assignmentStarted(job.id, job.ref)
  return { ...f, job, id: job.id }
}
test('targeted operator input reaches only the selected ticket and resumes in core order', async () => {
  const { h, db, id } = accepted()
  h.engine.receive(local('second', 'second'))
  const second = h.engine.decide('second', {
    kind: 'accept',
    title: 'other',
    scope: 'other',
    reason: 'ok',
  }).ticketId!
  for (const key of [id, second])
    h.engine.bindThread(key, { source: 'local', id: 'original' }, false)
  await command(h, '/tell ' + id + ' new request')
  expect(h.get(second).inputs).toEqual([])
  expect(h.get(id).undelivered).toHaveLength(1)
  h.engine.inputsDelivered(id, h.get(id).assignments[0].id, h.get(id).undelivered)
  h.engine.threadClosed({ source: 'local', id: 'original' }, 'closed', new Date().toISOString())
  if (!h.get(id).ended) h.engine.report(id, { state: 'ready', summary: 'done' })
  await command(h, '/tell ' + id + ' another')
  const t = h.get(id)
  expect(h.inputs(t, t.undelivered).map((i) => i.kind)).toEqual(['resumed', 'trigger'])
  db.db.close()
})
test('Codex hands an independent follow-up back once and the original evaluator takes it', async () => {
  const { h, db, server, id } = accepted()
  await command(h, '/tell ' + id + ' independent')
  const input = h.get(id).inputs[0]
  if (input.kind !== 'trigger') throw Error()
  const triggerId = input.triggerId
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  vi.spyOn(h, 'drain').mockResolvedValue()
  server.open = vi.fn(async () => 'worker')
  server.run = async (thread, prompt, start) => {
    start!('t1')
    const handle = server.handlers.get(thread)!
    expect(prompt).toContain(triggerId)
    const send = (key: string, turn = 't1') =>
      handle('orchestrator_handback', { triggerId: key, reason: 'outside' }, turn)
    await expect(send(triggerId, 'old')).rejects.toThrow()
    await expect(send('original')).rejects.toThrow()
    await expect(send(triggerId)).resolves.toContain('研判')
    await expect(send(triggerId)).rejects.toThrow()
    await handle('orchestrator_report', { state: 'waiting', summary: 'pending' }, 't1')
    return 'completed'
  }
  try {
    const [delivery] = db.list<Job>('queue')
    db.remove('queue', delivery.key)
    await h.execute(delivery)
    h.engine.evaluateDue()
    expect(h.engine.candidate(triggerId)?.triggers.map((t) => t.text)).toEqual(['independent'])
    expect(() => h.engine.attach(id, triggerId)).toThrow()
    h.engine.decide(triggerId, { kind: 'accept', title: 'other', scope: 'other', reason: 'ok' })
    expect(db.tickets.list()).toHaveLength(2)
    expect(await command(h, '/status ' + id)).toContain('已请求')
    expect(await command(h, '/status ' + id)).toContain('待处理')
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('input arriving after ready stays queued for a fresh turn instead of being lost at completion', async () => {
  const { h, db, server, id, job } = accepted()
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  vi.spyOn(h, 'drain').mockResolvedValue()
  server.open = async () => 'worker'
  server.run = async (thread, prompt, start) => {
    start!('turn')
    await server.handlers.get(thread)!(
      'orchestrator_report',
      { state: 'ready', summary: 'done' },
      'turn',
    )
    await command(h, '/tell ' + id + ' late')
    return 'completed'
  }
  try {
    await h.execute(job)
    expect(h.get(id).ended).toBeUndefined()
    expect(h.get(id).undelivered).toHaveLength(1)
    expect(db.list<Job>('queue').map((j) => j.kind)).toEqual(['delivery'])
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('failed delivery remains retryable with its original input', async () => {
  const { h, db, id } = accepted()
  await command(h, '/tell ' + id + ' check')
  const ids = h.get(id).undelivered
  vi.spyOn(h, 'execute').mockRejectedValueOnce(Error('offline'))
  h.tick()
  await vi.waitFor(() => expect(h.busy.size).toBe(0))
  expect(h.get(id).delivery?.error).toContain('offline')
  await command(h, '/retry ' + id)
  expect(h.get(id).undelivered).toEqual(ids)
  expect(h.get(id).assignments).toHaveLength(2)
  db.db.close()
})
test('expired assessor frees its slot without a completion notification and rejects stale decisions', async () => {
  const { h, server, db } = fixture()
  server.open = async () => 'router'
  server.run = Server.prototype.run
  server.input = Server.prototype.input
  server.call = vi.fn(async (method: string) => {
    if (method === 'turn/start')
      server.emit('event', 'turn/started', { threadId: 'router', turn: { id: 'turn' } })
    return { turn: { id: 'turn' } }
  })
  h.submit('task', 'a')
  await vi.waitFor(() => expect(h.assessing).toBeTruthy())
  const handle = server.handlers.get('router')!
  const [thread] = db.threads.active()
  thread.evaluating!.deadline = '2000-01-01T00:00:00.000Z'
  db.threads.save(thread)
  h.tick()
  await vi.waitFor(() => expect(h.busy.size).toBe(0))
  expect(server.call).toHaveBeenCalledWith('turn/interrupt', { threadId: 'router', turnId: 'turn' })
  await expect(
    handle('orchestrator_route', { kind: 'ignore', reason: 'late' }, 'turn'),
  ).rejects.toThrow()
  expect(h.engine.candidate('a')?.evalId).not.toBe(thread.evaluating!.id)
  expect(db.list('queue')).toHaveLength(1)
  db.db.close()
})
test('unavailable assessment can be replayed once as a batch or dismissed', async () => {
  const { h, db } = fixture()
  for (const id of ['a', 'b']) h.engine.receive(local(id, id, 'batch'))
  h.engine.evaluateDue()
  const d = h.engine.decide('a', { kind: 'unavailable', reason: 'offline' })
  expect(await command(h, '/problems')).toContain('offline')
  await command(h, '/reassess ' + d.id)
  await expect(command(h, '/reassess ' + d.id)).rejects.toThrow()
  h.engine.evaluateDue()
  expect(h.engine.candidate('b')?.triggers.map((t) => t.id)).toEqual(['a', 'b'])
  const next = h.engine.decide('b', { kind: 'unavailable', reason: 'offline' })
  await command(h, '/dismiss ' + next.id)
  expect(await command(h, '/problems')).not.toContain('offline')
  expect(db.list('queue')).toEqual([])
  db.db.close()
})
test('batch routing attaches the uniquely named message and reassesses the rest', async () => {
  const { h, db, server, id } = accepted()
  h.engine.followForContext(id, { source: 'local', id: 'shared' })
  h.engine.receive(local('different task', 'first', 'shared'))
  h.engine.receive(local('supplement ' + id, 'second', 'shared'))
  h.engine.evaluateDue()
  const job = db.list<Job>('queue').find((j) => j.kind === 'assessment')!
  server.open = async () => 'router'
  server.run = async (thread, prompt, start) => {
    start!('turn')
    const handle = server.handlers.get(thread)!
    await expect(
      handle('orchestrator_route', { kind: 'stop', target: id, reason: 'test' }, 'turn'),
    ).rejects.toThrow()
    await handle('orchestrator_route', { kind: 'attach', target: id, reason: 'specific' }, 'turn')
    return 'completed'
  }
  await h.assess(job)
  h.engine.evaluateDue()
  expect(h.engine.candidate('first')?.triggers.map((t) => t.id)).toEqual(['first'])
  expect(h.engine.candidate('second')).toBeUndefined()
  const ticket = h.get(id)
  expect(h.inputs(ticket, ticket.undelivered)).toContainEqual(
    expect.objectContaining({ triggerId: 'second', note: 'specific' }),
  )
  expect(await command(h, '/problems')).toContain('没有')
  db.db.close()
})
test('status-only dispatch uses a read-only turn, cannot publish, then restores normal resume', async () => {
  const { h, db, server, id } = accepted()
  h.engine.report(id, { state: 'waiting', summary: 'pending' })
  await command(h, '/status ' + id)
  const [delivery] = db.list<Job>('queue')
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  vi.spyOn(h, 'drain').mockResolvedValue()
  server.open = vi.fn(async () => 'worker')
  server.input = Server.prototype.input
  server.run = Server.prototype.run
  server.call = vi.fn(async (method, p) => {
    expect(method).toBe('turn/start')
    expect(p).toMatchObject({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    })
    server.emit('event', 'turn/started', { threadId: 'worker', turn: { id: 't' } })
    const handle = server.handlers.get('worker')!
    await expect(
      handle('orchestrator_report', { state: 'ready', summary: 'publish' }, 't'),
    ).rejects.toThrow()
    await handle('orchestrator_report', { state: 'waiting', summary: 'pending' }, 't')
    server.emit('event', 'turn/completed', {
      threadId: 'worker',
      turn: { id: 't', status: 'completed' },
    })
    return { turn: { id: 't' } }
  })
  try {
    await h.execute(delivery)
    expect(h.get(id).ended).toBeUndefined()
    expect(h.get(id).undelivered).toEqual([])
    await h.session(id, 'demo', true)
    expect(server.open).toHaveBeenLastCalledWith('demo', expect.any(Array), true, 'worker')
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('router quotes a worker result, and context subscriptions do not acquire the source request', async () => {
  const { h, db, server, id } = accepted()
  h.engine.report(id, { state: 'ready', summary: 'existing evidence' })
  h.engine.receive(local('follow-on change', 'next'))
  h.engine.evaluateDue()
  const j = db.list<Job>('queue').find((j) => j.kind === 'assessment')!
  server.open = async (_cwd, _tools, write) => (write ? 'worker' : 'router')
  server.run = async (thread, prompt, start) => {
    start!('t')
    const call = server.handlers.get(thread)!
    expect(prompt).toContain('existing evidence')
    if (thread === 'router') {
      await expect(
        call('orchestrator_note', { source: id, fact: 'invented' }, 't'),
      ).rejects.toThrow()
      await call('orchestrator_note', { source: id, fact: 'existing evidence' }, 't')
      await call(
        'orchestrator_route',
        { kind: 'accept', scope: 'new scope', title: 'second', reason: 'ok' },
        't',
      )
    } else {
      expect(prompt).toContain('local:original')
      await expect(call('orchestrator_follow', { thread: 'local:other' }, 't')).rejects.toThrow()
      await call('orchestrator_follow', { thread: 'local:original' }, 't')
      await call('orchestrator_report', { state: 'waiting', summary: 'awaiting review' }, 't')
    }
    return 'completed'
  }
  await h.assess(j)
  const target = db.tickets.list().find((t) => t.id !== id)!
  expect(target.inputs.map((i) => i.kind)).toEqual(['note'])
  const prepare = vi.spyOn(ws, 'prepare').mockResolvedValue({
    path: 'demo',
    branch: 'test',
    base: 'base',
    target: 'main',
    id: target.id,
  })
  vi.spyOn(h, 'drain').mockResolvedValue()
  try {
    await h.execute(db.list<Job>('queue').find((j) => j.kind === 'launch')!)
    h.engine.receive(local('discussion', 'more', 'original'))
    const t = h.get(target.id)
    expect(h.inputs(t, t.undelivered)).toContainEqual(
      expect.objectContaining({ text: 'discussion', context: true, canHandback: false }),
    )
    expect(t.mandate.scope).toBe('new scope')
    h.engine.report(t.id, { state: 'ready', summary: 'closed' })
    h.engine.receive(local('another', 'later', 'original'))
    expect(h.get(t.id).ended).toBeTruthy()
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('the upstream relay skips progress, caps results and rejects obsolete evidence', () => {
  const { h, db, id } = accepted()
  h.engine.report(id, { state: 'progress', summary: 'progress' })
  expect(reports(db)).toEqual([])
  h.engine.report(id, { state: 'waiting', summary: 'a'.repeat(650) + 'full result' })
  const ctx = new RoutingContext(db)
  expect(ctx.available[0].body.summary).toHaveLength(600)
  expect(() => ctx.stage(id, 'full result')).toThrow()
  expect(() => ctx.read('ticket/not-offered/result')).toThrow()
  expect(ctx.read('ticket/' + id + '/result')).toContain('full result')
  ctx.stage(id, 'full result')
  h.engine.report(id, { state: 'blocked', summary: 'changed', question: 'need help' })
  expect(reports(db)[0].body.kind).toEqual('worker_attention')
  expect(() => ctx.deliver(h.engine, 'missing')).not.toThrow()
  expect(db.list('shared')).toEqual([])
  db.db.close()
})
test('parallel delegation binds each read-only result to its own task, including partial failures', async () => {
  const { h, db, id, server } = accepted()
  let serial = 0
  server.open = vi.fn(async () => 'child' + ++serial)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  server.run = async (thread, _, start) => {
    start!('turn')
    if (thread === 'child1') await gate
    if (thread === 'child2') throw Error('offline')
    if (thread === 'child3') release()
    server.emit('event', 'item/completed', {
      threadId: thread,
      turnId: 'turn',
      item: { type: 'agentMessage', text: 'answer ' + thread },
    })
    return 'completed'
  }
  const run = { thread: 'worker', ref: 'ref', children: new Set<string>() }
  const d = new Delegation(server, db, id, run, 'worktree', 'scope')
  await expect(d.launch(['one', 'one'])).rejects.toThrow()
  const batch = d.launch(['a', 'b', 'c'])
  await expect(d.launch(['d'])).rejects.toThrow()
  const result = JSON.parse(await batch)
  expect(result.map((i: any) => i.result)).toEqual([
    'answer child1',
    'Error: offline',
    'answer child3',
  ])
  expect(server.open).toHaveBeenCalledWith('worktree', [], false)
  expect(run.children.size).toBe(3)
  expect(await command(h, '/tasks ' + id)).toContain('answer child3')
  expect(server.listenerCount('event')).toBe(1)
  await expect(d.launch(['d'])).rejects.toThrow()
  db.db.close()
})
test('stopping the worker interrupts delegated turns and detaches their listeners', async () => {
  const { h, db, id, server } = accepted()
  server.open = async () => 'child'
  server.input = Server.prototype.input
  server.run = Server.prototype.run
  server.cancelApprovals = vi.fn()
  server.call = vi.fn(async (method) => {
    if (method === 'turn/start')
      server.emit('event', 'turn/started', { threadId: 'child', turn: { id: 't' } })
    return { turn: { id: 't' } }
  })
  const run = { thread: 'worker', ref: 'ref', children: new Set<string>() }
  const d = new Delegation(server, db, id, run, 'worktree', 'scope')
  const batch = d.launch(['check'])
  await vi.waitFor(() => expect(server.call).toHaveBeenCalled())
  await h.interrupt({ ...run, delegation: d })
  expect(JSON.parse(await batch)[0].state).toEqual('interrupted')
  expect(server.call).toHaveBeenCalledWith('turn/interrupt', { threadId: 'child', turnId: 't' })
  expect(server.listenerCount('event')).toBe(1)
  db.db.close()
})
test('inbox atomically records followups and reports, acks only the sent snapshot and survives a failed send', async () => {
  const { db, h, server, id } = accepted()
  expect(() =>
    db.atomic(() => {
      h.engine.report(id, { state: 'waiting', summary: 'rollback' })
      throw Error('rollback')
    }),
  ).toThrow()
  h.engine.report(id, { state: 'progress', summary: 'quiet' })
  expect(mail(db)).toEqual([])
  await command(h, '/tell ' + id + ' followup')
  expect(mail(db)[0].text).toContain('follow_up')
  const sent = mail(db)
  h.engine.report(id, { state: 'waiting', summary: 'first' })
  acknowledge(db, sent)
  expect(mail(db)).toHaveLength(1)
  db.set('session', 'main', 'router')
  h.threads.set('main', 'router')
  h.busy.add(id)
  server.call = vi.fn().mockRejectedValueOnce(Error('offline'))
  h.tick()
  await vi.waitFor(() => expect(h.busy.has('main')).toBe(false))
  expect(mail(db)).toHaveLength(1)
  const next = new Host(db, 'demo', 'demo', [], server)
  next.threads.set('main', 'router')
  next.busy.add(id)
  server.call = vi.fn().mockResolvedValue({})
  next.tick()
  await vi.waitFor(() => expect(mail(db)).toEqual([]))
  expect(server.call).toHaveBeenCalledWith(
    'thread/inject_items',
    expect.objectContaining({ threadId: 'router' }),
  )
  db.db.close()
})
test('continuous collaboration rejects cycles and same reports and never reopens a finished receiver', async () => {
  const { db, h, id } = accepted()
  h.engine.receive(local('second', 'b'))
  const other = h.engine.decide('b', {
    kind: 'accept',
    title: 'other',
    scope: 'other',
    reason: 'ok',
  }).ticketId!
  await command(h, '/follow ' + other + ' ' + id)
  await expect(command(h, '/follow ' + id + ' ' + other)).rejects.toThrow()
  h.engine.report(id, { state: 'waiting', summary: 'one' })
  h.engine.report(id, { state: 'waiting', summary: 'one' })
  expect(h.get(other).inputs).toHaveLength(1)
  expect(h.get(other).inputs[0].kind).toBe('note')
  await command(h, '/unfollow ' + other + ' ' + id)
  h.engine.report(id, { state: 'waiting', summary: 'two' })
  expect(h.get(other).inputs).toHaveLength(1)
  await command(h, '/follow ' + other + ' ' + id)
  const a = h.get(other).assignments[0]
  h.engine.assignmentStarted(other, a.id)
  h.engine.inputsDelivered(other, a.id, h.get(other).undelivered)
  h.engine.report(other, { state: 'ready', summary: 'done' })
  h.engine.report(id, { state: 'ready', summary: 'done as well' })
  expect(h.get(other).ended?.outcome).toBe('completed')
  expect(h.get(other).inputs).toHaveLength(1)
  db.db.close()
})
test('a person can wake a fourth worker while other work stays queued', async () => {
  const { db, h, id } = accepted()
  h.busy = new Set(['a', 'b', 'c'])
  h.engine.note(id, 'context')
  const execute = vi.spyOn(h, 'execute').mockResolvedValue()
  h.tick()
  expect(execute).not.toHaveBeenCalled()
  await command(h, '/tell ' + id + ' urgent')
  h.tick()
  expect(execute).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(h.busy.has(id)).toBe(false))
  db.db.close()
})
test('worker background completion and concurrent human input resume one assignment once', async () => {
  const { db, h, id, job, server } = accepted()
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  vi.spyOn(h, 'drain').mockResolvedValue()
  let complete!: () => void
  const gate = new Promise<void>((r) => {
    complete = r
  })
  let turns = 0
  server.open = async (_cwd, _tools, write) => (write ? 'worker' : 'child')
  server.run = async (thread, prompt, start) => {
    start!('turn')
    if (thread === 'child') {
      await gate
      server.emit('event', 'item/completed', {
        threadId: 'child',
        turnId: 'turn',
        item: { type: 'agentMessage', text: 'verified fact' },
      })
    } else {
      const call = server.handlers.get(thread)!
      if (++turns === 1) {
        await call('orchestrator_background', { tasks: ['investigate'] }, 'turn')
        await expect(
          call('orchestrator_report', { state: 'ready', summary: 'early' }, 'turn'),
        ).rejects.toThrow()
      } else {
        expect(prompt).toContain('verified fact')
        expect(prompt).toContain('human text')
      }
      await call('orchestrator_report', { state: 'waiting', summary: 'waiting' }, 'turn')
    }
    return 'completed'
  }
  try {
    const execution = h.execute(job)
    await vi.waitFor(() => expect(h.active.get(id)?.background).toBe(true))
    await command(h, '/tell ' + id + ' human text')
    complete()
    await execution
    const queue = db.list<Job>('queue')
    expect(queue).toHaveLength(1)
    db.remove('queue', queue[0].key)
    await h.execute(queue[0])
    expect(h.get(id).assignments).toHaveLength(1)
    expect(h.get(id).undelivered).toEqual([])
    expect(db.list('queue')).toEqual([])
    expect(turns).toBe(2)
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('quiet detection waits for a terminal, returns child output and times out without a false success', async () => {
  const { db, server } = fixture()
  const run: Execution = { thread: 'parent', ref: 'ref', children: new Set(['child']) }
  let busy = true
  server.call = vi.fn(async (method) => {
    if (method === 'thread/read')
      return {
        thread: {
          status: { type: busy ? 'active' : 'idle' },
          turns: [{ status: 'completed', items: [{ type: 'agentMessage', text: 'result' }] }],
        },
      }
    return { data: busy ? [{ itemId: 'task' }] : [] }
  })
  vi.useFakeTimers()
  try {
    const wait = untilQuiet(server, run)
    await vi.advanceTimersByTimeAsync(10)
    expect(run.background).toBe(true)
    busy = false
    await vi.advanceTimersByTimeAsync(1000)
    await wait
    expect(run.wake).toContain('result')
    expect(run.wake).toContain('task')
    busy = true
    const timeout: Execution = { thread: 'parent', ref: 'ref', children: new Set() }
    await untilQuiet(server, timeout, 0)
    expect(timeout.timedOut).toBe(true)
    expect(timeout.wake).toBeUndefined()
  } finally {
    vi.useRealTimers()
    db.db.close()
  }
})
test('a stopped worker cannot requeue a background finding that arrives after cancellation', async () => {
  const { db, h, id, job, server } = accepted()
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  vi.spyOn(h, 'drain').mockResolvedValue()
  server.open = async (_cwd, _tools, write) => (write ? 'worker' : 'child')
  server.cancelApprovals = vi.fn()
  server.call = vi.fn(async () => ({}))
  server.run = async (thread, _prompt, start, opts) => {
    start!('turn')
    if (thread === 'worker') {
      const call = server.handlers.get(thread)!
      await expect(call('orchestrator_background', { tasks: [] }, 'turn')).rejects.toThrow()
      await call('orchestrator_background', { tasks: ['review'] }, 'turn')
      await call('orchestrator_report', { state: 'waiting', summary: 'waiting' }, 'turn')
    } else {
      await new Promise<void>((resolve) =>
        opts?.signal?.addEventListener('abort', () => resolve(), { once: true }),
      )
      server.emit('event', 'item/completed', {
        threadId: 'child',
        turnId: 'turn',
        item: { type: 'agentMessage', text: 'late' },
      })
    }
    return 'completed'
  }
  try {
    h.busy.add(id)
    const current = h.execute(job)
    await vi.waitFor(() => expect(h.active.get(id)?.background).toBe(true))
    await command(h, '/stop ' + id)
    h.tick()
    await current
    expect(h.get(id).ended?.outcome).toBe('stopped')
    expect(await command(h, '/tasks ' + id)).toContain('中断')
    expect(h.get(id).inputs).toEqual([])
    expect(db.list('queue')).toEqual([])
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('all active-worker sources steer once and a late receipt preserves the inputs', async () => {
  const { db, h, id, job, server } = accepted()
  h.busy.add(id)
  const active: Execution = { ref: job.ref, thread: 'worker', turn: 'old', children: new Set() }
  h.active.set(id, active)
  server.input = Server.prototype.input
  let resolve!: () => void
  server.call = vi.fn(
    () =>
      new Promise<void>((done) => {
        resolve = done
      }),
  )
  h.engine.note(id, 'associated report')
  h.tick()
  h.tick()
  expect(server.call).toHaveBeenCalledTimes(1)
  active.turn = undefined
  resolve()
  await h.steering.get(id)
  expect(h.get(id).undelivered).toHaveLength(1)
  db.db.close()
})
