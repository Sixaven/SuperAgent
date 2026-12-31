import { test, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, type Job } from '../src/store.ts'
import { build, local } from '../src/engine.ts'
import { prepare, merge, git } from '../src/workspace.ts'
import { Github, config } from '../src/github.ts'
import type { Host } from '../src/host.ts'
import { issueTrigger } from '../src/sources/github-trigger.ts'

function setup() {
  const db = new Store(':memory:')
  const opts = config.parse({
    github: { repository: 'example/repo', account: 'helper', allowed: ['alice'] },
  })
  const engine = build(db, opts)
  const github = new Github({ db, engine } as Host, opts.github!, 'fixture')
  return { db, engine, github }
}
test('default local mode and explicit GitHub configuration', () => {
  expect(config.parse({}).delivery).toBe('local')
  expect(config.safeParse({ delivery: 'github' }).success).toBe(false)
  expect(
    config.safeParse({ github: { repository: 'a/b', account: 'bot', pollSeconds: 1 } }).success,
  ).toBe(false)
})
test('replay across restart preserves queued actions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-'))
  try {
    const file = join(dir, 'test.sqlite')
    let db = new Store(file)
    const e = build(db)
    e.receive(local('demo', 'one'))
    e.evaluateDue()
    db.db.close()
    db = new Store(file)
    expect(build(db).receive(local('demo', 'one'))).toBe('duplicate')
    expect(db.list('queue')).toHaveLength(1)
    db.db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('GitHub filters authors, deduplicates, respects switches and follows merge', async () => {
  const { engine, db, github } = setup()
  const api = vi.spyOn(github, 'api').mockResolvedValue([])
  await github.round()
  expect(api).not.toHaveBeenCalled()
  const issue = {
    number: 3,
    created_at: new Date().toISOString(),
    html_url: 'https://github.com/example/repo/issues/3',
    title: 'title',
    body: '@helper work',
    user: { login: 'alice' },
  }
  github.ingest(issueTrigger({ ...issue, user: { login: 'outsider' } }, 'helper'))
  expect(db.list('trigger')).toHaveLength(0)
  github.cfg.observeIssues = true
  api.mockResolvedValue([{ ...issue, id: 1, state: 'open' }])
  await github.round()
  await github.round()
  engine.evaluateDue()
  expect(db.list('trigger')).toHaveLength(1)
  const [j] = db.list<Job>('queue')
  engine.decide(j.id, {
    evalId: j.ref,
    kind: 'accept',
    title: 'title',
    scope: 'test',
    reason: 'ok',
  })
  const [t] = db.tickets.open()
  engine.assignmentStarted(t.id, t.assignments[0].id)
  engine.bindThread(t.id, { source: 'github', id: '9' }, true)
  engine.report(t.id, { state: 'ready', summary: 'ok' })
  expect(db.tickets.open()).toHaveLength(1)
  github.cfg.observeIssues = false
  api.mockImplementation(async (path) =>
    path === '/pulls/9'
      ? {
          state: 'closed',
          merged: true,
          html_url: 'https://github.com/example/repo/pull/9',
          user: { login: 'helper' },
          head: { ref: 'agent', sha: 'abc' },
        }
      : [],
  )
  await github.round()
  expect(api.mock.calls.some(([path]) => path.startsWith('/issues/3/comments'))).toBe(true)
  await github.round()
  expect(db.tickets.get(t.id)?.ended?.outcome).toBe('merged')
  db.db.close()
})
test('GitHub network failure backs off without moving cursor', async () => {
  const { github, db } = setup()
  github.cfg.observeComments = true
  db.set('github', 'cursor', '2026-01-01T00:00:00.000Z')
  const api = vi.spyOn(github, 'api').mockRejectedValue(Error('offline'))
  await github.poll()
  await github.poll()
  expect(api).toHaveBeenCalledTimes(2)
  expect(db.get('github', 'cursor')).toBe('2026-01-01T00:00:00.000Z')
  db.db.close()
})
test('parallel worktrees isolate files, merge requires a clean target and exact SHA', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-git-'))
  try {
    const repo = join(dir, 'demo')
    await git(dir, 'init', '-b', 'main', repo)
    await git(repo, 'config', 'user.name', 'Test')
    await git(repo, 'config', 'user.email', 'test@example.invalid')
    await git(repo, 'commit', '--allow-empty', '-m', 'base')
    const [a, b] = await Promise.all(['a', 'b'].map((x) => prepare(repo, dir, x.repeat(32))))
    writeFileSync(join(a.path, 'one'), 'A')
    expect(await git(b.path, 'status', '--porcelain')).toBe('')
    await git(a.path, 'add', 'one')
    await git(a.path, 'commit', '-m', 'A')
    const sha = await git(a.path, 'rev-parse', 'HEAD')
    await expect(merge(repo, a, b.base)).rejects.toThrow()
    await merge(repo, a, sha)
    expect(await git(repo, 'rev-parse', 'HEAD')).toBe(sha)
    writeFileSync(join(repo, 'dirty'), 'keep')
    await expect(merge(repo, a, sha)).rejects.toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)
test('checks paginate, only changes after the baseline wake the same ticket, and partial responses roll back', async () => {
  const { github, db, engine } = setup()
  const pr = {
    number: 42,
    html_url: 'https://github.com/sample/test/pull/42',
    user: { login: 'dev' },
  }
  const api = vi.spyOn(github, 'api')
  const first = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    name: 'test' + (i + 1),
    status: 'completed',
    conclusion: 'success',
  }))
  const last = [{ id: 101, name: 'test101', status: 'completed', conclusion: 'failure' }]
  api.mockImplementation(async (path) =>
    path.includes('/statuses?') ? [] : { check_runs: path.endsWith('&page=2') ? last : first },
  )
  const receive = vi.spyOn(engine, 'receive')
  await github.checks('abc', pr)
  expect(receive).not.toHaveBeenCalled()
  first[1].conclusion = 'neutral'
  await github.checks('abc', pr)
  expect(receive).toHaveBeenCalledTimes(1)
  expect(receive.mock.calls[0][0].text).toContain('101')
  await github.checks('abc', pr)
  expect(receive).toHaveBeenCalledTimes(1)
  const previous = db.get('github', 'ci:pr:42')
  api.mockResolvedValueOnce({ check_runs: first }).mockRejectedValueOnce(Error('offline'))
  await expect(github.checks('abc', pr)).rejects.toThrow('offline')
  expect(db.get('github', 'ci:pr:42')).toEqual(previous)
  first[2].conclusion = 'timed_out'
  await github.checks('abc', pr)
  expect(receive).toHaveBeenCalledTimes(2)
  await github.checks('def', pr)
  expect(receive).toHaveBeenCalledTimes(3)
  db.db.close()
})

test('rate-limit headers override a shorter local polling interval', async () => {
  const { github, db } = setup()
  const before = Date.now()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 429, headers: { 'retry-after': '300' } })),
  )
  try {
    await expect(github.api('/issues')).rejects.toThrow('429')
    expect(github.next).toBeGreaterThanOrEqual(before + 300000)
  } finally {
    vi.unstubAllGlobals()
    db.db.close()
  }
})
