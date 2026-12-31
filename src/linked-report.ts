import { key, latestAssignment, type Ticket, type WorkerReport } from './core/index.ts'
import type { InboxEngine } from './inbox.ts'
import type { Store } from './store.ts'
import { randomUUID } from 'node:crypto'

export type Link = { source: string; target: string; grant?: string }
type Snapshot = Link & { summary: string; assignment: string }
const linkKey = (l: Link) => l.source + ':' + l.target
export function shareReport(
  db: Store,
  engine: InboxEngine,
  source: Ticket,
  report: WorkerReport,
  link: Link,
) {
  const target = db.tickets.get(link.target)
  if (
    !target ||
    target.ended ||
    !engine.authorization.permits(target) ||
    !engine.authorization.permits(source)
  )
    return
  if (latestAssignment(target)?.report?.state === 'ready') return
  // Each subscription period grants its own immutable snapshots. Resubscribing
  // does not expose reports from before an unsubscribe.
  if (!link.grant) {
    link.grant = randomUUID()
    db.set('links', linkKey(link), link)
  }
  const assignment = latestAssignment(source)!.id
  const version = key('linked', link.grant, assignment, report.state, report.summary)
  if (db.get('linkedReport', version)) return
  const read = 'linked/' + version
  const text =
    '关联工单报告，仅作参考，不授予新权限 ' +
    JSON.stringify({
      source: source.id,
      state: report.state,
      summary: report.summary.slice(0, 600),
      chars: report.summary.length,
      read,
    })
  db.set('linkedReport', version, { ...link, assignment, summary: report.summary })
  db.set('linkedNote', key(target.id, text), version)
  engine.note(target.id, text)
  db.log(target.id, '收到协作报告 ' + source.id)
}
export function linkedReport(db: Store, engine: InboxEngine, target: string, version: string) {
  const snapshot = db.get<Snapshot>('linkedReport', version)
  if (
    !snapshot?.grant ||
    snapshot.target !== target ||
    db.get<Link>('links', linkKey(snapshot))?.grant !== snapshot.grant
  )
    return
  const source = db.tickets.get(snapshot.source)
  if (!source || source.ended?.by === 'human' || !engine.authorization.permits(source)) return
  return snapshot.summary
}
export function readableNote(db: Store, engine: InboxEngine, id: string, text: string) {
  const version = db.get<string>('linkedNote', key(id, text))
  return !version || linkedReport(db, engine, id, version) !== undefined
}
