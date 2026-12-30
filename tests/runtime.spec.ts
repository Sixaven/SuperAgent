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
  await h.init()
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
