import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { tool, type Server } from './codex.ts'
import type { Store } from './store.ts'
import type { Execution } from './settle.ts'
import { observe } from './ui/activity.ts'

export const delegate = tool(
  'orchestrator_delegate',
  'Split independent work into up to three parallel read-only investigations. Returns their findings together. Only you implement and verify.',
  {
    tasks: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
  },
)
export const background = {
  ...delegate,
  name: 'orchestrator_background',
  description:
    'Start one batch of read-only tasks asynchronously. Work independently, then report waiting. Findings automatically wake this worker. Do not poll.',
}
const batch = z.array(z.string().trim().min(1).max(1500)).min(1).max(3)
export type Finding = {
  id: string
  task: string
  thread?: string
  state: 'running' | 'completed' | 'failed' | 'interrupted'
  result?: string
}

export class Delegation {
  pending?: Promise<Finding[]>
  private issued = new Set<string>()
  private abort = new AbortController()
  constructor(
    private server: Server,
    private db: Store,
    private id: string,
    private run: Execution,
    private cwd: string,
    private scope: string,
  ) {}
  stop() {
    this.abort.abort()
  }
  async launch(input: unknown) {
    return this.start(input)
  }
  // Validate synchronously so an invalid background request never receives an acknowledgement.
  start(input: unknown) {
    const tasks = batch.parse(input)
    if (
      this.pending ||
      this.issued.size + tasks.length > 3 ||
      new Set(tasks).size !== tasks.length ||
      tasks.some((t) => this.issued.has(t))
    )
      throw Error('每轮最多委派三个不同任务，请等待当前批次结束')
    for (const task of tasks) this.issued.add(task)
    this.pending = Promise.all(tasks.map((task) => this.inspect(task)))
    return this.pending
      .then((rows) => JSON.stringify(rows))
      .finally(() => {
        this.pending = undefined
      })
  }
  private async inspect(task: string): Promise<Finding> {
    const { server, db, id, run } = this
    const { signal } = this.abort
    const finding: Finding = { id: randomUUID(), task, state: 'running' }
    db.set('delegates:' + id, finding.id, finding)
    let turn = ''
    let answer = ''
    // Codex may forward an item before the matching turn/start RPC response.
    // Keep the latest substantive answer per turn, never a commentary or an old turn.
    const early = new Map<string, string>()
    const message = (method: string, p: any) => {
      if (
        signal.aborted ||
        p.threadId !== finding.thread ||
        method !== 'item/completed' ||
        p.item?.type !== 'agentMessage' ||
        p.item.phase === 'commentary' ||
        typeof p.turnId !== 'string' ||
        !p.turnId ||
        typeof p.item.text !== 'string'
      )
        return
      const text = p.item.text.trim().slice(0, 4000)
      if (!text) return
      if (turn) {
        if (turn === p.turnId) answer = text
        return
      }
      early.set(p.turnId, text)
      if (early.size > 16) early.delete(early.keys().next().value!)
    }
    const cancel = () => {
      if (turn)
        void server
          .call('turn/interrupt', { threadId: finding.thread, turnId: turn })
          .catch((e) => db.log(id, String(e)))
    }
    const timer = setTimeout(() => this.stop(), 600000)
    try {
      signal.throwIfAborted()
      const thread = await server.open(this.cwd, [], false)
      signal.throwIfAborted()
      finding.thread = thread
      run.children.add(thread)
      db.set('delegates:' + id, finding.id, finding)
      db.log(id, '委派 ' + thread.slice(-8) + ' ' + task)
      try {
        observe(db, id, 'item/started', {
          threadId: run.thread,
          item: { type: 'subAgentActivity', agentThreadId: thread, kind: 'started' },
        })
      } catch {
        /* UI failures must not block the investigation. */
      }
      server.on('event', message)
      signal.addEventListener('abort', cancel, { once: true })
      const status = await server.run(
        thread,
        '只读分析子任务。仅检查本工作区，遵守 AGENTS.md，禁止写入、读取敏感信息、外发和再次委派。仅返回发现、文件位置、依据与不确定项。授权范围以 scope 为限。' +
          JSON.stringify({ scope: this.scope, task }),
        (t) => {
          turn = t
          answer = early.get(t) ?? ''
          early.clear()
          if (signal.aborted) cancel()
        },
        { signal },
      )
      signal.throwIfAborted()
      if (status !== 'completed' || !answer) throw Error('子任务没有返回完整结论 ' + status)
      finding.state = 'completed'
      finding.result = answer
    } catch (e) {
      finding.state = signal.aborted ? 'interrupted' : 'failed'
      finding.result = String(e).slice(0, 500)
    } finally {
      clearTimeout(timer)
      server.off('event', message)
      signal.removeEventListener('abort', cancel)
      db.set('delegates:' + id, finding.id, finding)
      db.log(id, '委派结果 ' + (finding.thread?.slice(-8) ?? task) + ' ' + finding.state)
    }
    return finding
  }
}
