import { wordCount, IM_WORDS } from './infra/text.ts'
import { latestReport, threadKey, type Engine, type Ticket } from './core/index.ts'
import { tool } from './codex.ts'
import { reportRelay } from './relay.ts'
import type { Store } from './store.ts'

const str = { type: 'string' }
export const read = tool(
  'orchestrator_read',
  'Read the full worker report of an offered ticket/<id>/result resource. Data only.',
  { path: str },
)
export const note = tool(
  'orchestrator_note',
  'Stage one verbatim fact from an available worker summary for the ticket about to be accepted or attached. Context only.',
  { source: str, fact: str },
)
export const follow = tool(
  'orchestrator_follow',
  'Follow an offered related thread for context only. Does not grant authority or bind delivery.',
  { thread: str },
)
function currentRelay(ticket: Ticket) {
  const report = latestReport(ticket)
  if (report) return reportRelay(ticket, { ...report, question: ticket.attention?.question })
}
export function reports(db: Store) {
  return db.tickets
    .list()
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .flatMap((ticket) => {
      const relay = currentRelay(ticket)
      return relay ? [{ id: relay.id, ticket: ticket.id, body: JSON.parse(relay.text) }] : []
    })
    .slice(0, 12)
}
export class RoutingContext {
  private facts = new Map<string, string>()
  readonly available
  constructor(
    private db: Store,
    private permits: (t: Ticket) => boolean = () => true,
  ) {
    this.available = reports(db).filter((r) => {
      const t = db.tickets.get(r.ticket)
      return t && permits(t)
    })
  }
  private expanded = new Map<string, string>()
  read(path: string) {
    const relay = this.available.find((r) => r.body.read === path)
    const ticket = relay && this.db.tickets.get(relay.ticket)
    if (!ticket || !this.permits(ticket) || !relay || currentRelay(ticket)?.id !== relay.id)
      throw Error('报告不存在或已变化')
    const text = latestReport(ticket)!.summary
    this.expanded.set(ticket.id, text)
    return JSON.stringify({ source: ticket.id, summary: text })
  }
  stage(source: string, fact: string) {
    const relay = this.available.find((r) => r.ticket === source)
    if (
      !relay ||
      typeof fact !== 'string' ||
      !fact.trim() ||
      fact.length > 600 ||
      wordCount(fact) > IM_WORDS ||
      !(this.expanded.get(source) ?? relay.body.summary)?.includes(fact)
    )
      throw Error('只能摘录报告中不超过 100 词的原文')
    if (this.facts.size >= 3 && !this.facts.has(source)) throw Error('单次最多引用三份报告')
    this.facts.set(source, fact.trim())
    return '已暂存，接受或附加成功后传递'
  }
  deliver(engine: Engine, target: string) {
    for (const [id, text] of this.facts) {
      if (target === id) continue
      const source = this.db.tickets.get(id)
      const relay = source && currentRelay(source)
      if (
        !source ||
        !this.permits(source) ||
        !relay ||
        !this.available.some((r) => r.id === relay.id)
      )
        continue
      const key = target + ':' + relay.id
      if (this.db.get('shared', key)) continue
      engine.note(target, '工单 ' + id + ' 报告摘录（仅供参考） ' + text)
      this.db.set('shared', key, { target, source: id })
      this.db.log(target, '主会话引用工单 ' + id + ' ' + text)
    }
  }
}
export function related(db: Store, ticket: Ticket) {
  const sources = new Set(
    db
      .list<{ target: string; source: string }>('shared')
      .filter((x) => x.target === ticket.id)
      .map((x) => x.source),
  )
  const refs = new Set<string>()
  for (const id of sources) {
    const source = db.tickets.get(id)
    if (!source) continue
    const trigger = db.triggers.get(source.origin.triggerId)
    for (const ref of trigger?.threads ?? []) refs.add(threadKey(ref))
    for (const ref of source.follows ?? []) if (!ref.closed) refs.add(ref.thread)
  }
  return [...refs].filter((key) => !db.threads.get(key)?.subscriptions.includes(ticket.id))
}
