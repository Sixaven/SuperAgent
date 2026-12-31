import { EventEmitter } from 'node:events'
import { test, expect, vi, afterEach } from 'vitest'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { Github, config } from '../src/github.ts'
import { local } from '../src/engine.ts'
import { issueTrigger, commentTrigger } from '../src/sources/github-trigger.ts'
import * as ws from '../src/workspace.ts'
import { childEnvironment } from '../src/infra/environment.ts'

const settings = (allowed = ['Alice'], delivery = 'local') =>
  config.parse({
    delivery,
    github: { repository: 'demo/repo', account: 'robot', observeIssues: true, allowed },
  })
const issue = (body = '@robot implement this') =>
  issueTrigger(
    {
      number: 4,
      created_at: new Date().toISOString(),
      html_url: 'https://github.com/demo/repo/issues/4',
      title: 'title',
      body,
      user: { login: 'alice' },
    },
    'robot',
  )
const databases: Store[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) db.db.close()
})
function host(opts = settings(), db = new Store(':memory:')) {
  if (!databases.includes(db)) databases.push(db)
  return new Host(
    db,
    'repo',
    'home',
    opts,
    Object.assign(new EventEmitter(), { handlers: new Map() }) as any,
  )
}
function candidate(h: Host, t = issue()) {
  h.engine.receive(t)
  h.engine.evaluateDue()
  return h.engine.candidate(t.id)!
}
function accept(h: Host, t = issue()) {
  const c = candidate(h, t)
  return h.engine.decide(t.id, {
    kind: 'accept',
    evalId: c.evalId,
    title: 'test',
    scope: 'test',
    reason: 'yes',
  }).ticketId!
}
test('A: observed unaddressed issues cannot launch, attach or stop', async () => {
  const h = host()
  const t = issue('ordinary')
  new Github(h, settings().github!, 'fixture').ingest(t)
  h.engine.evaluateDue()
  expect(h.engine.candidate(t.id)?.strength).toBe('inferred')
  const run = vi.spyOn(h, 'session')
  await h.assess(h.db.list<Job>('queue')[0])
  expect(run).not.toHaveBeenCalled()
  expect(h.db.tickets.list()).toHaveLength(0)
  expect(h.db.list('queue')).toHaveLength(0)
})
test('B: revocation persists across restart and preempts an already queued launch', () => {
  const h = host(),
    id = accept(h),
    job = h.db.list<Job>('queue')[0]
  const next = host(settings([]), h.db)
  expect(next.current(job)).toBeUndefined()
  expect(next.get(id).inputs).toContainEqual(
    expect.objectContaining({
      kind: 'policy-changed',
      effect: expect.objectContaining({ requesterAllowed: false }),
    }),
  )
  const execute = vi.spyOn(next, 'execute')
  next.tick()
  expect(execute).not.toHaveBeenCalled()
  expect(next.get(id).ended).toBeTruthy()
  expect(h.db.list('queue')).toHaveLength(0)
})
test('version changes requeue old assessments once, polling changes do not', () => {
  const h = host(),
    t = issue(),
    c = candidate(h, t)
  const same = settings(['alice'])
  same.github!.pollSeconds = 100
  h.engine.authorization.update(same)
  expect(h.engine.candidate(t.id)?.evalId).toBe(c.evalId)
  h.engine.authorization.update(settings([]))
  expect(h.engine.candidate(t.id)).toBeUndefined()
  h.engine.evaluateDue()
  expect(h.db.list('queue')).toHaveLength(0)
  expect(() =>
    h.engine.decide(t.id, {
      evalId: c.evalId,
      kind: 'accept',
      title: 'x',
      reason: 'x',
      scope: 'x',
    }),
  ).toThrow()
})
test('authorized follow-ups without mention still reach the original worker', () => {
  const h = host(),
    id = accept(h)
  const msg = commentTrigger(
    { id: 3, body: 'more', user: { login: 'ALICE' }, created_at: new Date().toISOString() },
    { number: 4, isPr: false },
    'conversation',
    'robot',
  )
  new Github(h, settings().github!, 'fixture').ingest(msg)
  expect(h.db.triggers.disposition(msg.id)?.fanout).toEqual([id])
})
test('local delivery stays local through a policy change, including pending requests', () => {
  const h = host(),
    t = local('work', 'a')
  candidate(h, t)
  const next = host(settings(['alice'], 'github'), h.db)
  const id = accept(next, t)
  expect(next.engine.authorization.canPublish(next.get(id), 'demo/repo')).toBe(false)
})
test('recheck after remote lookup prevents a push after revocation', async () => {
  const opts = settings(['alice'], 'github'),
    h = host(opts),
    id = accept(h)
  const hub = new Github(h, opts.github!, 'fixture')
  const git = vi
    .spyOn(ws, 'git')
    .mockImplementation(async (_, op) =>
      op === 'rev-parse' ? 'a'.repeat(40) : 'https://github.com/demo/repo.git',
    )
  vi.spyOn(hub, 'api').mockImplementation(async () => {
    h.engine.authorization.update(settings([], 'github'))
    return []
  })
  await expect(
    hub.publish({ id, path: 'dir', branch: 'b', base: 'base', target: 'main' }, 'ok'),
  ).rejects.toThrow(/授权/)
  expect(git.mock.calls.some(([, action]) => action === 'push')).toBe(false)
})
test('child processes do not inherit git routing or host tokens', () => {
  expect(
    childEnvironment({
      Path: 'keep',
      Git_Dir: 'x',
      GIT_WORK_TREE: 'x',
      GIT_CONFIG_COUNT: '3',
      GITHUB_TOKEN: 'x',
      SUPERAGENT_GITHUB_TOKEN: 'x',
    }),
  ).toEqual({ Path: 'keep' })
})

test('a mixed evaluation never upgrades an unaddressed issue into an instruction', () => {
  const h = host(),
    ordinary = issue('observe only')
  h.engine.receive(ordinary)
  const direct = commentTrigger(
    {
      id: 2,
      user: { login: 'Alice' },
      body: '@robot fix a typo',
      created_at: new Date().toISOString(),
    },
    { number: 4, isPr: false },
    'conversation',
    'robot',
  )
  const c = candidate(h, direct)
  expect(c.triggers).toHaveLength(2)
  expect(h.engine.authorization.requests(c)).toEqual([direct])
  const id = accept(h, direct)
  expect(h.engine.authorization.goals(h.get(id))).toEqual([direct.text])
})
test('no policy setting can elevate observation to explicit or enable automatic execution', () => {
  const opts = settings()
  expect(config.safeParse({ ...opts, evaluation: 'auto' }).success).toBe(false)
  expect(
    config.safeParse({
      ...opts,
      github: { ...opts.github, admission: { issues: { listedUnaddressed: 'explicit' } } },
    }).success,
  ).toBe(false)
  for (const option of [
    { ...opts, evaluation: 'off' as const },
    {
      ...opts,
      github: { ...opts.github!, admission: { issues: { listedUnaddressed: 'ignore' as const } } },
    },
  ]) {
    expect(candidate(host(option), issue('ordinary'))).toBeUndefined()
    expect(candidate(host(option)).strength).toBe('explicit')
  }
})
test('failed policy writes roll back effects, queue and in-memory policy', () => {
  const h = host(),
    id = accept(h),
    auth = h.engine.authorization,
    v = auth.policy.version
  h.db.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON records WHEN NEW.bucket='authorization' BEGIN SELECT RAISE(ABORT,'injected'); END",
  )
  expect(() => auth.update(settings([]))).toThrow('injected')
  expect(auth.policy.version).toBe(v)
  expect(h.get(id).inputs).toHaveLength(0)
  expect(h.current(h.db.list<Job>('queue')[0])?.id).toBe(id)
})
test('live revocation interrupts the worker and rejects approvals', () => {
  const h = host(),
    id = accept(h),
    job = h.db.list<Job>('queue')[0]
  h.engine.assignmentStarted(id, job.ref)
  h.active.set(id, { ref: job.ref, thread: 'a', turn: 'b', children: new Set() })
  h.server.call = vi.fn().mockResolvedValue({})
  h.server.cancelApprovals = vi.fn()
  h.engine.authorization.update(settings([]))
  h.tick()
  expect(h.server.cancelApprovals).toHaveBeenCalledWith('a')
  expect(h.server.call).toHaveBeenCalledWith('turn/interrupt', { threadId: 'a', turnId: 'b' })
  expect(h.get(id).ended?.outcome).toBe('stopped')
})
test('revocation after push prevents PR creation', async () => {
  const opts = settings(['alice'], 'github'),
    h = host(opts),
    id = accept(h)
  const hub = new Github(h, opts.github!, 'fixture')
  vi.spyOn(ws, 'git').mockImplementation(async (_, op) => {
    if (op === 'rev-parse') return 'a'.repeat(40)
    if (op === 'push') h.engine.authorization.update(settings([], 'github'))
    return 'https://github.com/demo/repo.git'
  })
  const api = vi.spyOn(hub, 'api').mockResolvedValue([])
  await expect(
    hub.publish({ id, path: 'dir', branch: 'b', base: 'base', target: 'main' }, 'ok'),
  ).rejects.toThrow(/授权/)
  expect(api).toHaveBeenCalledTimes(1)
})
test('legacy ambiguous mandates are stopped, legacy local tickets do not gain publication', () => {
  const h = host(),
    id = accept(h),
    localId = accept(h, local('demo', 'legacy'))
  const t = h.get(id)
  t.mandate.basis = { via: 'listed' }
  h.db.tickets.save(t)
  h.db.triggers.save(issue('ordinary'))
  h.db.remove('authorization', 'current')
  const next = host(settings(['alice'], 'github'), h.db)
  expect(next.get(id).ended?.outcome).toBe('stopped')
  expect(next.get(localId).ended).toBeUndefined()
  expect(next.engine.authorization.canPublish(next.get(localId))).toBe(false)
})

import { continuation } from '../src/handoff.ts'
import { mail, relayId } from '../src/inbox.ts'

function reviewBatch() {
  const opts = settings(['alice', 'bob'])
  const h = host(opts)
  const id = accept(h, local('local task', 'a'))
  const job = h.db.list<Job>('queue').find((j) => j.id === id)!
  h.db.remove('queue', job.key)
  h.engine.assignmentStarted(id, job.ref)
  h.engine.bindThread(id, { source: 'github', id: '4' }, true)
  const github = new Github(h, opts.github!, 'fixture')
  const reviews = ['alice', 'bob'].map((login, i) => {
    const msg = commentTrigger(
      {
        id: 3 + i,
        body: 'private-' + login,
        user: { login },
        created_at: new Date().toISOString(),
      },
      { number: 4, isPr: true },
      'conversation',
      'robot',
    )
    github.ingest(msg)
    return msg
  })
  h.db.set('handoff', id, { ref: job.ref })
  return { h, job, id, reviews }
}

test.each([true, false])(
  'L: revocation filters pending notices and continuation on restart, previously read=%s',
  (read) => {
    const { h, job, id, reviews } = reviewBatch()
    const ids = h.get(id).undelivered
    const token = h.delivery.begin(id, job.ref, 'thread', ids, 'start')
    if (read) h.delivery.confirm('thread', token, true)
    const next = host(settings(['bob']), h.db)
    const projection = JSON.stringify(next.inputs(next.get(id), ids))
    expect(projection).not.toContain('private-alice')
    expect(projection).toContain('private-bob')
    if (!read) next.delivery.confirm('thread', token, true)
    const t = next.get(id)
    expect(
      t.inputs.find((i) => i.kind === 'trigger' && i.triggerId === reviews[0].id),
    ).toMatchObject({ readAt: read ? expect.any(String) : null })
    const recent = continuation(next.db, t, job, next.engine.authorization)!.recent
    expect(recent.map((i) => i.text)).toEqual(['private-bob'])
    expect(next.db.effects.pending('relay', 'followup:' + reviews[0].id)).toBe(false)
    expect(JSON.stringify(mail(next.db))).not.toContain('private-alice')
    expect(JSON.stringify(mail(next.db))).toContain('private-bob')
    expect(next.db.triggers.get(reviews[0].id)?.text).toContain('private-alice')
    next.engine.authorization.update(settings(['alice', 'bob']))
    expect(JSON.stringify(next.inputs(next.get(id), ids))).not.toContain('private-alice')
  },
)

// Upstream tests/delivery.spec.ts: cancellation while loading history.
test('revocation while reconciling a relay skips injection and unblocks the next notice', async () => {
  const { h } = reviewBatch()
  const db = h.db
  const first = mail(db)[0]
  db.set('session', 'main', 'main')
  h.threads.set('main', 'main')
  db.set('sending', relayId(first), { thread: 'main', batch: 'batch' })
  const injected: string[] = []
  h.server.call = async (method, args) => {
    if (method === 'thread/read') {
      h.engine.authorization.update(settings(['bob']))
      return { thread: { id: 'main', turns: [] } }
    }
    injected.push(JSON.stringify(args))
  }
  db.effects.start()
  await db.effects.idle('relay')
  expect(injected).toHaveLength(1)
  expect(injected[0]).toContain('private-bob')
  expect(db.get('sending', relayId(first))).toBeTruthy()
  expect(mail(db)).toHaveLength(0)
})
