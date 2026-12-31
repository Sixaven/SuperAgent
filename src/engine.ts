import { Outbox } from './outbox.ts'
import { InboxEngine } from './inbox.ts'
import { type Trigger } from './core/index.ts'
import { Store } from './store.ts'
import { Authorization } from './authorization.ts'
import type { Configuration } from './github.ts'
export function build(db: Store, options: Configuration = { delivery: 'local' }) {
  db.resetEffects()
  const authorization = new Authorization(db, options)
  const engine = new InboxEngine(
    {
      repo: db,
      prepareTicket: (ticket, outcome) => {
        if (outcome.name || outcome.note)
          db.set('routing', ticket.id, { name: outcome.name, note: outcome.note })
        return ticket
      },
      policy: () => authorization.policy,
      scope: { scope: (input) => authorization.scope.scope(input) },
      assessor: {
        request: (c) => db.queue('assessment', c.triggers[0].id, c.evalId),
        release: (id) => {
          db.remove('queue', 'assessment:' + id)
          db.remove('retry', id)
          db.remove('rotated', id)
        },
      },
      executor: {
        start: (t, a) => db.queue('launch', t.id, a.id),
        deliver: (t, a) => db.queue('delivery', t.id, a.id),
        stop: (t, a) => {
          db.remove('retry', a.id)
          db.remove('rotated', a.id)
          db.remove('queue', 'delivery:' + a.id)
          db.remove('queue', 'launch:' + a.id)
          db.queue('stop', t.id, a.id)
        },
      },
      outbox: new Outbox(db),
      emit: (e) =>
        db.log('ticketId' in e.data ? e.data.ticketId : '', e.type + ' ' + JSON.stringify(e.data)),
    },
    db,
    authorization,
  )
  authorization.connect(engine)
  return engine
}
export function local(text: string, id: string, thread = id): Trigger {
  if (!text.trim()) throw Error('请输入任务')
  return {
    id,
    source: 'local',
    actor: { source: 'local', id: 'operator' },
    channel: { source: 'local', thread, address: {} },
    addressed: 'direct',
    human: true,
    threads: [{ source: 'local', id: thread }],
    text,
    meta: {},
    at: new Date().toISOString(),
  }
}
