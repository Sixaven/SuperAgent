// Adapted from DeepSeek 8c32a9d prompts/dispatch.md and src/app/tools/main.ts.
// Codex may be idle when a follow-up arrives. Only a complete, unquoted stop
// command can take this synchronous path. Ordinary discussion stays with workers.
import { UserError, followupOwners, latestAssignment, type Trigger } from './core/index.ts'
import type { InboxEngine } from './inbox.ts'
import type { Store } from './store.ts'

function targets(trigger: Trigger, owners: string[]) {
  let text = trigger.text.trim()
  if (/[\r\n]/.test(text)) return []
  if (trigger.source === 'github' && trigger.addressed === 'mention')
    text = text.replace(/^@[\w-]+[ \t]+/, '')
  text = text.replace(/[。.!！]$/, '').trimEnd()
  if (/^(?:\/?stop all|(?:请)?(?:都|全部)(?:先)?停(?:止|一下)?)$/i.test(text)) return owners
  if (/^(?:\/?stop|(?:请)?(?:先)?停(?:止|一下)?)$/i.test(text))
    return owners.length === 1 ? owners : []
  const named = /^(?:\/?stop[ \t]+|(?:请)?停止(?:工单)?[ \t]*)([a-f0-9]{32})$/i.exec(text)
  return owners.filter((id) => id === named?.[1].toLowerCase())
}

// Run only on new intake (including /tell), never on model-directed
// attachment or relay replay. A retry cannot inherit the command.
export function stopFollowup(engine: InboxEngine, db: Store, id: string) {
  const trigger = db.triggers.get(id)
  if (!trigger || !engine.authorization.accepts(trigger)) return
  const owners = followupOwners(trigger, db)
  if (!owners.length) return
  const offered = targets(trigger, owners).map((ticketId) => {
    const ticket = db.tickets.get(ticketId)
    return { ticketId, assignment: ticket && latestAssignment(ticket)?.id }
  })
  for (const { ticketId, assignment } of offered) {
    const ticket = db.tickets.get(ticketId)
    if (
      !ticket ||
      ticket.ended ||
      !assignment ||
      latestAssignment(ticket)?.id !== assignment ||
      !engine.authorization.accepts(trigger) ||
      !engine.authorization.permits(ticket) ||
      !followupOwners(trigger, db).includes(ticketId)
    )
      continue
    // Direct Eval checks explicit strength and records one decision per owner.
    try {
      engine.decide(id, { kind: 'stop', ticketId, reason: { code: 'humanStop' } })
    } catch (error) {
      // A secondary thread can reach a worker even if the primary gate refuses the stop.
      if (!(error instanceof UserError && error.code === 'notAdmissible')) throw error
      db.log(ticketId, '停止请求未通过主线程准入 ' + id)
    }
  }
}
