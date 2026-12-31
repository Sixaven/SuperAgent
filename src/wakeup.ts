import { runningAssignment, waitsForPerson, type Ticket } from './core/index.ts'

export function readByWorker(stored: Ticket) {
  const assignment = runningAssignment(stored)
  const read = new Map<string, string>()
  for (const input of stored.inputs) {
    if (
      input.kind === 'trigger' &&
      input.human &&
      !input.context &&
      assignment &&
      input.deliveredTo === assignment.id &&
      input.readAt
    )
      read.set(input.id, input.readAt)
  }
  return read
}

// Adapted from DshExecutor.workerIdle (8c32a9d). Only a person's new,
// non-context input can supersede an outstanding question. Compare read IDs
// for a question asked this turn: delivery and report can share a millisecond.
export function handedOff(stored: Ticket, readAtQuestion?: ReadonlyMap<string, string>) {
  const assignment = runningAssignment(stored),
    report = assignment?.report
  const since = !!assignment?.deliveredAt && !!report && assignment.deliveredAt >= report.at
  const answered =
    since &&
    [...readByWorker(stored)].some(([id, readAt]) =>
      readAtQuestion ? !readAtQuestion.has(id) : readAt >= report.at,
    )
  return (
    (report?.state === 'ready' && !since) ||
    (!!stored.attention && !answered) ||
    waitsForPerson(stored)
  )
}
