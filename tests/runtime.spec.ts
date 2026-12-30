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
