// Scoped resources adapted from DSH src/app/resources.ts at 8c32a9d.
import { reached } from './core/index.ts'
import { tool } from './codex.ts'
import { ticketCard } from './relay.ts'
import { AcknowledgementSchema } from './routing.ts'
import type { InboxEngine } from './inbox.ts'
import type { Store } from './store.ts'
const str = { type: 'string' }
export const workerRead = tool(
  'orchestrator_read',
  'Read own ticket/<id> or reached trigger/<id> text. Pages start at 1.',
  { path: str, page: { type: 'integer', minimum: 1 } },
)
export const ack = tool(
  'orchestrator_ack',
  'Acknowledge a human follow-up only when taking it on. Local receipt only, <=100 words.',
  { trigger_id: str, text: str },
)
export const unrelated = tool(
  'orchestrator_thread_unrelated',
  'Drop unrelated secondary thread and hand back pending requests.',
  { thread: str, reason: str },
)
export function workerResource(
  db: Store,
  engine: InboxEngine,
  id: string,
  name: string,
  d: Record<string, unknown>,
) {
  const t = db.tickets.get(id)
  if (!t || !engine.authorization.permits(t)) throw Error('未授权')
  if (name === ack.name && typeof d.trigger_id === 'string') {
    return JSON.stringify(
      engine.reply({
        purpose: 'acknowledgement',
        ticketId: id,
        triggerId: d.trigger_id,
        text: AcknowledgementSchema.parse(d.text),
      }),
    )
  }
  if (
    name === unrelated.name &&
    typeof d.thread === 'string' &&
    typeof d.reason === 'string' &&
    d.reason.trim() &&
    d.reason.length <= 500
  ) {
    engine.markUnrelated(id, d.thread, d.reason.trim())
    return 'OK'
  }
  if (
    name === workerRead.name &&
    typeof d.path === 'string' &&
    typeof d.page === 'number' &&
    Number.isSafeInteger(d.page) &&
    d.page >= 1
  ) {
    if ((d.path === 'ticket/' + id || d.path === 'tickets/' + id) && d.page === 1)
      return JSON.stringify(ticketCard(t))
    const match = /^triggers?\/([^/]+)$/.exec(d.path)
    const trigger = match && db.triggers.get(match[1])
    if (
      trigger &&
      reached(t, trigger, (k) => db.threads.get(k)) &&
      engine.authorization.accepts(trigger)
    ) {
      const start = (d.page - 1) * 4000
      return JSON.stringify({
        text: trigger.text.slice(start, start + 4000),
        more: trigger.text.length > start + 4000,
      })
    }
  }
  throw Error('资源不可用')
}
