import { registerHooks } from 'node:module'
// Read-only regression observations for a93e63d. Do not make a defect the expected assertion.
// SQLite is in memory. Probe O also stubs workspace preparation and cleanup.
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Host } from '../src/host.ts'
import { Store } from '../src/store.ts'
import { Server } from '../src/codex.ts'
import { local } from '../src/engine.ts'
import { mail, link } from '../src/inbox.ts'
import { applyBatch } from '../src/routing.ts'
import { Delegation } from '../src/delegate.ts'
import { continuation } from '../src/handoff.ts'
import { commentTrigger } from '../src/sources/github-trigger.ts'
import { Github, config } from '../src/github.ts'
function fixture(options) {
  const db = new Store(':memory:')
  const server = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    approvals: new Map(),
    init: async () => {},
    open: async () => 'main-thread',
    run: Server.prototype.run,
    input: Server.prototype.input,
    call: async (method) => {
      if (method === 'turn/start') return { turn: { id: 'turn-1' } }
      throw Error(method)
    },
  })
  const h = new Host(db, 'demo', 'demo', options, server)
  const e = h.engine
  function accept(key) {
    e.receive(local(key, key))
    const id = e.decide(key, { kind: 'accept', title: key, scope: key, reason: 'request' }).ticketId
    const job = db.list('queue').find((j) => j.id === id)
    db.remove('queue', job.key)
    e.assignmentStarted(id, job.ref)
    return job
  }
  const close = async () => {
    await db.effects.drain()
    db.db.close()
  }
  return { h, db, e, server, accept, close }
}
{
  const { h, db, e, accept, close } = fixture()
  const { id } = accept('a')
  e.receive(local('stop ' + id, 'stop', 'a'))
  e.receive(local('other', 'other'))
  e.evaluateDue()
  const stop = { kind: 'stop', trigger_id: 'stop', ticket_id: id, reason: 'requested' }
  const result = applyBatch(e, [e.candidate('other')], [stop], db, () => {})
  const observed = {
    candidate: !!e.candidate('stop'),
    relay: mail(db).some((x) => x.id === 'followup:stop'),
    route: result.results[0].ok,
    ended: !!h.get(id).ended,
  }
  console.log(
    'G',
    observed,
    'direct Engine decision',
    observed.ended ? 'already stopped' : e.decide('stop', { kind: 'stop', ticketId: id, reason: 'requested' }).kind,
  )
  await close()
}
{
  const { h, db, server, close } = fixture()
  h.submit('first', 'first')
  await flush()
  const route = server.handlers.get('main-thread')
  await route(
    'orchestrator_route_batch',
    { decisions: [{ trigger_id: 'first', kind: 'ignore', reason: 'not work' }] },
    'turn-1',
  )
  h.submit('second', 'second')
  const NativeDate = Date
  const future = Date.now() + 600000
  try {
    globalThis.Date = class Clock extends NativeDate {
      constructor(...args) {
        super(...(args.length ? args : [future]))
      }
      static now() {
        return future
      }
    }
    h.tick()
    await flush()
    console.log('H', {
      busy: h.busy.has('main'),
      assessing: !!h.assessing,
      inflight: db.list('inflight').map((j) => j.id),
      waiting: db.list('queue').map((j) => j.id),
    })
  } finally {
    globalThis.Date = NativeDate
  }
  server.emit('event', 'turn/completed', {
    threadId: 'main-thread',
    turn: { id: 'turn-1', status: 'completed' },
  })
  await flush()
  console.log('H after completion', { busy: h.busy.has('main') })
  await close()
}
for (const early of [true, false]) {
  const { server, db, close } = fixture()
  server.open = async () => 'child'
  server.call = async () => {
    const emit = () => {
      server.emit('event', 'item/completed', {
        threadId: 'child',
        turnId: 'new',
        item: { type: 'agentMessage', text: 'verified' },
      })
      server.emit('event', 'turn/completed', {
        threadId: 'child',
        turn: { id: 'new', status: 'completed' },
      })
    }
    if (early) emit()
    else setImmediate(emit)
    return { turn: { id: 'new' } }
  }
  const d = new Delegation(server, db, 'a', { thread: 'p', children: new Set() }, 'demo', 'audit')
  const [result] = JSON.parse(await d.launch(['inspect']))
  console.log('I', { early, state: result.state, result: result.result })
  await close()
}
{
  const { h, e, accept, db, close } = fixture()
  const a = accept('a').id,
    b = accept('b').id
  link(db, b, a)
  for (const suffix of ['one', 'two'])
    e.report(a, { state: 'waiting', summary: 'x'.repeat(600) + suffix })
  console.log('J', {
    reports: mail(db).length,
    notes: h.get(b).inputs.filter((x) => x.kind === 'note').length,
  })
  await close()
}

{
  const { db, h, e, accept, close } = fixture()
  const job = accept('a')
  e.report(job.id, { state: 'waiting', summary: 'idle' })
  e.receive(local('more', 'more', 'a'))
  h.execute = async (j) => {
    j.phase = 'opening'
    throw Error('offline')
  }
  h.tick()
  await flush()
  await h.init()
  console.log('K', {
    pending: h.get(job.id).undelivered.length,
    queued: db.list('queue').length,
    delivery: h.get(job.id).delivery,
  })
  e.assignmentInterrupted(job.id, job.ref)
  console.log(
    'K core reconciliation',
    db.list('queue').map((j) => j.kind),
  )
  await close()
}
{
  const opts = (allowed) =>
    config.parse({ github: { repository: 'demo/repo', account: 'robot', allowed } })
  const { h, e, db, accept, close } = fixture(opts(['alice']))
  const job = accept('a'),
    id = job.id
  e.bindThread(id, { source: 'github', id: '4' }, true)
  const text = 'synthetic-review'
  const m = commentTrigger(
    { id: 3, body: text, user: { login: 'alice' }, created_at: new Date().toISOString() },
    { number: 4, isPr: true },
    'conversation',
    'robot',
  )
  new Github(h, opts(['alice']).github, 'fake').ingest(m)
  const ids = h.get(id).undelivered
  e.authorization.update(opts([]))
  const sent = h.inputs(h.get(id), ids)
  h.delivery.confirm('thread', h.delivery.begin(id, job.ref, 'thread', ids, 'start'), true)
  db.set('handoff', id, { ref: job.ref })
  const has = (x) => JSON.stringify(x).includes(text)
  console.log('L', {
    authorized: e.authorization.accepts(m),
    normal: has(sent),
    recent: has(continuation(db, h.get(id), job, e.authorization).recent),
    inbox: has(mail(db)),
  })
  await close()
}
{
  const { h, e, db, accept, close } = fixture()
  e.receive(local('oldest', 'oldest'))
  e.decide('oldest', { kind: 'accept', title: 'oldest', scope: 'test', reason: 'request' })
  const workers = ['a', 'b', 'c'].map((k) => accept(k).id)
  const counts = { launch: 0, delivery: 0 }
  h.execute = async (job) => {
    counts[job.kind]++
    const ids = h.get(job.id).undelivered
    e.inputsDelivered(job.id, job.ref, ids)
    e.inputsRead(job.id, ids)
  }
  for (let i = 0; i < 15; i++) {
    for (const id of workers) e.note(id, 'note ' + i)
    h.tick()
    await flush()
  }
  console.log(
    'M',
    counts,
    'waiting',
    db.list('queue').map((j) => j.kind),
  )
  await close()
}
{
  const { h, e, server, db, close } = fixture()
  e.receive(local('request', 'input'))
  e.evaluateDue()
  const [job] = db.list('queue')
  db.remove('queue', job.key)
  db.set('inflight', job.key, job)
  const seen = []
  server.run = async (thread, prompt, started, options) => {
    started('t')
    seen.push({ thread, prompt, clientId: options.clientUserMessageId })
    return 'completed'
  }
  // End the mock turn without a decision and leave only the durable inflight record.
  await h.assess(job).catch(() => {})
  const next = new Host(db, 'demo', 'demo', undefined, server)
  await next.init()
  const [retry] = db.list('queue')
  if(retry) await next.assess(retry).catch(() => {})
  console.log('N', {
    sameEval: job.ref === retry?.ref,
    sameThread: seen[0].thread === seen[1]?.thread,
    samePrompt: seen[0].prompt === seen[1]?.prompt,
    ids: seen.map((s) => s.clientId),
  })
  await close()
}
// Load the actual Host with a fake worktree port for this in-memory execution.
// No files, subprocesses, or Git operations are required.
{
  const url = new URL('../src/host.ts?audit', import.meta.url)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url.href && specifier === './workspace.ts') {
        const mock =
          'export const prepare=async()=>({path:"unused"});export function git(){throw Error("no git")};export const merge=git'
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) }
      }
      return next(specifier, context)
    },
  })
  const { Host: AuditHost } = await import(url.href)
  hooks.deregister()
  const db = new Store(':memory:')
  const server = Object.assign(new EventEmitter(), {
    open: async (_, tools, write) => (write ? 'worker' : 'child'),
    handlers: new Map(),
  })
  const h = new AuditHost(db, 'fixture', 'fixture', undefined, server)
  h.drain = async () => {}
  h.engine.receive(local('make a change', 'origin-trigger-id'))
  const id = h.engine.decide('origin-trigger-id', {
    kind: 'accept',
    title: 'test',
    scope: 'test scope',
    reason: 'explicit',
  }).ticketId
  const [job] = db.list('queue')
  db.remove('queue', job.key)
  let before
  server.run = async (thread, prompt, start) => {
    start('t')
    if (thread === 'child') {
      server.emit('event', 'item/completed', {
        threadId: thread,
        turnId: 't',
        item: { type: 'agentMessage', text: 'verified' },
      })
      return 'completed'
    }
    console.log('O context', {
      ticketId: prompt.includes(id),
      triggerId: prompt.includes('origin-trigger-id'),
    })
    const tool = (name, args) => server.handlers.get(thread)('orchestrator_' + name, args, 't')
    await tool('handoff', {
      completed: 'checked',
      evidence: 'evidence',
      next: 'wait',
      human_action: 'A or B?',
      question_for_trigger_id: '',
    })
    before = h.get(id).attention?.question
    await tool('background', { tasks: ['inspect'] })
    await tool('report', { state: 'waiting', summary: 'waiting' })
    return 'completed'
  }
  await h.execute(job)
  console.log('O wake', {
    before,
    after: h.get(id).attention?.question,
    snapshot: db.get('handoff', id).human_action,
    queued: db.list('queue').map((j) => j.kind),
  })
  await db.effects.drain()
  db.db.close()
}
{
  const { h, db, server, close, accept, e } = fixture()
  const { id } = accept('a')
  e.report(id, { state:'waiting', summary:'handoff' })
  db.set('session', id, 'gone')
  const resumes = []
  server.open = async (_cwd, _tools, _write, previous) => {
    resumes.push(previous)
    if (previous) throw Error('thread not found')
    return 'new'
  }
  for (let i = 0; i < 2; i++) await h.session(id, 'demo', true).catch(() => {})
  console.log('P', { resumes, stored: db.get('session', id) })
  await close()
}
{
  // Deliberately simulate a legacy/inconsistent store, not a normal transaction failure.
  const { h, db, e, close } = fixture()
  e.receive(local('task', 'task'))
  const id = e.decide('task', {
    kind: 'accept',
    title: 'task',
    scope: 'task',
    reason: 'explicit',
  }).ticketId
  db.remove('queue', db.list('queue')[0].key)
  await h.init()
  h.execute = async () => {}
  h.tick()
  console.log('Q', {
    assignment: h.get(id).assignments.at(-1).state,
    queued: db.list('queue').length,
    busy: h.busy.size,
  })
  await flush()
  await close()
}
