import { setTimeout as delay } from 'node:timers/promises'
import type { Server } from './codex.ts'

export type Execution = {
  thread: string
  turn?: string
  ref: string
  children: Set<string>
  stopping?: boolean
  reported?: boolean
  started?: boolean
  statusOnly?: boolean
  delegation?: { stop(): void }
}
type Rpc = Pick<Server, 'call' | 'cancelApprovals'>

// An idle thread may still own a running shell. Only clean terminals owned by
// this execution's threads, never by OS PID or by enumerating all sessions.
async function terminals(server: Rpc, threadId: string, stop: boolean) {
  for (let attempt = 0; attempt <= 30; attempt++) {
    const page = await server.call('thread/backgroundTerminals/list', { threadId })
    if (page.data.length === 0 && !page.nextCursor) {
      return
    }
    if (stop && attempt === 0) {
      await server.call('thread/backgroundTerminals/clean', { threadId })
    }
    if (attempt < 30) {
      await delay(300)
    }
  }
  throw Error('终端仍在运行，未交付 ' + threadId)
}

async function child(server: Rpc, threadId: string, stop: boolean) {
  server.cancelApprovals(threadId)
  for (let attempt = 0; attempt <= 30; attempt++) {
    const { thread } = await server.call('thread/read', { threadId, includeTurns: true })
    if (thread.status.type !== 'active') {
      await terminals(server, threadId, stop)
      return
    }
    const turn = thread.turns.at(-1)
    if (stop && turn?.status === 'inProgress' && attempt === 0) {
      try {
        await server.call('turn/interrupt', { threadId, turnId: turn.id })
      } catch (error) {
        // Parent interruption can finish a child between read and interrupt.
        const state = await server.call('thread/read', { threadId })
        if (state.thread.status.type === 'active') {
          throw error
        }
      }
    }
    if (attempt < 30) {
      await delay(300)
    }
  }
  throw Error('子会话尚未收尾，请核对 ' + threadId)
}

export async function settle(server: Rpc, run: Execution) {
  const seen = new Set<string>()
  const failures: unknown[] = []
  // Notifications may add a descendant while another child is stopping.
  do {
    const jobs: Promise<void>[] = []
    if (!seen.size && run.thread) {
      jobs.push(terminals(server, run.thread, !!run.stopping))
    }
    for (const id of run.children) {
      if (seen.has(id)) continue
      seen.add(id)
      jobs.push(child(server, id, !!run.stopping))
    }
    for (const result of await Promise.allSettled(jobs)) {
      if (result.status === 'rejected') failures.push(result.reason)
    }
  } while ([...run.children].some((id) => !seen.has(id)))
  if (failures.length) throw Error(failures.map(String).join('\n'))
}
