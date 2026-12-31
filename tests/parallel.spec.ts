// Deterministic companion to probe:parallel. Only the App Server transport is simulated.
import { test, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { Server } from '../src/codex.ts'
import { git, type Workspace } from '../src/workspace.ts'
import { local } from '../src/engine.ts'

test('one router turn starts two independent Git deliveries and rejects late tool calls', async () => {
  const home = mkdtempSync(join(tmpdir(), 'superagent-parallel-'))
  const repo = join(home, 'repo')
  const db = new Store(join(home, 'state.sqlite'))
  const replies = new Map<number, boolean>()
  const server = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    approvals: new Map(),
    input: Server.prototype.input,
    run: Server.prototype.run,
    open: async (cwd: string) => cwd,
    send: (m: { id: number; result: { success: boolean } }) => replies.set(m.id, m.result.success),
  }) as unknown as Server
  const host = new Host(db, repo, home, undefined, server)
  const requests: Promise<unknown>[] = []
  let serial = 0,
    routers = 0
  server.call = async (method, p) => {
    if (method === 'thread/backgroundTerminals/list') return { data: [] }
    if (method !== 'turn/start') throw Error(method)
    const { threadId } = p
    const turn = { id: 'turn-' + ++serial, status: 'completed' }
    const route = threadId === repo
    let args
    if (route) {
      routers++
      const cards = JSON.parse(p.input[0].text.split('数据：').at(-1)).cards
      args = {
        decisions: cards.map((card: { trigger_id: string }) => ({
          trigger_id: card.trigger_id,
          kind: 'accept',
          title: card.trigger_id,
          worktree_name: card.trigger_id,
          acknowledgement: 'Create ' + card.trigger_id,
        })),
      }
    } else {
      const ticket = db.tickets
        .list()
        .find((t) => db.get<Workspace>('tree', t.id)?.path === threadId)!
      writeFileSync(join(threadId, 'result.txt'), ticket.title)
      args = { state: 'ready', summary: 'verified' }
    }
    const tool = route ? 'orchestrator_route_batch' : 'orchestrator_report'
    const invoke = (turnId: string, id: number) =>
      Server.prototype.receive.call(server, {
        method: 'item/tool/call',
        id,
        params: { threadId, turnId, tool, arguments: args },
      })
    // Both requests precede the RPC response. Only its matching call may commit.
    const done = Promise.all([invoke('old', -serial), invoke(turn.id, serial)]).finally(() =>
      server.emit('event', 'turn/completed', { threadId, turn }),
    )
    requests.push(done)
    return { turn }
  }
  try {
    await git(home, 'init', '-b', 'main', repo)
    await git(repo, 'config', 'user.name', 'SuperAgent Test')
    await git(repo, 'config', 'user.email', 'probe@example.invalid')
    await git(repo, 'config', 'commit.gpgsign', 'false')
    await git(repo, 'commit', '--allow-empty', '-m', 'base')
    for (const name of ['alpha', 'beta']) host.engine.receive(local(name, name))
    host.engine.evaluateDue()
    const [job] = db.list<Job>('queue')
    db.remove('queue', job.key)
    await host.execute(job)
    const jobs = db.list<Job>('queue')
    expect(jobs.map((j) => j.kind)).toEqual(['launch', 'launch'])
    await Promise.all(jobs.map((j) => host.execute(j)))
    await Promise.all(requests)
    expect(routers).toBe(1)
    for (const i of [1, 2, 3]) {
      expect(replies.get(i)).toBe(true)
      expect(replies.get(-i)).toBe(false)
    }
    for (const t of db.tickets.list()) {
      expect(t.ended?.outcome).toBe('completed')
      const tree = db.get<Workspace>('tree', t.id)!
      expect(readFileSync(join(tree.path, 'result.txt'), 'utf8')).toBe(t.origin.triggerId)
      expect(await git(tree.path, 'rev-parse', 'HEAD')).toBe(db.get('head', t.id))
    }
    expect(existsSync(join(repo, 'result.txt'))).toBe(false)
  } finally {
    await db.effects.drain()
    db.db.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)
