import { afterEach, test, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { Host } from '../src/host.ts'
import { Store } from '../src/store.ts'
import { Github, config } from '../src/github.ts'
import { local } from '../src/engine.ts'
import { claim, inspect, sourceContext } from '../src/sources/bridge.ts'
import { commentTrigger, issueTrigger } from '../src/sources/github-trigger.ts'
import { POLL_HORIZON_MS, polled } from '../src/sources/poll.ts'
import type { Trigger } from '../src/core/index.ts'
import { command } from '../src/console.ts'
const dbs: Store[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  vi.restoreAllMocks()
})
const user = { login: 'alice' }
function fixture(opts = {}) {
  const db = new Store(':memory:')
  dbs.push(db)
  const cfg = config.parse({
    github: {
      repository: 'a/b',
      account: 'bot',
      allowed: ['alice'],
      trackChecks: false,
      trackReviews: false,
      ...opts,
    },
  })
  const h = new Host(db, 'demo', 'home', cfg, new EventEmitter() as any)
  const hub = (h.github = new Github(h, cfg.github!, 'test'))
  const api = vi.spyOn(hub, 'api')
  const now = new Date().toISOString()
  const item = (n: number, pr = false) => ({
    number: n,
    id: n,
    title: 'fix',
    body: '@bot fix',
    state: 'open',
    created_at: now,
    user,
    html_url: 'https://github.com/a/b/issues/' + n,
    ...(pr ? { pull_request: { url: 'pr' } } : {}),
  })
  const pr = { ...item(3, true), head: { ref: 'topic', sha: 'abc', repo: { full_name: 'a/b' } } }
  const comment = (id: number, n: number) => ({
    id,
    body: '@bot more',
    user,
    created_at: now,
    updated_at: now,
    issue_url: 'https://api.github.com/repos/a/b/issues/' + n,
  })
  function accept(t: Trigger) {
    h.engine.receive(t)
    h.engine.evaluateDue()
    const id = h.engine.decide(t.id, {
      kind: 'accept',
      title: 'test',
      scope: 'task',
      reason: 'test',
    }).ticketId!
    h.engine.assignmentStarted(id, h.get(id).assignments[0].id)
    return id
  }
  const source = () =>
    accept(commentTrigger(comment(10, 3), { number: 3, isPr: true }, 'inline', 'bot'))
  return { h, db, hub, api, pr, item, comment, accept, source }
}
test('repository and subscribed conversation types are independent of API endpoint', async () => {
  const { db, hub, api, pr, comment, item, accept, source } = fixture({ observeComments: true })
  accept(issueTrigger(item(1), 'bot'))
  source()
  api.mockImplementation(async (path) => {
    if (path === '/pulls/3') return pr
    if (path.startsWith('/issues/comments?')) return [comment(21, 2), comment(22, 4)]
    if (path === '/issues/2') return item(2)
    if (path === '/issues/4') return item(4, true)
    if (path.startsWith('/issues/1/comments')) return [comment(23, 1)]
    if (path.startsWith('/issues/3/comments')) return [comment(24, 3)]
    return []
  })
  await hub.round()
  const types = db
    .list<Trigger>('trigger')
    .filter((t) => t.meta.kind === 'conversation')
    .map((t) => [t.meta.number, t.meta.isPr])
  expect(types).toEqual([
    [2, false],
    [4, true],
    [1, false],
    [3, true],
  ])
})
test('stream failure on page two preserves its own cursor and same-second replay deduplicates', async () => {
  const { db, hub, api, item } = fixture({ observeIssues: true, observeComments: true })
  const since = new Date(Date.now() - 90000).toISOString()
  db.set('github', 'cursor', since)
  let fail = true
  api.mockImplementation(async (path) => {
    if (path.startsWith('/issues?')) {
      if (path.endsWith('page=2')) {
        if (fail) throw Error('broken page')
        return [item(101)]
      }
      return Array.from({ length: 100 }, (_, i) => item(i + 1))
    }
    return []
  })
  await expect(hub.round()).rejects.toThrow('broken page')
  expect(db.get('githubStream', 'repo:issues')).toMatchObject({ cursor: since, attempts: 1 })
  expect(db.get<any>('githubStream', 'repo:comments').cursor).not.toBe(since)
  fail = false
  await hub.round()
  await hub.round()
  expect(db.list('trigger')).toHaveLength(101)
})
test('notification failures are persisted per issue while independent issues progress', async () => {
  const { hub, api, item, db } = fixture({ notifications: true })
  let first = true
  api.mockImplementation(async (path) => {
    if (path.startsWith('/notifications'))
      return first
        ? [1, 2].map((n) => ({
            subject: { type: 'Issue', url: 'https://api.github.com/repos/a/b/issues/' + n },
          }))
        : []
    if (path === '/issues/1' && first) throw Error('gone')
    if (/^\/issues\/\d$/.test(path)) return item(Number(path.at(-1)))
    return []
  })
  await expect(hub.round()).rejects.toThrow('gone')
  expect(db.list('githubRetry')).toHaveLength(1)
  expect(db.list('trigger')).toHaveLength(1)
  first = false
  await hub.round()
  expect(db.list('githubRetry')).toHaveLength(0)
  expect(db.list('trigger')).toHaveLength(2)
})
test('only an origin or matching agent branch can claim, and remote close time is preserved', async () => {
  const { h, api, pr, hub, source, accept, db } = fixture()
  const id = source()
  const other = accept(local('other', 'other'))
  api.mockResolvedValue(pr)
  await expect(claim(hub, other, 3)).rejects.toThrow(/does not belong/)
  await command(h, '/claim ' + id + ' 3')
  db.set('tree', other, { id: other, branch: 'superagent/' + other, path: 'tmp' })
  api.mockResolvedValue({
    ...pr,
    user: { login: 'bot' },
    head: { ...pr.head, ref: 'superagent/' + other },
  })
  await expect(claim(hub, other, 3)).rejects.toThrow(/another active/)
  h.engine.report(id, { state: 'ready', summary: 'done' })
  const at = new Date(Date.now() + 1000).toISOString()
  api.mockImplementation(async (path) =>
    path === '/pulls/3' ? { ...pr, state: 'closed', merged: true, merged_at: at } : [],
  )
  await hub.round()
  expect(h.get(id).ended).toMatchObject({ outcome: 'merged', at })
  const context = sourceContext(hub)
  expect(polled(context, db.threads.get('github:3')!, Date.parse(at) + POLL_HORIZON_MS + 1)).toBe(
    false,
  )
})
test('a still-open ticket rebinds its reopened origin PR, no duplicate owner', async () => {
  const { h, api, pr, hub, source } = fixture()
  const id = source()
  api.mockResolvedValue(pr)
  await claim(hub, id, 3)
  h.engine.bindThread(id, { source: 'github', id: '5' }, true)
  h.engine.threadClosed({ source: 'github', id: '3' }, 'closed', new Date().toISOString())
  expect(h.get(id).follows?.[0].closed).toBeTruthy()
  api.mockImplementation(async (path) => (path.startsWith('/pulls/') ? pr : []))
  await hub.round()
  expect(h.get(id).follows?.[0].closed).toBeUndefined()
  expect(h.get(id).follows).toHaveLength(2)
})
test('context-only subscriptions are polled and reads are scoped', async () => {
  const { h, hub, api, item, comment, accept } = fixture()
  const id = accept(local('review', 'task'))
  h.engine.followForContext(id, { source: 'github', id: '7' })
  api.mockImplementation(async (path) => (path === '/issues/7' ? item(7) : [comment(17, 7)]))
  await hub.round()
  expect(h.get(id).inputs).toContainEqual(expect.objectContaining({ context: true }))
  await expect(inspect(hub, 'github/issues/8', new Set(['7']))).rejects.toThrow()
  await expect(inspect(hub, 'github/issues/7', new Set(['7']))).resolves.toContain('alice')
})
test('default branch CI retains failure while pending and emits a single recovery', async () => {
  const { hub, api, db } = fixture()
  let status = 'success'
  api.mockImplementation(async (path) =>
    path.includes('/statuses?') ? [{ context: 'build', state: status }] : { check_runs: [] },
  )
  for (const value of ['success', 'failure', 'failure', 'pending', 'success', 'success']) {
    status = value
    await hub.checks('abc', undefined, 'main')
  }
  expect(db.list<Trigger>('trigger').map((t) => t.meta.revision)).toEqual([1, 2])
})

test.each(['subscription', 'notification', 'repository'])(
  'a %s comment resumes a closed ticket with its reopened PR bound before its worker runs',
  async (via) => {
    const { h, api, pr, hub, source, comment, db } = fixture({
      notifications: via === 'notification',
      observeComments: via === 'repository',
      trackComments: via !== 'repository',
    })
    const id = source()
    api.mockResolvedValue(pr)
    await claim(hub, id, 3)
    h.engine.report(id, { state: 'ready', summary: 'done' })
    h.engine.threadClosed({ source: 'github', id: '3' }, 'closed', new Date().toISOString())
    expect(h.get(id).ended?.outcome).toBe('closed')
    let send = false
    let checked = false
    api.mockImplementation(async (path) => {
      if (h.get(id).assignments.length === 2) {
        checked = true
        expect(h.get(id).follows?.[0].closed).toBeUndefined()
      }
      if (path === '/pulls/3') return pr
      if (path === '/issues/3') return { ...pr, created_at: '2020-01-01T00:00:00Z' }
      if (path.startsWith('/notifications'))
        return [
          { subject: { type: 'PullRequest', url: 'https://api.github.com/repos/a/b/pulls/3' } },
        ]
      if (
        path.startsWith(via === 'repository' ? '/issues/comments?' : '/issues/3/comments?') &&
        send
      )
        return [comment(80, 3)]
      return []
    })
    await hub.round()
    expect(h.get(id).ended?.outcome).toBe('closed')
    send = true
    await hub.round()
    const resumed = h.get(id)
    expect(resumed.assignments).toHaveLength(2)
    expect(resumed.follows?.[0].closed).toBeUndefined()
    if (via !== 'subscription') expect(checked).toBe(true)
    const ref = resumed.assignments[1].id
    h.engine.assignmentStarted(id, ref)
    h.engine.inputsDelivered(id, ref, resumed.undelivered)
    h.engine.inputsRead(id, resumed.undelivered)
    h.engine.report(id, { state: 'ready', summary: 'review fixed' })
    expect(db.tickets.get(id)?.ended).toBeUndefined()
  },
)
test.each([
  [false, false],
  [false, true],
  [true, false],
])(
  'notification replay respects trackComments=%s and trackReviews=%s',
  async (trackComments, trackReviews) => {
    const { hub, source, api, pr, comment, db } = fixture({
      notifications: true,
      trackComments,
      trackReviews,
    })
    const id = source()
    api.mockResolvedValue(pr)
    await claim(hub, id, 3)
    api.mockClear()
    api.mockImplementation(async (path) => {
      if (path.startsWith('/notifications'))
        return [
          { subject: { type: 'PullRequest', url: 'https://api.github.com/repos/a/b/pulls/3' } },
        ]
      if (path === '/issues/3') return { ...pr, created_at: '2020-01-01T00:00:00Z' }
      if (path === '/pulls/3') return pr
      if (path.startsWith('/issues/3/comments?')) return [comment(20, 3)]
      if (path.startsWith('/pulls/3/comments?')) return [comment(21, 3)]
      if (path.startsWith('/pulls/3/reviews?')) return [comment(22, 3)]
      return []
    })
    await hub.round()
    const paths = api.mock.calls.map(([path]) => path)
    expect(paths.some((p) => p.startsWith('/issues/3/comments?'))).toBe(trackComments)
    expect(paths.some((p) => p.startsWith('/pulls/3/comments?'))).toBe(trackReviews)
    expect(paths.some((p) => p.startsWith('/pulls/3/reviews?'))).toBe(trackReviews)
    expect(db.list('trigger')).toHaveLength(1 + Number(trackComments) + 2 * Number(trackReviews))
  },
)
