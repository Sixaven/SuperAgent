import type { Authorization } from './authorization.ts'
import { z } from 'zod'
import { tool } from './codex.ts'
import { latestReport, type Ticket } from './core/index.ts'
import type { Store, Job } from './store.ts'
import type { Retry } from './recovery.ts'
import { RETRIED } from './transient.ts'
const str = { type: 'string' }
export const handoff = tool(
  'orchestrator_handoff',
  'Save a recovery checkpoint. Include completed work, evidence, next step and one concrete human decision if needed. Empty human_action clears the previous question. Use an empty trigger id for local questions.',
  { completed: str, evidence: str, next: str, human_action: str, question_for_trigger_id: str },
)
const text = z.string().trim().max(2000)
export const checkpoint = z.object({
  completed: text.min(1),
  evidence: text,
  next: text.min(1),
  human_action: text,
  question_for_trigger_id: text,
})
export type Snapshot = z.infer<typeof checkpoint> & { ref: string; at: string; turn: string }
export function continuation(db: Store, t: Ticket, j: Job, authorization: Authorization) {
  const retry = db.get<Retry>('retry', j.ref)
  const saved = db.get<Snapshot>('handoff', t.id)
  const previous = t.assignments.at(-2)
  const manual = j.kind === 'launch' && previous?.endedReason === 'retried'
  const restart = j.kind === 'launch' && previous?.endedReason === 'hostRestarted'
  if (!retry && !manual && !restart && !saved && !t.attention && !db.get('rebuilt', j.ref))
    return undefined
  const recent = t.inputs
    .flatMap((i) => {
      if (
        i.kind !== 'trigger' ||
        !i.readAt ||
        !i.human ||
        i.context ||
        db.triggers.disposition(i.triggerId)?.handbacks?.some((h) => h.ticketId === t.id)
      )
        return []
      const trigger = db.triggers.get(i.triggerId)
      if (!trigger || !authorization.accepts(trigger)) return []
      return [{ triggerId: i.triggerId, text: trigger.text.slice(0, 1500) }]
    })
    .slice(-5)
  return {
    instruction: manual
      ? RETRIED
      : '核对当前差异、提交和已完成的操作，从断点继续，禁止重复外部操作。',
    retry: retry?.mode,
    checkpoint: saved,
    question: t.attention?.question,
    previous: latestReport(t)?.summary.slice(0, 1800),
    recent,
    head: db.get('head', t.id),
  }
}
export function showCheckpoint(db: Store, t: Ticket) {
  const s = db.get<Snapshot>('handoff', t.id)
  return (
    [
      s?.at,
      s && '已完成  ' + s.completed,
      s && '验证  ' + s.evidence,
      s && '下一步  ' + s.next,
      t.attention && '待答复  ' + t.attention.question,
    ]
      .filter(Boolean)
      .join('\n') || '暂无交接记录'
  )
}
