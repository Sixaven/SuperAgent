import { ModelFailure, type Retry } from '../src/recovery.ts'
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
  const h = new Host(db, 'demo', 'demo', undefined, server)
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
  const { h, db, id } = accepted(true)
  const cfg = config.parse({ github: { repository: 'sample/demo', account: 'dev' } }).github!
  const hub = new Github(h, cfg, 'test')
  const git = vi
    .spyOn(ws, 'git')
    .mockImplementation(async (_, op) =>
      op === 'rev-parse' ? 'a'.repeat(40) : 'https://github.com/sample/demo.git',
    )
  try {
    const api = vi.spyOn(hub, 'api').mockResolvedValue([
      {
        state: 'open',
        base: { ref: 'main' },
        number: 11,
        user: { login: 'dev' },
        head: { ref: 'superagent/test', sha: 'a'.repeat(40), repo: { full_name: 'sample/demo' } },
        html_url: 'mock',
      },
    ])
    const w = { path: 'dir', id, branch: 'superagent/test', base: 'base', target: 'main' }
    expect(await hub.publish(w, 'ok')).toBe('11')
    expect(api).toHaveBeenCalledTimes(1)
    expect(git.mock.calls.filter(([, action]) => action === 'push')).toHaveLength(0)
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
  const { h, db, id } = accepted(true)
  const hub = new Github(
    h,
    config.parse({ github: { repository: 'sample/demo', account: 'dev' } }).github!,
    'fixture',
  )
  const git = vi
    .spyOn(ws, 'git')
    .mockImplementation(async (_, op) =>
      op === 'rev-parse' ? 'a'.repeat(40) : 'https://github.com/sample/demo.git',
    )
  const w = { path: 'dir', id, branch: 'superagent/job', base: 'base', target: 'main' }
  const api = vi.spyOn(hub, 'api')
  let created = false
  api.mockImplementation(async (path, body) => {
    if (path === '/pulls' && body) {
      created = true
      throw Error('lost response')
    }
    return created
      ? [
          {
            number: 13,
            user: { login: 'dev' },
            head: {
              ref: 'superagent/job',
              sha: 'a'.repeat(40),
              repo: { full_name: 'sample/demo' },
            },
            state: 'open',
            base: { ref: 'main' },
            html_url: 'pr',
          },
        ]
      : []
  })
  try {
    vi.spyOn(h, 'get').mockReturnValue({ title: 'example' } as ReturnType<Host['get']>)
    await expect(hub.publish(w, 'summary')).rejects.toThrow('lost response')
    expect(await hub.publish(w, 'summary')).toBe('13')
    expect(api.mock.calls.filter(([path]) => path === '/pulls')).toHaveLength(1)
    git.mockResolvedValue('https://github.com/sample/demo.git\nhttps://github.com/extra/demo.git')
    await expect(hub.publish(w, 'summary')).rejects.toThrow('origin')
    expect(git.mock.calls.filter(([, action]) => action === 'push')).toHaveLength(1)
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

function accepted(publish = false) {
  const f = fixture()
  if (publish)
    f.h.engine.authorization.update(
      config.parse({ delivery: 'github', github: { repository: 'sample/demo', account: 'dev' } }),
    )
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
    return { turn: { id: 't' } }
  })
  try {
    const running = h.execute(delivery)
    await vi.waitFor(() => expect(h.active.get(id)?.turn).toBe('t'))
    const handle = server.handlers.get('worker')!
    await expect(
      handle('orchestrator_report', { state: 'ready', summary: 'publish' }, 't'),
    ).rejects.toThrow()
    await handle('orchestrator_report', { state: 'waiting', summary: 'pending' }, 't')
    server.emit('event', 'turn/completed', {
      threadId: 'worker',
      turn: { id: 't', status: 'completed' },
    })
    await running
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
    expect(t.mandate.scope).toBe('follow-on change')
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
  await db.effects.idle()
  expect(server.call).toHaveBeenCalledWith('thread/inject_items', expect.anything())
  expect(mail(db)).toHaveLength(1)
  const next = new Host(db, 'demo', 'demo', undefined, server)
  next.threads.set('main', 'router')
  next.busy.add(id)
  server.call = vi.fn(async (method) =>
    method === 'thread/read' ? { thread: { id: 'router', turns: [] } } : {},
  )
  db.db.exec('UPDATE effect SET due=0')
  next.tick()
  await db.effects.idle()
  expect(mail(db)).toHaveLength(1)
  expect(server.call).toHaveBeenCalledWith(
    'thread/read',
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
test('a transient failure resumes the same assignment after persisted 15/30/60s waits, then stops', async () => {
  const { db, h, id, job, server } = accepted()
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000)
  let now = Date.now()
  server.open = vi.fn(async () => 'worker')
  server.run = vi.fn(async (_thread: string, _text: string, start?: (id: string) => void) => {
    start?.('turn')
    throw new ModelFailure({
      message: 'outage',
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } },
    })
  })
  vi.spyOn(h, 'drain').mockResolvedValue()
  try {
    db.queue('launch', id, job.ref)
    for (const delay of [15000, 30000, 60000]) {
      h.tick()
      await vi.waitFor(() => expect(h.busy.size).toBe(0))
      const retry = db.get<Retry>('retry', job.ref)!
      expect(retry.due).toBe(now + delay)
      expect(db.list('inflight')).toEqual([])
      h.tick()
      expect(h.busy.size).toBe(0)
      now += delay
      clock.mockReturnValue(now)
    }
    h.tick()
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    expect(server.run).toHaveBeenCalledTimes(4)
    expect(server.open).toHaveBeenCalledTimes(1)
    expect(h.get(id).assignments).toHaveLength(1)
    expect(h.get(id).assignments[0].report?.state).toBe('failed')
    expect(db.list('retry')).toEqual([])
    expect(db.list('queue')).toEqual([])
  } finally {
    prepare.mockRestore()
    clock.mockRestore()
    db.db.close()
  }
})
test('budget signal uses the exhausted window, survives restart and never duplicates native retries', async () => {
  const { db, h, id, job, server } = accepted()
  const reset = Math.ceil(Date.now() / 1000) + 300
  server.emit('event', 'account/rateLimits/updated', {
    rateLimits: {
      primary: { usedPercent: 100, resetsAt: reset },
      secondary: { usedPercent: 90, resetsAt: reset + 90 },
    },
  })
  const info = { message: 'quota', codexErrorInfo: 'usageLimitExceeded' }
  server.emit('event', 'turn/started', { threadId: 'worker', turn: { id: 't' } })
  server.emit('event', 'error', { threadId: 'worker', turnId: 't', willRetry: true, error: info })
  expect(await command(h, '/health')).toContain('内部额度退避')
  expect(db.list('queue')).toEqual([])
  server.emit('event', 'turn/completed', { threadId: 'worker', turn: { id: 't' } })
  expect(h.recovery.native.list()).toEqual([])
  const retry = h.recovery.schedule(job, new ModelFailure(info))
  expect(retry?.due).toBe(reset * 1000 + 1000)
  const next = fixture()
  const restored = new Host(db, 'repo', 'home', undefined, next.server)
  await restored.init()
  const work = vi.spyOn(restored, 'execute').mockResolvedValue()
  restored.tick()
  expect(work).not.toHaveBeenCalled()
  expect(await command(restored, '/watch ' + id)).toContain('额度等待')
  await command(restored, '/stop ' + id)
  restored.tick()
  expect(db.list('retry')).toEqual([])
  next.db.db.close()
  db.db.close()
})
test('hard limits, auth and workspace errors do not schedule automatic replay', () => {
  const { h, db, job } = accepted()
  for (const kind of [
    'unauthorized',
    'sessionBudgetExceeded',
    'apiKeySpendLimitExceeded',
    'projectSpendLimitExceeded',
    'sandboxError',
    'contextWindowExceeded',
  ]) {
    expect(
      h.recovery.schedule(
        job,
        new ModelFailure({ message: '503 rate limit', codexErrorInfo: kind }),
      ),
    ).toBeUndefined()
  }
  expect(h.recovery.schedule(job, new Error('git push ECONNRESET'))).toBeUndefined()
  expect(db.list('retry')).toEqual([])
  db.db.close()
})
test('restart at a checkpoint uses upstream interruption and prepends its recovery instruction', async () => {
  const { db, h, id, job } = accepted()
  h.engine.report(id, { state: 'progress', summary: 'inspected' })
  db.set('inflight', job.key, { ...job, phase: 'handoff' })
  await h.init()
  const t = h.get(id)
  expect(t.assignments[0].endedReason).toBe('hostRestarted')
  expect(t.assignments).toHaveLength(2)
  expect(h.inputs(t, t.undelivered)[0]).toMatchObject({
    kind: 'text',
    text: expect.stringContaining('Do not repeat'),
  })
  expect(db.list<Job>('queue').filter((j) => j.kind === 'launch')).toHaveLength(1)
  db.db.close()
})
test('a saved checkpoint and human decision survive context rotation without losing the mandate', async () => {
  const { h, db, server, id, job } = accepted()
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  vi.spyOn(h, 'drain').mockResolvedValue()
  let opened = 0
  server.open = async () => 'session' + ++opened
  server.run = async (thread, prompt, start) => {
    start!('turn')
    const call = server.handlers.get(thread)!
    if (thread === 'session1') {
      const data = {
        completed: 'changed parser',
        evidence: 'unit tests',
        next: 'run integration',
        human_action: 'Which target?',
        question_for_trigger_id: '',
      }
      await call('orchestrator_handoff', data, 'turn')
      await call('orchestrator_report', { state: 'progress', summary: 'other progress' }, 'turn')
      expect(h.get(id).attention?.question).toBe('Which target?')
      throw new ModelFailure({ message: 'context', codexErrorInfo: 'contextWindowExceeded' })
    }
    expect(prompt).toContain('run integration')
    expect(prompt).toContain('Which target?')
    expect(prompt).toContain('original')
    await call('orchestrator_report', { state: 'waiting', summary: 'paused' }, 'turn')
    return 'completed'
  }
  try {
    db.queue('launch', id, job.ref)
    h.tick()
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    expect(await command(h, '/handoff ' + id)).toContain('unit tests')
    expect(db.get('retired', 'session1')).toBeTruthy()
    h.tick()
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    expect(db.get('session', id)).toBe('session2')
    expect(h.get(id).assignments[0].report?.summary).toBe('paused')
    expect(db.list('retry')).toEqual([])
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('elapsed quota windows still require affirmative ordinary usage permission', async () => {
  const { h, db, job, server } = accepted()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000)
  try {
    const retry = h.recovery.schedule(
      job,
      new ModelFailure({ codexErrorInfo: 'usageLimitExceeded' }),
    )!
    expect(retry.due).toBe(1060000)
    const execute = vi.spyOn(h, 'execute').mockResolvedValue()
    server.call = vi
      .fn()
      .mockResolvedValueOnce({ ordinaryUsageAllowed: null })
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce({ ordinaryUsageAllowed: false })
      .mockResolvedValueOnce({ ordinaryUsageAllowed: true })
    for (const time of [1060000, 1360000, 1660000, 1960000]) {
      clock.mockReturnValue(time)
      h.tick()
      h.tick()
      await vi.waitFor(() => expect(h.recovery.checking).toBe(false))
      expect(execute).not.toHaveBeenCalled()
    }
    expect(server.call).toHaveBeenCalledTimes(4)
    expect(server.call).toHaveBeenCalledWith(
      'account/rateLimits/read',
      expect.objectContaining({ supportsLunaReserve: false }),
    )
    h.tick()
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    expect(execute).toHaveBeenCalledTimes(1)
  } finally {
    clock.mockRestore()
    db.db.close()
  }
})
test('App Server terminal errors preserve structured status and ignore intermediate retries', async () => {
  const { db, server } = fixture()
  server.input = Server.prototype.input
  server.call = vi.fn(async () => {
    server.emit('event', 'turn/started', { threadId: 'thread', turn: { id: 't' } })
    server.emit('event', 'error', {
      threadId: 'thread',
      turnId: 't',
      willRetry: true,
      error: { message: 'try again' },
    })
    server.emit('event', 'turn/completed', {
      threadId: 'thread',
      turn: {
        id: 't',
        status: 'failed',
        error: {
          message: 'provider',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
        },
      },
    })
    return { turn: { id: 't' } }
  })
  await expect(Server.prototype.run.call(server, 'thread', 'input')).rejects.toMatchObject({
    kind: 'responseStreamDisconnected',
    status: 502,
  })
  db.db.close()
})
test('assessor retries a rejected provider turn in the original eval and accepts exactly once', async () => {
  const { h, db, server } = fixture()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  server.open = async () => 'router'
  let attempts = 0
  server.run = async (thread, prompt, start) => {
    start!('r')
    if (++attempts === 1) throw new ModelFailure({ message: 'rate limit', status: 429 })
    await server.handlers.get(thread)!(
      'orchestrator_route',
      { kind: 'accept', title: 'one', scope: 'scope', reason: 'ok' },
      'r',
    )
    return 'completed'
  }
  try {
    h.submit('task', 'task')
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    const evalId = h.engine.candidate('task')!.evalId
    expect(db.get<Retry>('retry', evalId)?.due).toEqual(16000)
    h.tick()
    expect(attempts).toBe(1)
    clock.mockReturnValue(16000)
    h.tick()
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    expect(db.tickets.list()).toHaveLength(1)
    expect(db.list<Job>('queue').map((i) => i.kind)).toEqual(['launch'])
    expect(db.list('retry')).toHaveLength(0)
  } finally {
    clock.mockRestore()
    db.db.close()
  }
})
test('a publishing interruption stays blocked and cannot replay an external action', async () => {
  const { db, h, id, job } = accepted()
  h.publish = vi.fn()
  db.set('inflight', job.key, { ...job, phase: 'publishing' })
  await h.init()
  h.tick()
  expect(h.publish).not.toHaveBeenCalled()
  expect(h.get(id).assignments[0].report?.state).toBe('blocked')
  expect(db.list('queue')).toEqual([])
  expect(db.list('retry')).toEqual([])
  await vi.waitFor(() => expect(h.busy.size).toBe(0))
  await db.effects.drain()
  db.db.close()
})
test('even a 503 during publication cannot schedule a second publication', async () => {
  const { db, h, server, id, job } = accepted(true)
  db.queue('launch', id, job.ref)
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
  const git = vi
    .spyOn(ws, 'git')
    .mockImplementation(async (_dir, op) => (op === 'rev-parse' ? 'new-head' : ''))
  vi.spyOn(h, 'drain').mockResolvedValue()
  h.publish = vi.fn().mockRejectedValue(new ModelFailure({ message: '503', status: 503 }))
  server.open = async () => 'worker'
  server.run = async (thread, prompt, start) => {
    start!('t')
    await server.handlers.get(thread)!(
      'orchestrator_report',
      { state: 'ready', summary: 'done' },
      't',
    )
    return 'completed'
  }
  try {
    h.tick()
    await vi.waitFor(() => expect(h.busy.size).toBe(0))
    expect(h.publish).toHaveBeenCalledTimes(1)
    expect(h.get(id).assignments[0].report?.state).toBe('failed')
    expect(db.list('retry')).toEqual([])
    expect(db.list('queue')).toEqual([])
  } finally {
    prepare.mockRestore()
    git.mockRestore()
    db.db.close()
  }
})

// Adapted from DSH 8c32a9d tests/runtime-concurrency.spec.ts.
test('a delivery stopped while its session opens never sends inputs or adopts a stale thread', async () => {
  const { h, db, id, job, server } = accepted()
  const tree = { id, target: 'main', path: 'demo', base: 'base', branch: 'work' }
  const prepare = vi.spyOn(ws, 'prepare').mockResolvedValue(tree)
  try {
    await command(h, '/tell ' + id + ' extra')
    server.open = vi.fn(async () => {
      h.engine.stopTicket(id, 'stop')
      return 'stale'
    })
    server.run = vi.fn()
    await h.execute({ ...job, kind: 'delivery', key: 'delivery:' + job.ref })
    expect(server.run).not.toHaveBeenCalled()
    expect(db.get('session', id)).toBeUndefined()
    expect(h.get(id).ended).toBeTruthy()
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})
test('a late quota response cannot release a newer wait', async () => {
  const { h, db, job, server } = accepted()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000)
  try {
    const failure = new ModelFailure({ codexErrorInfo: 'usageLimitExceeded' })
    const until = h.recovery.schedule(job, failure)!.due
    clock.mockReturnValue(until)
    let release!: (x: unknown) => void
    server.call = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const read = h.recovery.recheck(server)
    h.recovery.schedule(job, failure)
    release({ ordinaryUsageAllowed: true })
    await read
    expect(db.get('limits', 'until')).toBe(until + 60000)
    clock.mockReturnValue(until + 60000)
    server.call = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ordinaryUsageAllowed: true })
    await h.recovery.recheck(server)
    expect(db.get('limits', 'until')).toBe(until + 360000)
    clock.mockReturnValue(until + 360000)
    await h.recovery.recheck(server)
    expect(db.get('limits', 'until')).toBeUndefined()
  } finally {
    clock.mockRestore()
    db.db.close()
  }
})
test('a partial window update retains the known reset until positive evidence', () => {
  const { db, h } = accepted()
  const update = (primary: object) =>
    h.recovery.observe('account/rateLimits/updated', { rateLimits: { primary } })
  update({ usedPercent: 100, resetsAt: 1234 })
  update({ usedPercent: 100 })
  update({ resetsAt: 1235 })
  expect(db.list('windows')).toEqual([1234000])
  update({ usedPercent: 12 })
  expect(db.list('windows')).toEqual([])
  db.db.close()
})

test('early completion belongs only to the turn acknowledged by turn/start', async () => {
  const { db, server } = fixture()
  server.input = Server.prototype.input
  server.call = vi.fn(async () => {
    for (const [id, status] of [
      ['old', 'failed'],
      ['new', 'completed'],
    ]) {
      server.emit('event', 'turn/started', { threadId: 'x', turn: { id } })
      server.emit('event', 'turn/completed', { threadId: 'x', turn: { id, status } })
    }
    return { turn: { id: 'new' } }
  })
  const started = vi.fn()
  expect(await Server.prototype.run.call(server, 'x', 'new', started)).toBe('completed')
  expect(started.mock.calls).toEqual([['new']])
  db.db.close()
})
test('SQLite reopen preserves the checkpoint and pending person input across a handoff', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'superagent-restart-'))
  const path = join(dir, 'state.db')
  const f = fixture()
  f.db.db.close()
  let db = new Store(path)
  try {
    const h = new Host(db, 'demo', 'demo', undefined, f.server)
    h.engine.receive(local('task', 'original'))
    h.engine.decide('original', { kind: 'accept', title: 'task', scope: 'task', reason: 'request' })
    const [job] = db.list<Job>('queue')
    db.remove('queue', job.key)
    h.engine.assignmentStarted(job.id, job.ref)
    await command(h, '/tell ' + job.id + ' preserve-me')
    db.set('handoff', job.id, { ref: job.ref, completed: 'worked', next: 'inspect' })
    db.set('inflight', job.key, { ...job, phase: 'handoff' })
    db.db.close()
    db = new Store(path)
    const next = new Host(db, 'demo', 'demo', undefined, fixtureServer())
    await next.init()
    await next.init()
    const t = next.get(job.id)
    expect(t.assignments).toHaveLength(2)
    expect(next.current(job)).toBeUndefined()
    expect(JSON.stringify(next.inputs(t, t.undelivered)).match(/preserve-me/g)).toHaveLength(1)
    expect(db.get('handoff', job.id)).toMatchObject({ next: 'inspect' })
  } finally {
    db.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
  function fixtureServer() {
    const next = fixture()
    next.db.db.close()
    return next.server
  }
})

test('router upgrades to batch-only registration and keeps the routing note separate from the mandate', async () => {
  const { db, h, server } = fixture()
  const prepare = vi.spyOn(ws, 'prepare')
  vi.spyOn(h, 'drain').mockResolvedValue()
  try {
    db.set('session', 'main', 'old')
    db.set('routerTools', 'main', 4)
    h.engine.receive(local('original constraint', 'input'))
    h.engine.evaluateDue()
    server.open = async (_, tools, write, previous) => {
      if (write) return 'worker'
      expect(previous).toBeUndefined()
      const names = tools.map((t) => (t as { name: string }).name)
      expect(names).toContain('orchestrator_route_batch')
      expect(names).not.toContain('orchestrator_route')
      return 'router'
    }
    server.run = async (thread, prompt, start) => {
      start!('t')
      const call = server.handlers.get(thread)!
      if (thread === 'router') {
        const receipt = await call(
          'orchestrator_route_batch',
          {
            decisions: [
              {
                kind: 'accept',
                title: 'change',
                trigger_id: 'input',
                worktree_name: 'small-change',
                acknowledgement: 'update',
                note: 'prior evidence',
              },
            ],
          },
          't',
        )
        expect(JSON.parse(receipt)).toMatchObject([{ ok: true, decision: 'accept' }])
      } else {
        expect(prompt).toContain('"routingNote":"prior evidence"')
        expect(prompt).toContain('"scope":"original constraint"')
        await call('orchestrator_report', { state: 'waiting', summary: 'pending' }, 't')
      }
      return 'completed'
    }
    await h.assess(db.list<Job>('queue')[0])
    expect(db.get('routerTools', 'main')).toBe(5)
    const [job] = db.list<Job>('queue')
    prepare.mockResolvedValue({
      path: 'demo',
      id: job.id,
      base: 'base',
      branch: 'test',
      target: 'main',
    })
    await h.execute(job)
    expect(h.get(job.id).mandate.scope).toBe('original constraint')
  } finally {
    prepare.mockRestore()
    db.db.close()
  }
})

// Adapted from upstream tests/runtime-concurrency.spec.ts handsOff, with
// Codex read-only delegation and a persisted note in place of DSH injection.
test.each(['result-first', 'answer-first', 'stop', 'interrupt-child'])(
  'preserves the human handoff when background work ends (%s)',
  async (order) => {
    const { db, h, id, job, server } = accepted()
    const prepare = vi
      .spyOn(ws, 'prepare')
      .mockResolvedValue({ path: 'demo', branch: 'test', base: 'base', target: 'main', id })
    vi.spyOn(h, 'drain').mockResolvedValue()
    server.open = async (_cwd, _tools, write) => (write ? 'worker' : 'child')
    server.call = vi.fn(async () => ({}))
    let turns = 0
    let interrupted = false
    server.run = async (thread, prompt, start, options) => {
      start!('turn')
      if (thread === 'child') {
        if (order === 'interrupt-child') {
          await new Promise<void>((resolve) =>
            options?.signal?.addEventListener(
              'abort',
              () => {
                interrupted = true
                resolve()
              },
              { once: true },
            ),
          )
        }
        for (let i = 0; i < 2; i++) {
          server.emit('event', 'item/completed', {
            threadId: thread,
            turnId: 'turn',
            item: { type: 'agentMessage', text: 'child finding' },
          })
        }
        return 'completed'
      }
      const call = server.handlers.get(thread)!
      const checkpoint = (question: string) =>
        call(
          'orchestrator_handoff',
          {
            completed: 'checked',
            evidence: 'report',
            next: 'choose',
            human_action: question,
            question_for_trigger_id: '',
          },
          'turn',
        )
      if (++turns === 1) {
        await checkpoint('A or B?')
        await call('orchestrator_background', { tasks: ['inspect'] }, 'turn')
      } else {
        expect(prompt).toContain('A or B?')
        expect(prompt).toContain('choose B')
        expect(prompt.match(/child finding/g)).toHaveLength(1)
        expect(h.get(id).attention?.question).toBe('A or B?')
        await checkpoint('')
      }
      await call('orchestrator_report', { state: 'waiting', summary: 'waiting' }, 'turn')
      return 'completed'
    }
    try {
      if (order === 'answer-first') {
        vi.mocked(h.drain).mockImplementationOnce(async () => {
          await command(h, '/tell ' + id + ' choose B')
        })
      }
      db.set('queue', job.key, job)
      h.tick()
      await vi.waitFor(() => expect(h.busy.has(id)).toBe(false))
      expect(turns).toBe(1)
      expect(h.get(id).attention?.question).toBe('A or B?')
      expect(db.get('backgroundFindings', job.ref)).toHaveLength(1)
      expect(h.get(id).assignments.at(-1)?.report).toMatchObject({
        state: 'progress',
        summary: 'checked',
      })
      if (order !== 'answer-first') expect(db.list('queue')).toEqual([])
      if (order === 'interrupt-child') {
        expect(interrupted).toBe(true)
        return
      }
      if (order === 'stop') {
        await command(h, '/stop ' + id)
        h.tick()
        expect(h.get(id).ended?.outcome).toBe('stopped')
        expect(db.list('queue')).toEqual([])
        expect(turns).toBe(1)
        return
      }
      if (order === 'result-first') {
        await h.init()
        await command(h, '/tell ' + id + ' choose B')
      }
      expect(db.list('queue')).toHaveLength(1)
      h.tick()
      await vi.waitFor(() => expect(h.busy.has(id)).toBe(false))
      expect(turns).toBe(2)
      expect(h.get(id).attention).toBeUndefined()
      expect(h.get(id).undelivered).toEqual([])
      expect(db.get('backgroundFindings', job.ref)).toBeUndefined()
      expect(db.list('queue')).toEqual([])
    } finally {
      prepare.mockRestore()
      await db.effects.drain()
      db.db.close()
    }
  },
)

// DeepSeek 8c32a9d tests/runtime-concurrency.spec.ts:128-190, adapted to
// App Server session IDs and durable worker receipts.
test.each(['thread not found', 'no rollout found for thread id gone'])(
  'P: reconstruct a deleted idle worker once from its last report (%s)',
  async (message) => {
    const { h, db, server, id, job } = accepted()
    const { continuation } = await import('../src/handoff.ts')
    h.engine.report(id, { state: 'waiting', summary: 'checked tests' })
    db.set('session', id, 'gone')
    db.set('workerTools', id, 1)
    server.open = vi
      .fn()
      .mockRejectedValueOnce(new ModelFailure({ message }))
      .mockResolvedValueOnce('new')
    expect(await h.session(id, 'demo', true)).toBe('new')
    expect(await h.session(id, 'demo', true)).toBe('new')
    expect(vi.mocked(server.open).mock.calls.map((call) => call[3])).toEqual(['gone', undefined])
    expect(db.get('session', id)).toBe('new')
    expect(db.get('workerTools', id)).toBeGreaterThan(1)
    expect(db.get('retired', 'gone')).toMatchObject({ session: id, ref: job.ref })
    expect(continuation(db, h.get(id), job, h.engine.authorization)?.previous).toBe('checked tests')
    db.close()
  },
)

test.each([
  'timeout',
  'wrong-thread',
  'receipt',
  'publishing',
  'unsettled',
  'unreported',
  'stopped',
  'late-receipt',
])('P: refuse unsafe replacement on %s', async (mode) => {
  const { h, db, server, id, job } = accepted()
  if (mode !== 'unreported') h.engine.report(id, { state: 'waiting', summary: 'idle' })
  db.set('session', id, 'gone')
  if (mode === 'receipt') h.delivery.begin(id, job.ref, 'gone', ['pending'], 'start')
  if (mode === 'publishing') db.set('publication', id, { id, ref: job.ref, phase: 'creating' })
  if (mode === 'unsettled') db.set('unsettled', id, { id })
  let message = 'thread not found'
  if (mode === 'timeout') message = 'thread/resume timeout'
  if (mode === 'wrong-thread') message = 'no rollout found for thread id other'
  server.open = vi
    .fn()
    .mockImplementationOnce(async () => {
      if (mode === 'stopped') h.engine.stopTicket(id, 'stopped')
      throw Error(message)
    })
    .mockImplementationOnce(async () => {
      h.delivery.begin(id, job.ref, 'gone', ['pending'], 'start')
      return 'replacement'
    })
  await expect(h.session(id, 'demo', true)).rejects.toThrow()
  expect(server.open).toHaveBeenCalledTimes(mode === 'late-receipt' ? 2 : 1)
  expect(db.get('session', id)).toBe('gone')
  expect(db.get('retired', 'gone')).toBeUndefined()
  db.close()
})
test.each(['sending', 'assessing', 'none'])(
  'P: router replacement respects %s receipts',
  async (bucket) => {
    const { h, db, server } = fixture()
    server.open = vi.fn().mockResolvedValue('old')
    await h.session('main', 'demo', false)
    h.threads.delete('main')
    db.set(bucket, 'x', { thread: 'old' })
    server.open = vi.fn().mockRejectedValueOnce(Error('thread not found')).mockResolvedValue('new')
    const opening = h.session('main', 'demo', false)
    if (bucket === 'none') await expect(opening).resolves.toBe('new')
    else await expect(opening).rejects.toThrow('thread not found')
    expect(db.get('session', 'main')).toBe(bucket === 'none' ? 'new' : 'old')
    db.close()
  },
)

test('K: opening delivery keeps one input and its 15/30/60s budget across restart, then waits for a person', async () => {
  const { h, db, id, job, server } = accepted()
  h.engine.report(id, { state: 'waiting', summary: 'idle' })
  h.engine.receive(local('more', 'more', 'original'))
  const ids = h.get(id).undelivered
  expect(ids).toHaveLength(1)
  const prepare = vi
    .spyOn(ws, 'prepare')
    .mockResolvedValue({ path: 'demo', id, base: 'base', branch: 'work', target: 'main' })
  db.set('session', id, 'old')
  server.open = vi
    .fn()
    .mockRejectedValueOnce(Error('The Session store is offline'))
    .mockRejectedValue(new ModelFailure({ message: 'offline' }))
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000000)
  try {
    for (const delay of [15000, 30000, 60000]) {
      h.tick()
      await vi.waitFor(() => expect(h.busy.has(id)).toBe(false))
      const retry = db.get<Retry>('retry', job.ref)!
      expect(retry.due).toBe(Date.now() + delay)
      expect(h.get(id).delivery?.error).toContain('offline')
      expect(db.list('inflight')).toEqual([])
      const [delivery] = db.list<Job>('queue')
      db.remove('queue', 'delivery:' + job.ref)
      if (delay === 30000) db.set('inflight', delivery.key, { ...delivery, phase: 'opening' })
      await h.init()
      await h.init()
      expect(db.get('retry', job.ref)).toEqual(retry)
      expect(db.list<Job>('queue').map((j) => j.kind)).toEqual(['delivery'])
      h.tick()
      expect(h.busy.has(id)).toBe(false)
      now.mockReturnValue(retry.due)
    }
    h.tick()
    await vi.waitFor(() => expect(h.busy.has(id)).toBe(false))
    await h.init()
    expect(h.get(id).undelivered).toEqual(ids)
    expect(h.get(id).assignments).toHaveLength(1)
    expect(db.list('queue')).toEqual([])
    expect(db.list('retry')).toEqual([])
    expect(server.open).toHaveBeenCalledTimes(4)
  } finally {
    now.mockRestore()
    prepare.mockRestore()
    await db.effects.drain()
    db.close()
  }
})
test.each(['receipt', 'publishing', 'timeout', 'stopped', 'revoked'])(
  'K: no automatic delivery retry on %s',
  async (mode) => {
    const { h, db, id, job } = accepted()
    h.engine.report(id, { state: 'waiting', summary: 'idle' })
    h.engine.receive(local('more', 'more', 'original'))
    vi.spyOn(h, 'execute').mockImplementationOnce(async (j) => {
      j.phase = 'opening'
      if (mode === 'receipt') h.delivery.begin(id, job.ref, 'old', h.get(id).undelivered, 'start')
      if (mode === 'publishing') db.set('publication', id, { id, ref: job.ref, phase: 'creating' })
      if (mode === 'stopped') h.engine.stopTicket(id, 'stop')
      if (mode === 'revoked') vi.spyOn(h.engine.authorization, 'permits').mockReturnValue(false)
      throw Error(mode === 'timeout' ? 'thread/resume timeout' : 'offline')
    })
    h.tick()
    await vi.waitFor(() => expect(h.busy.has(id)).toBe(false))
    await h.init()
    expect(db.list<Job>('queue').filter((j) => j.kind !== 'stop')).toEqual([])
    expect(db.list('retry')).toEqual([])
    await db.effects.drain()
    db.close()
  },
)
test.each(['safe', 'receipt', 'publishing', 'turn', 'blocked', 'unsettled'])(
  'Q: restore a missing launch once when %s',
  async (mode) => {
    const { h, db } = fixture()
    h.engine.receive(local('task', 'q'))
    const id = h.engine.decide('q', {
      kind: 'accept',
      title: 'task',
      scope: 'task',
      reason: 'request',
    }).ticketId!
    const [j] = db.list<Job>('queue')
    db.remove('queue', j.key)
    if (mode === 'receipt') h.delivery.begin(id, j.ref, 'old', [], 'start')
    if (mode === 'publishing') db.set('publication', id, { id, ref: j.ref, phase: 'creating' })
    if (mode === 'turn') db.set('turn', id, { ref: j.ref })
    if (mode === 'blocked') h.engine.report(id, { state: 'blocked', summary: 'inspect' })
    if (mode === 'unsettled') db.set('unsettled', id, { id })
    await h.init()
    await h.init()
    expect(db.list('queue')).toEqual(mode === 'safe' ? [j] : [])
    db.close()
  },
)
test('K: upstream assignmentInterrupted restores a missing idle delivery without replacing its assignment', async () => {
  const { h, db, id, job } = accepted()
  h.engine.report(id, { state: 'waiting', summary: 'idle' })
  h.engine.receive(local('more', 'more', 'original'))
  db.remove('queue', 'delivery:' + job.ref)
  await h.init()
  expect(db.list<Job>('queue').map((j) => j.kind)).toEqual(['delivery'])
  expect(h.get(id).assignments).toHaveLength(1)
  db.close()
})
