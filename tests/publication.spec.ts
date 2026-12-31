import { test, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { local } from '../src/engine.ts'
import { Github, config } from '../src/github.ts'
import { command } from '../src/console.ts'
import { bind, reconcile, type Publication } from '../src/publication.ts'
import * as ws from '../src/workspace.ts'
const sha = 'a'.repeat(40)
const stores: Store[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of stores.splice(0)) db.close()
})
function setup() {
  const db = new Store(':memory:')
  stores.push(db)
  const cfg = config.parse({
    delivery: 'github',
    github: { repository: 'owner/repo', account: 'bot' },
  })
  const h = new Host(
    db,
    'repo',
    'home',
    cfg,
    Object.assign(new EventEmitter(), { init: async () => {} }) as any,
  )
  const hub = new Github(h, cfg.github!, 'test')
  h.reconcile = (p) => reconcile(hub, p)
  h.publish = hub.publish.bind(hub)
  h.engine.receive(local('work', 'one'))
  const id = h.engine.decide('one', {
    kind: 'accept',
    title: 'task',
    scope: 'task',
    reason: 'direct',
  }).ticketId!
  const [j] = db.list<Job>('queue')
  db.remove('queue', j.key)
  h.engine.assignmentStarted(id, j.ref)
  db.set('inflight', j.key, { ...j, phase: 'publishing' })
  const w = { id, path: 'dir', target: 'main', branch: 'superagent/' + id, base: 'base' }
  db.set('tree', id, w)
  db.set('head', id, sha)
  const pr = {
    user: { login: 'bot' },
    state: 'open',
    head: { ref: w.branch, repo: { full_name: 'owner/repo' }, sha },
    base: { ref: 'main' },
    number: 9,
  }
  const api = vi.spyOn(hub, 'api')
  const git = vi
    .spyOn(ws, 'git')
    .mockImplementation(async (_, op) =>
      op === 'rev-parse' ? sha : 'https://github.com/owner/repo.git',
    )
  const receipt = () => db.get<Publication>('publication', id)!
  return { h, hub, db, id, api, git, w, pr, receipt }
}
test.each([true, false])(
  'restart binds matching remote after POST, lost response=%s',
  async (lost) => {
    const { h, hub, id, api, git, w, pr, receipt, db } = setup()
    api.mockResolvedValueOnce([])
    if (lost) api.mockRejectedValueOnce(Error('network'))
    else api.mockResolvedValueOnce(pr)
    if (lost) await expect(hub.publish(w, 'result')).rejects.toThrow('network')
    else await hub.publish(w, 'result')
    expect(receipt().phase).toBe(lost ? 'creating' : 'confirmed')
    api.mockResolvedValue([pr])
    await h.init()
    await h.init()
    expect(db.list('inflight')).toEqual([])
    expect(receipt().phase).toBe('bound')
    expect(h.get(id).follows).toEqual([{ thread: 'github:9', own: true }])
    expect(h.get(id).assignments[0].report?.state).toBe('ready')
    expect(api.mock.calls.filter(([_, body]) => body)).toHaveLength(1)
    expect(git.mock.calls.filter(([, op]) => op === 'push')).toEqual([
      ['dir', 'push', 'origin', sha + ':refs/heads/' + w.branch],
    ])
    expect(await command(h, '/reconcile ' + id)).toContain('#9')
  },
)
test('a missing PR after POST never automatically posts or pushes again', async () => {
  const { h, hub, id, api, git, w, receipt } = setup()
  api.mockResolvedValueOnce([]).mockRejectedValueOnce(Error('timeout')).mockResolvedValue([])
  await expect(hub.publish(w, 'task')).rejects.toThrow()
  await h.init()
  expect(h.get(id).attention).toBeTruthy()
  await expect(hub.publish(w, 'task')).rejects.toThrow(/重复/)
  await expect(command(h, '/retry ' + id)).rejects.toThrow(/核对/)
  expect(receipt().phase).toBe('creating')
  expect(api.mock.calls.filter(([_, body]) => body)).toHaveLength(1)
  expect(git.mock.calls.filter(([, op]) => op === 'push')).toHaveLength(1)
})
test('lost push response is verified by branch SHA without a blind write', async () => {
  const { h, hub, id, api, git, w, pr, receipt } = setup()
  api
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ ref: 'refs/heads/' + w.branch, object: { sha } })
  git.mockImplementation(async (_, op) => {
    if (op === 'push') throw Error('lost push')
    return op === 'rev-parse' ? sha : 'https://github.com/owner/repo.git'
  })
  await expect(hub.publish(w, 'work')).rejects.toThrow('lost push')
  expect(receipt().phase).toBe('pushing')
  await h.init()
  expect(receipt().phase).toBe('pushed')
  expect(api.mock.calls.every(([, body]) => !body)).toBe(true)
  api.mockResolvedValue([pr])
  await command(h, '/reconcile ' + id)
  expect(receipt().phase).toBe('bound')
  expect(git.mock.calls.filter(([, op]) => op === 'push')).toHaveLength(1)
})
test.each(['sha', 'repo', 'target', 'closed', 'duplicate', 'revoked'])(
  'refuses unsafe recovery: %s',
  async (mode) => {
    const { h, hub, id, api, w, pr, receipt } = setup()
    api.mockResolvedValueOnce([]).mockResolvedValueOnce(pr)
    await hub.publish(w, 'result')
    if (mode === 'sha') pr.head.sha = 'b'.repeat(40)
    if (mode === 'repo') pr.head.repo.full_name = 'foreign/repo'
    if (mode === 'target') pr.base.ref = 'release'
    if (mode === 'closed') pr.state = 'closed'
    if (mode === 'revoked') h.engine.authorization.update({ delivery: 'local' })
    api.mockResolvedValue(mode === 'duplicate' ? [pr, pr] : [pr])
    await expect(command(h, '/reconcile ' + id)).rejects.toThrow()
    expect(receipt().phase).toBe('confirmed')
    expect(h.get(id).follows).toBeUndefined()
  },
)

test('explicit resume verifies a pushed branch before POST and never pushes twice', async () => {
  const { h, hub, id, api, git, w, pr, receipt } = setup()
  api
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ ref: 'refs/heads/' + w.branch, object: { sha } })
  git.mockImplementation(async (_, op) => {
    if (op === 'push') throw Error('lost push')
    return op === 'rev-parse' ? sha : 'https://github.com/owner/repo.git'
  })
  await expect(hub.publish(w, 'work')).rejects.toThrow('lost push')
  await h.init()
  await expect(command(h, '/resume-publish ' + id + ' bad')).rejects.toThrow()
  vi.spyOn(ws, 'prepare').mockResolvedValue(w)
  api
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ ref: 'refs/heads/' + w.branch, object: { sha } })
    .mockResolvedValueOnce(pr)
  await expect(command(h, '/resume-publish ' + id + ' ' + sha)).resolves.toContain('#9')
  expect(receipt().phase).toBe('bound')
  expect(api.mock.calls.filter(([, body]) => body)).toHaveLength(1)
  expect(git.mock.calls.filter(([, op]) => op === 'push')).toHaveLength(1)
})
test('a temporarily invisible PR is reconciled on later startup without inflight rows', async () => {
  const { h, hub, id, api, w, pr, receipt } = setup()
  api
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(Error('timeout'))
    .mockResolvedValueOnce([])
    .mockResolvedValue([pr])
  await expect(hub.publish(w, 'work')).rejects.toThrow()
  await h.init()
  expect(h.get(id).attention).toBeTruthy()
  await h.init()
  expect(receipt().phase).toBe('bound')
  expect(api.mock.calls.filter(([, body]) => body)).toHaveLength(1)
})
test('a newer recorded head cannot be replaced by an older receipt', async () => {
  const { h, hub, id, api, w, pr, receipt, db } = setup()
  api.mockResolvedValueOnce([]).mockResolvedValueOnce(pr)
  await hub.publish(w, 'work')
  db.set('head', id, 'b'.repeat(40))
  await expect(command(h, '/reconcile ' + id)).rejects.toThrow(/已改变/)
  expect(receipt().phase).toBe('confirmed')
})

test('REST lifecycle from creation through authorized review and merge', async () => {
  const { h, hub, id, api, w, pr, db, git, receipt } = setup()
  const opts = config.parse({
    delivery: 'github',
    github: { repository: 'owner/repo', account: 'bot', allowed: ['reviewer'] },
  })
  h.engine.authorization.update(opts)
  hub.cfg = opts.github!
  const pull = { ...pr, html_url: 'https://github.com/owner/repo/pull/9', user: { login: 'bot' } }
  api.mockResolvedValueOnce([]).mockResolvedValueOnce(pull).mockResolvedValueOnce([pull])
  await hub.publish(w, 'done')
  await h.init()
  expect(h.get(id).follows?.[0].own).toBe(true)
  const now = new Date().toISOString()
  let closed = false
  const mergedAt = new Date(Date.now() + 1000).toISOString()
  api.mockImplementation(async (path) => {
    if (path === '/pulls/9')
      return closed ? { ...pull, state: 'closed', merged: true, merged_at: mergedAt } : pull
    if (path.includes('/reviews?'))
      return [
        {
          id: 25,
          user: { login: 'reviewer' },
          submitted_at: now,
          body: 'add tests',
          state: 'CHANGES_REQUESTED',
          commit_id: sha,
        },
      ]
    if (path.includes('/check-runs')) return { check_runs: [] }
    return []
  })
  await hub.round()
  await hub.round()
  const ticket = h.get(id)
  expect(ticket.undelivered).toHaveLength(1)
  const ref = ticket.assignments[0].id
  h.engine.inputsDelivered(id, ref, ticket.undelivered)
  h.engine.inputsRead(id, ticket.undelivered)
  const next = 'b'.repeat(40)
  db.set('head', id, next)
  git.mockImplementation(async (_, op) => {
    if (op === 'push') pull.head.sha = next
    return op === 'rev-parse' ? next : 'https://github.com/owner/repo.git'
  })
  api.mockResolvedValueOnce([pull])
  expect(await hub.publish(w, 'reviewed')).toBe('9')
  bind(h, receipt())
  expect(receipt()).toMatchObject({ phase: 'bound', pr: '9', head: next })
  expect(git.mock.calls.filter(([, op]) => op === 'push')).toHaveLength(2)
  closed = true
  await hub.round()
  await hub.round()
  expect(await command(h, '/show ' + id)).toContain('github:9 工单创建 merged ' + mergedAt)
  expect(db.tickets.get(id)?.ended?.outcome).toBe('merged')
  expect(api.mock.calls.filter(([, body]) => body)).toHaveLength(1)
})

test.each(['untrusted', 'absent'])(
  'author %s cannot claim an existing matching branch',
  async (mode) => {
    const { hub, api, git, w, pr } = setup()
    api.mockResolvedValue([
      {
        ...pr,
        user: mode === 'absent' ? undefined : { login: 'someone' },
        head: { ...pr.head, sha: 'b'.repeat(40) },
      },
    ])
    await expect(hub.publish(w, 'task')).rejects.toThrow(/作者/)
    expect(git.mock.calls.some(([, op]) => op === 'push')).toBe(false)
  },
)
test.each(['before', 'during', 'after'])(
  'an open non-owned binding is exclusive %s publication',
  async (when) => {
    const { h, hub, api, git, w, pr, id } = setup()
    h.engine.receive(local('another', 'second'))
    const other = h.engine.decide('second', {
      kind: 'accept',
      title: 'another',
      scope: 'another',
      reason: 'direct',
    }).ticketId!
    const claim = () => h.engine.bindThread(other, { source: 'github', id: '9' }, false)
    if (when === 'before') {
      claim()
      api.mockResolvedValue([{ ...pr, head: { ...pr.head, sha: 'b'.repeat(40) } }])
      await expect(hub.publish(w, 'task')).rejects.toThrow(/归属/)
      expect(git.mock.calls.some(([, op]) => op === 'push')).toBe(false)
    } else if (when === 'during') {
      api.mockResolvedValueOnce([]).mockImplementationOnce(async () => {
        claim()
        return pr
      })
      await expect(hub.publish(w, 'task')).rejects.toThrow(/归属/)
    } else {
      api.mockResolvedValueOnce([]).mockResolvedValueOnce(pr)
      await hub.publish(w, 'task')
      claim()
      expect(() => bind(h, h.db.get<Publication>('publication', id)!)).toThrow(/归属/)
    }
    expect(h.get(id).follows).toBeUndefined()
  },
)

test('a replacement PR cannot take over a revision that lost its push response', async () => {
  const { hub, w, git, api, pr, receipt } = setup()
  api
    .mockResolvedValueOnce([{ ...pr, head: { ...pr.head, sha: 'c'.repeat(40) } }])
    .mockResolvedValueOnce([{ ...pr, number: 11 }])
  git.mockImplementation(async (_, op) => {
    if (op === 'push') throw Error('lost push')
    return op === 'rev-parse' ? sha : 'https://github.com/owner/repo.git'
  })
  await expect(hub.publish(w, 'revision')).rejects.toThrow('lost push')
  expect(receipt().pr).toBe('9')
  await expect(reconcile(hub, receipt())).rejects.toThrow(/不一致/)
  expect(receipt().phase).toBe('pushing')
})

test('missing prior open PR prevents pushing or creating a second PR', async () => {
  const { h, hub, w, api, git, pr, id, receipt } = setup()
  api.mockResolvedValueOnce([]).mockResolvedValueOnce(pr).mockResolvedValueOnce([])
  await hub.publish(w, 'initial')
  bind(h, receipt())
  const next = 'b'.repeat(40)
  h.db.set('head', id, next)
  git.mockImplementation(async (_, op) =>
    op === 'rev-parse' ? next : 'https://github.com/owner/repo.git',
  )
  await expect(hub.publish(w, 'revision')).rejects.toThrow(/禁止另建/)
  expect(git.mock.calls.filter(([, op]) => op === 'push')).toHaveLength(1)
  expect(api.mock.calls.filter(([, body]) => body)).toHaveLength(1)
})
