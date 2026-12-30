import { InboxEngine } from './inbox.ts'
import { type Trigger, type Policy } from './core/index.ts'
import { Store } from './store.ts'
export function build(db: Store, allowed: string[] = []) {
  const policy: Policy = {
    paused: false,
    version: 'local-1',
    evalTimeoutMs: 180000,
    admitsInferred: () => false,
    revalidate: (m) => m.actor.source === 'local' || allowed.includes(m.actor.id),
    gate: (t) =>
      t.human &&
      ((t.source === 'local' && t.actor.id === 'operator') ||
        (t.source === 'github' && allowed.includes(t.actor.id)))
        ? { admissible: true, strength: 'explicit', basis: { via: 'listed' } }
        : { admissible: false, reason: 'untrusted' },
  }
  return new InboxEngine(
    {
      repo: db,
      policy: () => policy,
      scope: {
        scope: (t) =>
          ['local', 'github'].includes(t.source)
            ? { listened: true, observed: false }
            : { listened: false, reason: 'unknown source' },
      },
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
      outbox: {
        send: (m) => {
          db.set('out', m.id, m)
          db.log(m.ticketId ?? '', m.text)
        },
        status: (id) => (db.get('out', id) ? 'sent' : undefined),
        withdraw: (id) => db.remove('out', id),
      },
      emit: (e) =>
        db.log('ticketId' in e.data ? e.data.ticketId : '', e.type + ' ' + JSON.stringify(e.data)),
    },
    db,
  )
}
export function local(text: string, id: string, thread = id): Trigger {
  if (!text.trim()) throw Error('请输入任务')
  return {
    id,
    source: 'local',
    actor: { source: 'local', id: 'operator' },
    addressed: 'direct',
    human: true,
    threads: [{ source: 'local', id: thread }],
    text,
    meta: {},
    at: new Date().toISOString(),
  }
}
