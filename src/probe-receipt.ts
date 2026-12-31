// Real App Server, isolated CODEX_HOME, loopback transport with no external model calls.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { config } from './github.ts'
import { issueTrigger } from './sources/github-trigger.ts'
import { Host } from './host.ts'
import { local } from './engine.ts'
import { Store, type Job } from './store.ts'
import { Server } from './codex.ts'
const root = resolve('.local')
mkdirSync(root, { recursive: true })
const home = mkdtempSync(join(root, 'receipt-'))
process.env.CODEX_HOME = home
delete process.env.OPENAI_API_KEY
delete process.env.CODEX_API_KEY
let requests = 0
let scripted = false
const script: Array<{ name?: string; args?: object }> = []
const endpoint = createServer((req, res) => {
  if (req.method === 'POST' && req.url?.includes('/responses')) {
    req.resume()
    requests++
    if (script.length) {
      const action = script.shift()!
      const id = 'resp_' + requests
      const item = action.name
        ? {
            type: 'function_call',
            id: 'fc_' + requests,
            call_id: 'call_' + requests,
            name: action.name,
            arguments: JSON.stringify(action.args),
            status: 'completed',
          }
        : {
            type: 'message',
            role: 'assistant',
            id: 'msg_' + requests,
            status: 'completed',
            content: [{ type: 'output_text', text: 'done', annotations: [] }],
          }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const event of [
        { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id, status: 'completed', output: [item] } },
      ])
        res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
      res.end()
    } else if (scripted) res.writeHead(400).end()
    return
  }
  res.writeHead(404).end()
})
endpoint.listen(0, '127.0.0.1')
await once(endpoint, 'listening')
const address = endpoint.address()
assert(address && typeof address === 'object')
writeFileSync(
  join(home, 'config.toml'),
  [
    'model_provider = "fixture"',
    'model = "fixture"',
    '[model_providers.fixture]',
    'name = "fixture"',
    'base_url = "http://127.0.0.1:' + address.port + '/v1"',
    'wire_api = "responses"',
  ].join('\n'),
)
const server = new Server()
try {
  await server.init()
  for (const stage of ['start', 'request']) {
    requests = 0
    const threadId = await server.open(home, [], false)
    const clientId = 'dsh-superagent:receipt-probe'
    const events: string[] = []
    server.on('event', (method, p) => {
      if (p.threadId === threadId && method === 'turn/started') events.push(method)
      if (p.threadId === threadId && p.item?.type === 'userMessage' && p.item.clientId === clientId)
        events.push(method)
    })
    const { turn } = await server.call('turn/start', {
      threadId,
      clientUserMessageId: clientId,
      input: server.input('local receipt probe'),
    })
    events.push('start returned')
    if (stage === 'request') {
      for (let i = 0; !requests && i < 250; i++) await new Promise((ok) => setTimeout(ok, 20))
      assert(requests > 0)
    }
    for (let i = 0; i < 100; i++) {
      try {
        await server.call('turn/interrupt', { threadId, turnId: turn.id })
        break
      } catch (e) {
        if (i === 99 || !String(e).includes('no active turn')) throw e
      }
      await new Promise((ok) => setTimeout(ok, 5))
    }
    for (let i = 0; i < 40; i++) {
      const { thread } = await server.call('thread/read', { threadId, includeTurns: true })
      const prior = thread.turns.find((t: any) => t.id === turn.id)
      if (prior && prior.status !== 'inProgress') {
        const recorded = prior.items.some(
          (item: any) => item.type === 'userMessage' && item.clientId === clientId,
        )
        console.log(JSON.stringify({ stage, events, requests, status: prior.status, recorded }))
        assert.equal(prior.status, 'interrupted')
        assert(!events.includes('item/completed') || recorded)
        break
      }
      assert(i < 39, 'turn did not settle')
      await new Promise((ok) => setTimeout(ok, 100))
    }
  }
  // Drive the real App Server dynamic tool boundary using deterministic local responses.
  scripted = true
  const db = new Store(':memory:')
  const h = new Host(db, home, home, undefined, server)
  h.engine.receive(local('task', 'input'))
  const ticket = h.engine.decide('input', {
    kind: 'accept',
    title: 'fixture',
    scope: 'fixture',
    reason: 'test',
  }).ticketId!
  const job = db.list<Job>('queue')[0]
  db.remove('queue', job.key)
  h.engine.assignmentStarted(ticket, job.ref)
  h.engine.report(ticket, { state: 'progress', summary: 'checkpoint', question: 'A or B?' })
  script.push({ name: 'orchestrator_reply', args: { ticket_id: ticket } }, {})
  let replies = 0
  const reply = h.engine.reply.bind(h.engine)
  h.engine.reply = (message) => {
    if (server.handlers.size) replies++
    return reply(message)
  }
  h.tick()
  for (let n = 0; n < 300 && h.busy.size; n++) await new Promise((ok) => setTimeout(ok, 50))
  assert.equal(h.busy.size, 0)
  await db.effects.idle()
  const records = db.list<{ status: string }>('feedbackDone')
  assert.equal(records[0]?.status, '完成', JSON.stringify(records))
  assert.equal(replies, 1)
  assert.equal(db.list('out').length, 1)
  assert.equal(h.get(ticket).attention?.question, 'A or B?')
  const options = config.parse({
    rules: [{ id: 'fix', name: 'fix', enabled: true, instruction: 'fix existing issues' }],
    github: {
      repository: 'fixture/repo',
      account: 'robot',
      allowed: ['alice'],
      observeIssues: true,
    },
  })
  h.engine.authorization.update(options)
  const trigger = issueTrigger(
    {
      number: 4,
      title: 'issue',
      body: 'fix bug',
      created_at: new Date().toISOString(),
      user: { login: 'alice' },
      html_url: 'https://github.com/fixture/repo/issues/4',
    },
    'robot',
  )
  h.engine.receive(trigger)
  script.push(
    {
      name: 'orchestrator_eval_decide',
      args: {
        decision: 'accept',
        rule_assessments: [{ rule_id: 'fix', matched: true, reason: 'bug' }],
        direction: {
          implementation_requested: true,
          target_basis: 'specified',
          requires_design_decision: false,
          evidence: 'fix bug',
        },
        intent_evidence: 'fix bug',
        title: 'fix',
        scope: 'fix',
        reason: 'test',
      },
    },
    {},
  )
  h.tick()
  for (let n = 0; n < 300 && h.busy.size; n++) await new Promise((ok) => setTimeout(ok, 50))
  assert.equal(h.busy.size, 0)
  assert.equal(
    db.decisions.byThread('github:4').at(-1)?.audit?.would_accept,
    true,
    JSON.stringify(db.events()),
  )
  assert.equal(db.tickets.list().length, 1)
  console.log('Read-only assessment recorded would_accept without launching a worker.')
  await db.effects.drain()
  db.close()
  console.log('Feedback tool round trip passed with one local receipt.')
} finally {
  endpoint.closeAllConnections()
  endpoint.close()
  server.close()
}
