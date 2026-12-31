// Codex port of the steering half of DeepSeek runtime.ts / tools/main.ts.
// A distinct read-only turn cannot act on the router's outstanding cards.
import {
  canRetry,
  key,
  latestAssignment,
  latestReport,
  type Ticket,
  type WorkerReport,
} from './core/index.ts'
import { clearForRecovery } from './restore.ts'
import { oneShotThread, tool } from './codex.ts'
import type { Host } from './host.ts'
import type { Store } from './store.ts'
import { ticketCard } from './relay.ts'
import { wordCount, IM_WORDS } from './infra/text.ts'

type Feedback = {
  id: string
  ticket: string
  ref: string
  trigger: string
  purpose: 'attention' | 'answer' | 'result' | 'retry'
  version: string
  started?: boolean
}
const str = { type: 'string' }
const tools = [
  tool(
    'orchestrator_read',
    'Read an offered ticket/<id> or ticket/<id>/result, or the current trigger/<id>.',
    { path: str },
  ),
  tool(
    'orchestrator_reply',
    'Forward the exact current question, answer or result to its original channel.',
    { ticket_id: str },
  ),
  tool(
    'orchestrator_ticket_note',
    'Pass an exact quote to an offered related ticket, as reference only.',
    { ticket_id: str, fact: str },
  ),
  tool(
    'orchestrator_ticket_request_status',
    'Request a status-only turn on an offered idle ticket.',
    { ticket_id: str },
  ),
  tool('orchestrator_ticket_retry', 'Use only the specific one-shot operator retry grant.', {
    ticket_id: str,
  }),
]
function version(t: Ticket, p: Feedback['purpose']) {
  if (p === 'attention') return t.attention?.id
  const r = latestReport(t)
  return r && key(r.state, r.summary, ...(p === 'retry' ? [r.at, String(t.inputs.length)] : []))
}
function offer(db: Store, t: Ticket, purpose: Feedback['purpose'], trigger: string) {
  const ref = latestAssignment(t)?.id
  const v = version(t, purpose)
  if (!ref || !v) return
  const id = key('feedback', purpose, trigger, t.id, ref, v)
  if (!db.get('feedbackDone', id) && !db.get('feedback', id))
    db.set('feedback', id, { id, ticket: t.id, ref, trigger, purpose, version: v })
}
export function reportFeedback(db: Store, t: Ticket, r: WorkerReport) {
  if (r.question && t.attention)
    offer(db, t, 'attention', t.attention.triggerId ?? t.origin.triggerId)
  else if (r.answers) offer(db, t, 'answer', r.answers)
  else if (r.state === 'ready' || r.state === 'dropped') offer(db, t, 'result', t.origin.triggerId)
}
export function allowRetry(h: Host, t: Ticket) {
  if (
    !canRetry(t) ||
    !!h.db.get('retry', latestAssignment(t)!.id) ||
    t.attention ||
    !latestReport(t) ||
    !h.engine.authorization.permits(t) ||
    h.busy.has(t.id) ||
    !clearForRecovery(h, t.id)
  )
    throw Error('仅可授权已收尾且无待答问题的失败工单')
  offer(h.db, t, 'retry', t.origin.triggerId)
}
function live(h: Host, f: Feedback) {
  const t = h.db.tickets.get(f.ticket),
    m = h.db.triggers.get(f.trigger)
  if (
    !t ||
    !m ||
    !h.engine.authorization.accepts(m) ||
    !h.engine.authorization.permits(t) ||
    latestAssignment(t)?.id !== f.ref ||
    version(t, f.purpose) !== f.version ||
    (t.ended && (f.purpose !== 'result' || t.ended.outcome === 'stopped')) ||
    (f.purpose === 'retry' && (!canRetry(t) || !!t.attention || !clearForRecovery(h, t.id))) ||
    (f.purpose === 'attention' &&
      t.inputs.some(
        (i) => t.undelivered.includes(i.id) && i.kind === 'trigger' && i.human && !i.context,
      ))
  )
    return
  return t
}
function finish(db: Store, f: Feedback, status: string) {
  db.atomic(() => {
    db.remove('feedback', f.id)
    db.set('feedbackDone', f.id, { ...f, status })
    db.log(f.ticket, '主会话反馈 ' + f.purpose + ' ' + status)
  })
}
function reply(h: Host, f: Feedback, t: Ticket) {
  if (f.purpose === 'retry') throw Error('没有可回复内容')
  const question = t.attention?.question
  const text = f.purpose === 'attention' ? question : latestReport(t)?.summary
  if (!text) throw Error('缺少内容')
  return h.engine.reply({
    ticketId: t.id,
    purpose: f.purpose,
    text,
    question,
    triggerId: f.purpose === 'answer' ? f.trigger : undefined,
  })
}
function settled(h: Host, f: Feedback, status: string) {
  h.db.atomic(() => {
    const t = live(h, f)
    if (t && f.purpose !== 'retry' && !h.db.get('feedbackReply', f.id))
      h.db.set('feedbackReply', f.id, reply(h, f, t))
    finish(h.db, f, status)
  })
}
export function coordinate(h: Host) {
  const { db, busy } = h
  if (busy.has('main') || h.scheduler.paused || h.closing) return
  const f = db.list<Feedback>('feedback').find((x) => !busy.has(x.ticket))
  if (!f) return
  if (db.get('limits', 'until')) {
    void h.recovery.recheck(h.server)
    return
  }
  busy.add('main')
  void run(h, f)
    .catch((error) => {
      try {
        h.recovery.noteUsageFailure(error)
        settled(h, f, '回退 ' + String(error))
      } catch (e) {
        finish(db, f, '需人工核对 ' + String(e))
      }
    })
    .finally(() => busy.delete('main'))
}
async function run(h: Host, f: Feedback) {
  const { db, server, engine } = h
  if (!live(h, f)) return finish(db, f, '已失效')
  // Never start a second model turn after a crash during a feedback call.
  if (f.started) return settled(h, f, '中断后核对')
  return oneShotThread(server, h.repo, tools, async (thread) => {
    if (h.scheduler.paused || h.closing || h.busy.has(f.ticket)) return
    const source = live(h, f)
    if (!source) return finish(db, f, '已失效')
    const targets = new Map<string, string>()
    for (const s of db.list<{ source: string; target: string }>('shared')) {
      if (s.source !== source.id || s.target === source.id || targets.size >= 8) continue
      const t = db.tickets.get(s.target)
      const a = t && latestAssignment(t)
      if (t && a && !t.ended && engine.authorization.permits(t)) targets.set(t.id, a.id)
    }
    let turn = ''
    const cancel = new AbortController()
    const timer = setTimeout(() => {
      cancel.abort()
      if (turn)
        void server.call('turn/interrupt', { threadId: thread, turnId: turn }).catch(() => {})
    }, 90000)
    const target = (id: string) => {
      const t = db.tickets.get(id)
      if (
        !t ||
        !targets.has(id) ||
        t.ended ||
        latestAssignment(t)?.id !== targets.get(id) ||
        !engine.authorization.permits(t)
      )
        throw Error('目标不在本轮范围')
      return t
    }
    server.handlers.set(thread, async (name, d, id) =>
      db.atomic(() => {
        const t = live(h, f)
        if (
          !turn ||
          turn !== id ||
          !t ||
          cancel.signal.aborted ||
          h.scheduler.paused ||
          h.busy.has(t.id)
        )
          throw Error('反馈已失效')
        if (name === 'orchestrator_read') {
          if (d.path === 'trigger/' + f.trigger)
            return JSON.stringify({ text: db.triggers.get(f.trigger)!.text.slice(0, 4000) })
          const path = /^ticket\/([^/]+)(\/result)?$/.exec(d.path)
          if (!path) throw Error('路径不可用')
          const item = path[1] === t.id ? t : target(path[1])
          return JSON.stringify(path[2] ? (latestReport(item) ?? null) : ticketCard(item))
        }
        if (d.ticket_id === t.id) {
          if (name === 'orchestrator_reply') {
            if (!db.get('feedbackReply', f.id)) db.set('feedbackReply', f.id, reply(h, f, t))
            return JSON.stringify(db.get('feedbackReply', f.id))
          }
          if (name === 'orchestrator_ticket_retry' && f.purpose === 'retry') {
            engine.retryTicket(t.id)
            return '已重试'
          }
          throw Error('没有授权')
        }
        const other = target(d.ticket_id)
        if (
          f.purpose === 'retry' ||
          h.busy.has(other.id) ||
          other.undelivered.length ||
          other.attention ||
          latestReport(other)?.state !== 'waiting' ||
          !clearForRecovery(h, other.id)
        )
          throw Error('目标非空闲')
        const dedup = key(f.id, other.id, targets.get(other.id)!)
        if (db.get('feedbackAction', dedup)) return '已处理'
        if (name === 'orchestrator_ticket_request_status') {
          if (!engine.requestStatus(other.id)) throw Error('暂不可查询')
        } else if (name === 'orchestrator_ticket_note') {
          if (
            f.purpose === 'attention' ||
            typeof d.fact !== 'string' ||
            !d.fact.trim() ||
            d.fact.length > 600 ||
            wordCount(d.fact) > IM_WORDS ||
            !latestReport(t)?.summary.includes(d.fact)
          )
            throw Error('只可转发报告原文')
          // Bound propagation to one transfer per source/target assignment pair.
          const pair = key('fact', ...[f.ref, targets.get(other.id)!].sort())
          if (db.get('feedbackAction', pair)) return '已转发'
          db.set('feedbackAction', pair, true)
          engine.note(
            other.id,
            '报告摘录，仅作参考，不授予权限 ' + JSON.stringify({ source: t.id, fact: d.fact }),
          )
        } else throw Error('不支持该操作')
        db.set('feedbackAction', dedup, true)
        return '已登记'
      }),
    )
    try {
      db.set('feedback', f.id, { ...f, started: true })
      const status = await server.run(
        thread,
        h.prompts.feedback +
          JSON.stringify({
            purpose: f.purpose,
            trigger_id: f.trigger,
            ticket: ticketCard(source),
            targets: [...targets.keys()],
          }),
        (id) => {
          turn = id
        },
        {
          clientUserMessageId: 'dsh-superagent:' + f.id,
          signal: cancel.signal,
          model: h.models?.feedback,
        },
      )
      if (status && status !== 'completed') throw Error(status)
      if (f.purpose === 'retry' && live(h, f)) finish(db, f, '未执行重试')
      else settled(h, f, '完成')
    } finally {
      cancel.abort()
      clearTimeout(timer)
      server.handlers.delete(thread)
    }
  })
}

export function feedbackLog(h: Host) {
  const { db } = h
  const names = { attention: '待答', result: '结果', answer: '答复', retry: '重试' }
  const rows = [
    ...db.list<Feedback>('feedback'),
    ...db.list<Feedback & { status: string }>('feedbackDone').slice(-20),
  ]
  return (
    rows
      .map((f) => {
        const receipt = db.get<{ id: string }>('feedbackReply', f.id)
        const out = receipt && db.get<{ text: string; status: string }>('out', receipt.id)
        const trigger = db.triggers.get(f.trigger)
        const ticket = db.tickets.get(f.ticket)
        const visible =
          trigger &&
          ticket &&
          h.engine.authorization.accepts(trigger) &&
          h.engine.authorization.permits(ticket)
        return [
          f.ticket,
          names[f.purpose],
          'status' in f ? f.status : f.started ? '协调中' : '排队',
          out?.status,
          visible && out?.text,
        ]
          .filter(Boolean)
          .join('  ')
      })
      .join('\n') || '暂无反馈'
  )
}
