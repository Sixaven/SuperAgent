// Read-only alignment probes adapted from cbd54f1. All state lives in memory.
// Output records observations, not contracts that preserve current defects.
import { EventEmitter } from 'node:events'
import { Host } from '../src/host.ts'
import { Store } from '../src/store.ts'
import { Github, config } from '../src/github.ts'
import { issueTrigger, commentTrigger } from '../src/sources/github-trigger.ts'
import { local } from '../src/engine.ts'
import { command } from '../src/console.ts'
import { RoutingContext } from '../src/context.ts'
import { wordCount } from '../src/infra/text.ts'

const db = new Store(':memory:')
const host = (allowed = ['alice']) =>
  new Host(
    db,
    'fixture',
    'fixture',
    config.parse({
      github: { repository: 'demo/repo', account: 'robot', allowed, observeIssues: true },
    }),
    Object.assign(new EventEmitter(), { handlers: new Map() }),
  )
const h = host()
const hub = new Github(
  h,
  config.parse({
    github: { repository: 'demo/repo', account: 'robot', allowed: ['alice'], observeIssues: true },
  }).github,
  'unused',
)
const issue = {
  number: 7,
  title: 'Please improve the documentation',
  body: '',
  html_url: 'https://example.invalid/issues/7',
  user: { login: 'alice' },
  created_at: new Date().toISOString(),
}
const accept = (engine, trigger) => {
  engine.receive(trigger)
  engine.evaluateDue()
  const c = engine.candidate(trigger.id)
  return engine.decide(trigger.id, {
    evalId: c.evalId,
    kind: 'accept',
    title: trigger.text,
    scope: 'fixture',
    reason: 'fixture',
  }).ticketId
}
try {
  const first = issueTrigger(issue, 'robot')
  hub.ingest(first)
  h.engine.evaluateDue()
  console.log('A', {
    addressed: first.addressed ?? null,
    strength: h.engine.candidate(first.id)?.strength,
  })
  const explicit = issueTrigger({ ...issue, number: 8, body: '@robot implement' }, 'robot')
  const oldId = accept(h.engine, explicit)
  const oldJob = db.list('queue').find((j) => j.id === oldId)
  const after = host([])
  console.log('B', { stillRunnable: !!after.current(oldJob) })
  h.engine.authorization.update(
    config.parse({
      github: {
        repository: 'demo/repo',
        account: 'robot',
        allowed: ['alice'],
        observeIssues: true,
      },
    }),
  )
  const id = accept(
    h.engine,
    issueTrigger({ ...issue, body: '@robot implement', number: 9 }, 'robot'),
  )
  const requests = []
  hub.api = async (path) => {
    requests.push(path)
    if (path.startsWith('/issues/9/comments?'))
      return [{ id: 21, user: issue.user, created_at: new Date().toISOString(), body: 'follow up' }]
    return []
  }
  await hub.round()
  const input = h.get(id).inputs.find((i) => i.kind === 'trigger')
  const r = db.triggers.get(input.triggerId)
  console.log('C', {
    request: requests.find((p) => p.startsWith('/issues/9/comments?'))?.split('?')[0],
    originPr: first.meta.isPr,
    commentPr: r.meta.isPr,
  })
  const pr = commentTrigger(
    { id: 31, user: issue.user, body: '@robot review', created_at: issue.created_at },
    { number: 10, isPr: true },
    'inline',
    'robot',
  )
  const prId = accept(h.engine, pr)
  h.github=hub
  hub.api=async()=>({state:'open',user:issue.user,head:{sha:'abc',ref:'topic'},html_url:'https://example.invalid/pull/10'})
  await command(h,'/claim '+prId+' 10')
  h.engine.assignmentStarted(prId,h.get(prId).assignments[0].id)
  h.engine.report(prId,{state:'ready',summary:'done'})
  h.engine.threadClosed({ source: 'github', id: '10' }, 'merged', new Date().toISOString())
  console.log('D', {
    prFollows: h.get(prId).follows ?? [],
    afterMerge: h.get(prId).ended?.outcome ?? 'open',
  })
  const target = accept(h.engine, local('initial', 'source'))
  const watcher = accept(h.engine, local('watcher', 'watcher'))
  h.engine.followForContext(watcher, { source: 'local', id: 'source' })
  await command(h, '/tell ' + target + ' supplement')
  const text = '教材覆盖。'.repeat(110)
  h.engine.report(target, { state: 'waiting', summary: text })
  const ctx = new RoutingContext(db)
  let accepted = true
  try {
    ctx.stage(target, text)
  } catch {
    accepted = false
  }
  console.log('E', {
    watcherInputs: h.get(watcher).inputs.length,
    upstreamWords: wordCount(text),
    quoteAccepted: accepted,
  })
  const msg = local('stop ' + target, 'new-local-thread')
  h.engine.receive(msg)
  h.engine.evaluateDue()
  console.log('F', {
    namedTicketVisible: h.engine.candidate(msg.id).tickets.some((t) => t.id === target),
  })
} finally {
  db.db.close()
}
