import { test, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, type Job } from '../src/store.ts'
import { Host } from '../src/host.ts'
import type { Server } from '../src/codex.ts'
import { command } from '../src/console.ts'
import { local } from '../src/engine.ts'
import { Navigation } from '../src/ui/navigation.ts'
import { review } from '../src/ui/review.ts'
import { git } from '../src/workspace.ts'

function fixture() {
  const db = new Store(':memory:')
  const server = Object.assign(new EventEmitter(), { approvals: new Map() }) as unknown as Server
  const h = new Host(db, 'test', 'test', undefined, server)
  h.engine.receive(local('测试', 'a'))
  h.engine.evaluateDue()
  const [job] = db.list<Job>('queue')
  h.engine.decide('a', {
    kind: 'accept',
    reason: 'test',
    evalId: job.ref,
    title: '测试',
    scope: 'sample',
  })
  const [t] = db.tickets.list()
  db.set('session', t.id, 'root')
  h.active.set(t.id, { ref: t.assignments[0].id, thread: 'root', children: new Set() })
  return {
    h,
    db,
    id: t.id,
    send: (event: string, params: object) => server.emit('event', event, params),
  }
}
test('worker and child totals are isolated cumulative snapshots', async () => {
  const { h, db, id, send } = fixture()
  const usage = (threadId: string, totalTokens: number) =>
    send('thread/tokenUsage/updated', {
      threadId,
      tokenUsage: {
        total: { totalTokens, inputTokens: totalTokens - 1, outputTokens: 1, cachedInputTokens: 3 },
      },
    })
  const child = (threadId: string, agentThreadId: string) =>
    send('item/completed', {
      threadId,
      item: { type: 'subAgentActivity', kind: 'started', agentThreadId },
    })
  child('root', 'child')
  child('child', 'leaf')
  usage('root', 111)
  usage('root', 123)
  usage('root', 123)
  usage('leaf', 456)
  usage('foreign', 789)
  h.active.clear()
  const output = await command(h, '/tokens ' + id)
  expect(output).toContain('123')
  expect(output).toContain('456')
  expect(output).not.toMatch(/789|246|111/)
  expect(output).toContain('未上报')
  expect(await command(h, '/tree ' + id)).toContain('   └─ Agent leaf')
  db.db.close()
})
test('timeline suppresses historical command bodies and limits live history', async () => {
  const { h, db, id } = fixture()
  db.log(id, 'commandExecution completed do-not-render')
  for (let i = 0; i < 10; i++) db.log(id, 'progress phase-' + i)
  const watch = await command(h, '/watch ' + id)
  expect(watch).toContain('phase-9')
  expect(watch).not.toContain('phase-0')
  const timeline = await command(h, '/timeline ' + id)
  expect(timeline).not.toContain('do-not-render')
  expect(timeline).toContain('phase-0')
  expect(await command(h, '/tokens ' + id)).toContain('未上报')
  db.db.close()
})
test('review navigation pins revision and does not dispatch mistyped input', () => {
  const nav = new Navigation(),
    sha = 'a'.repeat(40)
  nav.accept('/watch ffffffff', '')
  nav.accept('/review ffffffff', '审查 ffffffff · 12345678 → ' + sha + ' · 2 个文件')
  expect(nav.resolve('n')).toBe('/review ffffffff 1 ' + sha)
  expect(() => nav.resolve('wrong')).toThrow()
  expect(nav.resolve('q')).toBe('/watch ffffffff')
})
test('review displays only the selected committed literal path and rejects stale SHA', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'))
  try {
    await git(dir, 'init', '-b', 'main')
    const commit = async () =>
      git(
        dir,
        '-c',
        'user.name=test',
        '-c',
        'user.email=demo@example.invalid',
        'commit',
        '--allow-empty',
        '-m',
        'fixture',
      )
    await commit()
    const base = await git(dir, 'rev-parse', 'HEAD')
    const w = { id: '1'.repeat(32), target: 'main', path: dir, branch: 'main', base }
    writeFileSync(join(dir, '[abc].txt'), 'first')
    writeFileSync(join(dir, 'a.txt'), 'other')
    await git(dir, 'add', '.')
    await commit()
    const head = await git(dir, 'rev-parse', 'HEAD')
    writeFileSync(join(dir, '[abc].txt'), 'uncommitted')
    const output = await review(w, head, '1')
    expect(output).toContain('+first')
    expect(output).not.toMatch(/other|uncommitted/)
    await expect(review(w, head, '1', base)).rejects.toThrow('更新')
    await expect(review(w, head, '3')).rejects.toThrow('序号')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 20000)
