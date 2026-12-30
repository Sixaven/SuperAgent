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
