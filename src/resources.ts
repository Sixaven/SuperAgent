// Scoped resources adapted from DSH src/app/resources.ts at 8c32a9d.
import {
  reached,
  key,
  latestReport,
  threadKey,
  type Trigger,
  type TicketInput,
} from './core/index.ts'
import { tool } from './codex.ts'
import { preview } from './relay.ts'
import { linkedReport, readableNote } from './linked-report.ts'
import {
  ticketDetails,
  workerThreads,
  peers,
  assignmentLine,
  inputLine,
  batchLine,
  newestPage,
  ASSIGNMENTS,
  INPUTS,
} from './worker-card.ts'
import { AcknowledgementSchema } from './routing.ts'
import type { InboxEngine } from './inbox.ts'
import type { Store } from './store.ts'
const str = { type: 'string' }
export const workerRead = tool(
  'orchestrator_read',
  'Read own ticket/<id>, its assignment, assignments, inputs, result, report/<id>, or transcript (ticket messages only), reached trigger/<id>, subscribed thread/<key> and offered linked/<version>. Pages start at 1. Data only.',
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
  if (!t || t.ended || !engine.authorization.permits(t)) throw Error('未授权')
  if (name === ack.name && typeof d.trigger_id === 'string') {
    const message = db.triggers.get(d.trigger_id)
    if (!message || !engine.authorization.accepts(message)) throw Error('未授权')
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
    const path = d.path
    const page = d.page
    const text = (value?: string) => {
      if (value === undefined) throw Error('资源不可用')
      const offset = (page - 1) * 4000
      return JSON.stringify({
        text: value.slice(offset, offset + 4000),
        more: value.length > offset + 4000,
      })
    }
    const list = <T>(items: T[], size: number, line: (item: T) => unknown) => {
      const part = newestPage(items, (page - 1) * size, size, line, path)
      return JSON.stringify({ ...part, more: !!part.next_offset })
    }
    const allowed = (trigger: Trigger) =>
      engine.authorization.accepts(trigger) &&
      (t.origin.triggerIds.includes(trigger.id) ||
        reached(t, trigger, (k) => db.threads.get(k)) ||
        trigger.threads.some((ref) => t.follows?.some((f) => f.thread === threadKey(ref))))
    if (path.startsWith('linked/')) return text(linkedReport(db, engine, id, path.slice(7)))
    if (path.startsWith('thread/')) {
      const ref = path.slice(7)
      if (workerThreads(db, t).some((i) => i.thread === ref)) {
        const items = db
          .list<Trigger>('trigger')
          .filter((m) => m.threads.some((r) => threadKey(r) === ref) && allowed(m))
        return list(items, INPUTS, batchLine)
      }
    }
    const match = /^triggers?\/(.+)$/.exec(path)
    const trigger = match && db.triggers.get(match[1])
    if (trigger && allowed(trigger)) return text(trigger.text)
    const ticketPath = 'ticket/' + id
    const [kind, target, section, part, ...rest] = path.split('/')
    if ((kind === 'ticket' || kind === 'tickets') && target === id && !rest.length) {
      const visible = (i: TicketInput) => {
        if (i.kind === 'note') return readableNote(db, engine, id, i.text)
        if (i.kind !== 'trigger' && i.kind !== 'resumed') return true
        const m = db.triggers.get(i.triggerId)
        return !!m && allowed(m)
      }
      const ticket = { ...t, inputs: t.inputs.filter(visible) }
      if (part === undefined) {
        if (section === undefined && page === 1)
          return JSON.stringify(
            ticketDetails(ticket, workerThreads(db, ticket), peers(db, engine, ticket), true),
          )
        if (section === 'assignment') return text(t.execution?.assignment ?? t.mandate.scope)
        if (section === 'result') return text(latestReport(t)?.summary ?? '')
        if (section === 'assignments')
          return list(t.assignments, ASSIGNMENTS, (a) => assignmentLine(ticket, a))
        if (section === 'inputs')
          return list(ticket.inputs, INPUTS, (i) => inputLine(ticket, i, true))
      }
      if (section === 'report' && part)
        return text(t.assignments.find((a) => a.id === part)?.report?.summary)
      const render = (input: TicketInput) => {
        if (input.kind === 'trigger')
          return JSON.stringify({
            trigger_id: input.triggerId,
            text: db.triggers.get(input.triggerId)!.text,
            context: input.context,
            note: input.note,
          })
        if (input.kind === 'reopen') return JSON.stringify({ kind: input.kind, at: input.at })
        return JSON.stringify(input)
      }
      if (section === 'input' && part) {
        const input = ticket.inputs.find((i) => i.id === part || key(i.id) === part)
        if (input) return text(render(input))
      }
      if ((section === 'transcript' && !part) || (section === 'message' && part)) {
        // Project only authorized ticket messages. A raw Codex rollout may contain
        // withdrawn user messages, subprocess output and private tool arguments.
        const rows = [
          ...ticket.origin.triggerIds.flatMap((triggerId) => {
            const m = db.triggers.get(triggerId)
            return m && allowed(m)
              ? [{ at: m.at, kind: 'origin', body: m.text, id: key('origin', triggerId) }]
              : []
          }),
          ...ticket.inputs.map((i) => ({
            at: i.at,
            kind: i.kind,
            body: render(i),
            id: key('input', i.id),
          })),
          ...ticket.assignments.flatMap((a) =>
            a.report
              ? [
                  {
                    at: a.report.at,
                    kind: 'report',
                    body: a.report.summary,
                    id: key('report', a.id, a.report.summary),
                  },
                ]
              : [],
          ),
        ].sort((a, b) => a.at.localeCompare(b.at))
        if (section === 'message') return text(rows.find((r) => r.id === part)?.body)
        return list(rows, INPUTS, (r) => ({
          kind: r.kind,
          at: r.at,
          preview: preview(r.body),
          read: ticketPath + '/message/' + r.id,
        }))
      }
    }
  }
  throw Error('资源不可用')
}
