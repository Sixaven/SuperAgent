// Codex adaptation of DeepSeek 8c32a9d src/executor/dsh.ts resume / resolveAgent.
import { latestAssignment, latestReport, waitsForPerson } from './core/index.ts'
import type { Host } from './host.ts'
import type { Publication } from './publication.ts'
import type { Job } from './store.ts'
import { ModelFailure, type Retry } from './recovery.ts'
import { transient } from './transient.ts'

// An unacknowledged turn or external operation must be reconciled on its
// original thread. Never discard evidence just to get a fresh executor.
export function clearForRecovery(h: Host, id: string) {
  const { db } = h
  const publication = db.get<Publication>('publication', id)
  return (
    !h.active.has(id) &&
    !db.get('unsettled', id) &&
    (!publication || publication.phase === 'bound') &&
    !db.list<{ id: string }>('sendingWorker').some((r) => r.id === id) &&
    !db.list<{ state: string }>('delegates:' + id).some((c) => c.state === 'running')
  )
}

// DSH resume: pending launches in acceptance order, settled workers via the
// original assignmentInterrupted path. An ambiguous delivery error is not
// proof that no turn started. Only an existing retry carries a retry budget.
export function restoreWorkers(h: Host) {
  const { db, engine } = h
  db.atomic(() => {
    const jobs = [...db.list<Job>('queue'), ...db.list<Job>('inflight')]
    for (const t of db.tickets.open().sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const a = latestAssignment(t)
      if (!a || a.state === 'ended' || !engine.authorization.permits(t) || h.busy.has(t.id))
        continue
      if (jobs.some((j) => j.id === t.id && j.ref === a.id)) continue
      if (a.state === 'running' && !t.undelivered.length) continue
      if (waitsForPerson(t) || t.attention) continue
      if (!clearForRecovery(h, t.id) || jobs.some((j) => j.id === t.id && j.kind !== 'stop')) {
        db.log(t.id, '缺少调度记录，仍有回执、会话或发布待核对')
        continue
      }
      if (a.state === 'pending') {
        if (db.get<{ ref: string }>('turn', t.id)?.ref === a.id) {
          db.log(t.id, '待启动工单已有轮次记录，请核对')
          continue
        }
        db.queue('launch', t.id, a.id)
        db.log(t.id, '恢复遗漏的启动任务')
        continue
      }
      const retry = db.get<Retry>('retry', a.id)
      if (retry?.id === t.id && retry.ref === a.id) {
        db.queue('delivery', t.id, a.id)
        db.log(t.id, '按原有退避预算恢复投递任务')
      } else if (
        !t.delivery &&
        a.report?.state === 'waiting' &&
        (!a.deliveredAt || a.deliveredAt < a.report.at)
      ) {
        engine.assignmentInterrupted(t.id, a.id)
        db.log(t.id, '按原版规则恢复等待中的追加投递')
      } else db.log(t.id, '待投输入缺少可安全恢复的记录，请核对')
    }
  })
}

// Reuse Recovery's persisted 15/30/60 second budget only before turn/start.
// Timeouts on a resume may have created an active session and require inspection.
export function scheduleRecovery(h: Host, job: Job, error: unknown) {
  if (job.phase !== 'opening') return h.recovery.schedule(job, error)
  if (!clearForRecovery(h, job.id)) return
  if (job.kind !== 'delivery' || !h.current(job)?.undelivered.length)
    return h.recovery.schedule(job, error)
  if (error instanceof Error && /timeout|timed out|ETIMEDOUT/i.test(error.message)) return
  const retryable =
    error instanceof Error &&
    (!(error instanceof ModelFailure) || (error.kind === 'other' && error.status === undefined)) &&
    (transient(error) ||
      /^(?:offline|App Server disconnected|The Session store is offline)$/i.test(error.message))
  const failure = retryable
    ? new ModelFailure({ message: error.message, codexErrorInfo: 'httpConnectionFailed' })
    : error
  return h.db.atomic(() => {
    const retry = h.recovery.schedule(job, failure)
    if (retry) h.engine.deliveryFailed(job.id, job.ref, String(error))
    return retry
  })
}

export function threadMissing(error: unknown, thread: string) {
  if (!(error instanceof Error)) return false
  return (
    error.message === 'thread not found' ||
    error.message === 'thread not found: ' + thread ||
    error.message === 'no rollout found for thread id ' + thread
  )
}

export function canReplace(h: Host, id: string, thread: string, ref?: string) {
  const { db } = h
  if (h.closing || h.threads.has(id) || db.get('session', id) !== thread) return false
  if (id === 'main') {
    return (
      !h.assessing &&
      !['sending', 'assessing'].some((bucket) =>
        db.list<{ thread: string }>(bucket).some((r) => r.thread === thread),
      )
    )
  }
  const ticket = db.tickets.get(id)
  if (
    !ticket ||
    ticket.ended ||
    !ref ||
    latestAssignment(ticket)?.id !== ref ||
    !h.engine.authorization.permits(ticket) ||
    db.list<Job>('inflight').some((j) => j.id === id && (j.ref !== ref || j.phase !== 'opening')) ||
    !clearForRecovery(h, id)
  )
    return false
  const report = latestReport(ticket)
  return (
    db.get<{ ref: string }>('handoff', id)?.ref === ref || (!!report && report.state !== 'progress')
  )
}
