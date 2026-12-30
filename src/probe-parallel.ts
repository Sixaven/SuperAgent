import { tree, tokens } from './ui/activity.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Host } from './host.ts'
import { Store } from './store.ts'
import { git, type Workspace } from './workspace.ts'

const parent = resolve('.local')
mkdirSync(parent, { recursive: true })
const home = mkdtempSync(join(parent, 'parallel-'))
const repo = join(home, 'repo')
console.log('fixture', home)
await git(home, 'init', '-b', 'main', repo)
await git(repo, 'config', 'user.name', 'SuperAgent Probe')
await git(repo, 'config', 'user.email', 'probe@example.invalid')
await git(repo, 'commit', '--allow-empty', '-m', 'fixture')
const db = new Store(join(home, 'state.sqlite'))
const h = new Host(db, repo, home)
const deadline = Date.now() + 240000
const ids = ['alpha', 'beta']
try {
  await h.init()
  for (const name of ids) {
    h.submit(
      '独立的文件创建验收任务。只在当前工作目录新增 result.txt，内容只有 ' +
        name +
        '，允许末尾换行。请用 orchestrator_delegate 委派一个只读子任务核对验收条件，再完成并读回核对，不要创建其他文件。',
      name,
    )
  }
  let overlap = false
  while (h.busy.size || db.list('queue').length) {
    if (Date.now() > deadline) throw Error('probe timeout')
    h.tick()
    if ([...h.active.values()].filter((a) => a.turn).length === 2) overlap = true
    await delay(150)
  }
  const tickets = db.tickets.list()
  assert.equal(tickets.length, 2)
  assert.equal(new Set(tickets.map((t) => db.get('session', t.id))).size, 2)
  for (const t of tickets) {
    const agents = tree(h, t)
    const usage = tokens(db, t)
    console.log(agents + '\n' + usage)
    assert.match(agents, /Worker .*tokens/)
    assert.match(agents, /└─ Agent /)
    assert.ok(
      db.list<{ state: string }>('delegates:' + t.id).some((d) => d.state === 'completed'),
      'missing delegated result',
    )
    const worktree = db.get<Workspace>('tree', t.id)!
    assert.equal(t.ended?.outcome, 'completed', t.assignments.at(-1)?.report?.summary)
    assert.equal(readFileSync(join(worktree.path, 'result.txt'), 'utf8').trim(), t.origin.triggerId)
    assert.equal(
      await git(worktree.path, 'diff', '--name-only', worktree.base, 'HEAD'),
      'result.txt',
    )
    assert.equal(await git(worktree.path, 'rev-parse', 'HEAD'), db.get('head', t.id))
    console.log(t.origin.triggerId, t.id, t.ended.outcome)
  }
  assert.ok(!existsSync(join(repo, 'result.txt')))
  assert.ok(overlap, 'both workers must be executing turns at the same time')
  console.log('parallel turns, isolated content, original tree unchanged')
} finally {
  h.server.close()
  if (!h.busy.size) db.db.close()
}
