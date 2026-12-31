// Codex adaptation of src/app/delivery.ts (DeepSeek 8c32a9d).
import { createReadStream } from 'node:fs'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'
import { key, latestAssignment } from './core/index.ts'
import type { Host } from './host.ts'
import type { Server } from './codex.ts'
import type { Relay } from './relay.ts'
import { acknowledge, envelope, relayId, messageId } from './inbox.ts'

export type Receipt = {
  id: string
  thread: string
  ref: string
  ids: string[]
  mode: 'steer' | 'start'
  clientId: string
  accepted?: boolean
}

// Injected notices are raw response items. Codex 0.180 does not project them
// into turns. Read only this App Server thread, never search other sessions.
export async function persisted(path: string, thread: string, text: string) {
  if (!/^[a-f0-9-]{36}$/i.test(thread) || !basename(path).endsWith('-' + thread + '.jsonl'))
    throw Error('无法验证通知历史来源')
  const input = createReadStream(path, { encoding: 'utf8' })
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!line.includes(text.split('\n', 1)[0])) continue
      const entry = JSON.parse(line)
      const p = entry.payload
      if (
        entry.type === 'response_item' &&
        p?.type === 'message' &&
        p.role === 'user' &&
        p.content?.some((x: any) => x.type === 'input_text' && x.text === text)
      )
        return true
    }
    return false
  } finally {
    lines.close()
    input.destroy()
  }
}
export async function holds(server: Server, threadId: string, clientId: string, notice?: string) {
  const { thread } = await server.call('thread/read', { threadId, includeTurns: true })
  if (thread?.id !== threadId || !Array.isArray(thread.turns)) throw Error('无法确认线程历史')
  let incomplete = false
  for (const turn of thread.turns) {
    if ((turn.itemsView && turn.itemsView !== 'full') || turn.status === 'inProgress')
      incomplete = true
    if (!Array.isArray(turn.items)) throw Error('线程历史不完整')
    for (const item of turn.items)
      if (item.type === 'userMessage' && item.clientId === clientId) return true
  }
  if (incomplete) throw Error('线程历史尚未完整，保留投递记录')
  if (!notice) return false
  if (!thread.path) throw Error('缺少通知持久化记录')
  return persisted(thread.path, threadId, notice)
}

export class AgentDelivery {
  constructor(private h: Host) {
    const { db } = h
    db.effects.handle(
      'relay',
      async (payload, id) => {
        h.busy.add('main')
        try {
          const relay = { id, text: payload.text }
          if (db.get<Relay>('inbox', id)?.text !== relay.text) return
          const thread = await h.session('main', h.repo, false)
          const clientId = relayId(relay)
          const text = clientId + '\n' + envelope([relay])
          const previous = db.get<{ thread: string; batch?: string; format?: number }>(
            'sending',
            clientId,
          )
          const seen =
            previous?.thread === thread &&
            (await holds(
              h.server,
              thread,
              previous.batch ?? clientId,
              previous.batch ? undefined : clientId + '\n' + envelope([relay], !previous.format),
            ))
          if (db.get<Relay>('inbox', id)?.text !== relay.text) return
          if (h.threads.get('main') !== thread || h.closing) throw Error('主线程已替换或正在关闭')
          if (!seen) {
            db.set('sending', clientId, { thread, format: 2 })
            await h.server.call('thread/inject_items', {
              threadId: thread,
              items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
            })
          }
          db.atomic(() => {
            acknowledge(db, [relay])
            db.remove('sending', clientId)
            db.set('sent', clientId, thread)
          })
        } catch (e) {
          db.log('', '通知保留等待对账 ' + String(e))
          throw e
        } finally {
          h.busy.delete('main')
        }
      },
      {
        ordered: true,
        // A quarantined router has a tool version but no reusable thread.
        limit: () =>
          !h.closing &&
          !h.busy.has('main') &&
          (db.get('session', 'main') || db.get('routerTools', 'main'))
            ? 1
            : 0,
      },
    )
    // Upgrade pending inbox snapshots created before Effects was introduced.
    for (const r of db.list<Relay>('inbox'))
      if (!db.effects.pending('relay', r.id)) db.effects.enqueue('relay', r.id, { text: r.text })
  }
  // Like upstream Assessment.request, the Eval owns a stable key even without notices.
  // A confirmed model failure starting a later attempt gets a separate client ID.
  async recoverAssessment(job: import('./store.ts').Job) {
    const { db, engine, server } = this.h
    const prior = db.get<{ thread: string; clientId: string; turn?: string }>('assessing', job.ref)
    if (!prior) return false
    const live = () => engine.candidate(job.id)?.evalId === job.ref
    let absent = false
    let received = false
    let activeTurn: string | undefined
    try {
      const { thread } = await server.call('thread/read', {
        threadId: prior.thread,
        includeTurns: true,
      })
      if (thread?.id !== prior.thread || !Array.isArray(thread.turns)) throw Error('历史不完整')
      for (const t of thread.turns) {
        const found =
          Array.isArray(t.items) &&
          t.items.some((i: any) => i.type === 'userMessage' && i.clientId === prior.clientId)
        if (found) received = true
        if ((found || t.id === prior.turn) && t.status === 'inProgress') activeTurn = t.id
      }
      absent =
        !prior.turn &&
        !received &&
        thread.turns.every(
          (t: any) =>
            t.id &&
            ['completed', 'failed', 'interrupted'].includes(t.status) &&
            (!t.itemsView || t.itemsView === 'full') &&
            Array.isArray(t.items),
        )
    } catch (error) {
      db.log(job.id, '研判投递待核对 ' + String(error))
    }
    if (absent && live()) {
      db.atomic(() => {
        for (const r of db.list<Relay>('inbox')) {
          const id = relayId(r)
          if (db.get<{ batch: string }>('sending', id)?.batch === prior.clientId)
            db.remove('sending', id)
        }
        db.remove('assessing', job.ref)
      })
      return false
    }
    db.atomic(() => {
      if (received) {
        // The batch may have reached history before turn/start returned.
        for (const r of db.list<Relay>('inbox')) {
          const id = relayId(r)
          if (db.get<{ batch: string }>('sending', id)?.batch !== prior.clientId) continue
          acknowledge(db, [r])
          db.set('sent', id, prior.thread)
          db.remove('sending', id)
          db.effects.cancel('relay', r.id)
        }
      }
      if (db.get('session', 'main') === prior.thread) db.remove('session', 'main')
      if (live())
        engine.decide(job.id, {
          kind: 'unavailable',
          evalId: job.ref,
          reason: '研判已投递或历史不完整，请核对后使用 /reassess',
        })
      db.remove('inflight', job.key)
      db.remove('assessing', job.ref)
    })
    if (activeTurn)
      void server
        .call('turn/interrupt', { threadId: prior.thread, turnId: activeTurn })
        .catch(() => {})
    return true
  }
  prepareBatch(thread: string, ref: string, items: Relay[]) {
    const attempt = this.h.db.get<{ attempt: number }>('retry', ref)?.attempt ?? 0
    const batch = messageId(key('assessment', thread, ref, String(attempt), ...items.map(relayId)))
    this.h.db.atomic(() => {
      this.h.db.set('assessing', ref, { thread, clientId: batch })
      for (const item of items) this.h.db.set('sending', relayId(item), { thread, batch })
    })
    return batch
  }
  begin(id: string, ref: string, thread: string, ids: string[], mode: Receipt['mode']) {
    const clientId = messageId(key('input', thread, ref, ...ids))
    const receipt: Receipt = { id, thread, ref, ids, mode, clientId }
    this.h.db.set('sendingWorker', clientId, receipt)
    return clientId
  }
  confirm(thread: string, clientId: string, read: boolean) {
    const { db, engine } = this.h
    db.atomic(() => {
      const r = db.get<Receipt>('sendingWorker', clientId)
      if (!r || r.thread !== thread) return
      const t = db.tickets.get(r.id)
      if (t && !t.ended && latestAssignment(t)?.id === r.ref) {
        if (read) {
          engine.inputsDelivered(r.id, r.ref, r.ids)
          // A placeholder consumes the queue entry, never the person's message.
          const readable = r.ids.filter((id) => {
            const input = t.inputs.find((i) => i.id === id)
            if (input?.kind !== 'trigger' || !input.human) return true
            const trigger = db.triggers.get(input.triggerId)
            return !!trigger && engine.authorization.accepts(trigger)
          })
          engine.inputsRead(r.id, readable)
        }
      }
      if (read || !t || t.ended || latestAssignment(t)?.id !== r.ref)
        db.remove('sendingWorker', clientId)
      else db.set('sendingWorker', clientId, { ...r, accepted: true })
    })
  }
  pending(id: string, ref: string) {
    return this.h.db.list<Receipt>('sendingWorker').some((r) => r.id === id && r.ref === ref)
  }
  async reconcile(id: string, ref: string) {
    let replay = false
    const { db, server } = this.h
    for (const r of db.list<Receipt>('sendingWorker')) {
      if (r.id !== id) continue
      if (r.ref !== ref) {
        db.remove('sendingWorker', r.clientId)
        continue
      }
      const seen = await holds(server, r.thread, r.clientId)
      if (seen) this.confirm(r.thread, r.clientId, true)
      else {
        // A successful steer RPC is not proof that a model step claimed it.
        if (r.mode === 'start' && !r.accepted) replay = true
        db.remove('sendingWorker', r.clientId)
      }
    }
    return replay
  }
}
