import { childEnvironment } from './infra/environment.ts'
import { ModelFailure } from './recovery.ts'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter, once } from 'node:events'

export function tool(name: string, description: string, properties: Record<string, unknown>) {
  return {
    type: 'function',
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  }
}
type Message = {
  id?: number | string
  method?: string
  params?: any
  result?: any
  error?: { message: string; code?: number }
}
export class Server extends EventEmitter {
  proc = spawn('codex', ['app-server', '--stdio'], {
    windowsHide: true,
    env: childEnvironment(),
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  serial = 0
  approvals = new Map<
    string,
    { thread: string; turn: string; description: string; resolve: (value: string) => void }
  >()
  cancelApprovals(thread: string) {
    for (const a of this.approvals.values()) if (a.thread === thread) a.resolve('decline')
  }
  pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>()
  handlers = new Map<string, (name: string, data: any, turn: string) => Promise<string>>()
  constructor() {
    super()
    this.setMaxListeners(50)
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      try {
        void this.receive(JSON.parse(line)).catch((e) => this.abort(e))
      } catch (e) {
        this.abort(e as Error)
      }
    })
    this.proc.on('error', (e) => this.abort(e))
    this.proc.stdin.on('error', (e) => this.abort(e))
    this.proc.on('close', () => this.abort(new Error('App Server disconnected')))
  }
  abort(e: Error) {
    for (const p of this.pending.values()) p.fail(e)
    this.pending.clear()
    this.approvals.clear()
    this.emit('disconnect', e)
  }
  send(m: Message) {
    this.proc.stdin.write(JSON.stringify(m) + '\n')
  }
  call(method: string, params: any) {
    return new Promise<any>((resolve, reject) => {
      const id = ++this.serial
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(method + ' timeout'))
      }, 60000)
      this.pending.set(id, {
        ok: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        fail: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.send({ id, method, params })
    })
  }
  async receive({ method, id, params: p, result, error }: Message) {
    if (!method) {
      const slot = this.pending.get(Number(id))
      this.pending.delete(Number(id))
      if (error) slot?.fail(new ModelFailure(error))
      else slot?.ok(result)
      return
    }
    if (id === undefined) {
      if (method === 'turn/completed') this.cancelApprovals(p.threadId)
      this.emit('event', method, p)
      return
    }
    if (method === 'item/tool/call') {
      let success = false,
        text = ''
      try {
        const handle = this.handlers.get(p.threadId)
        if (!handle) throw Error('Unknown thread')
        text = await handle(p.tool, p.arguments, p.turnId)
        success = true
      } catch (e) {
        text = String(e)
      }
      this.send({ id, result: { success, contentItems: [{ type: 'inputText', text }] } })
      return
    }
    if (
      ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)
    ) {
      const key = String(id)
      const decision = await new Promise<string>((resolve) =>
        this.approvals.set(key, {
          thread: p.threadId,
          turn: p.turnId,
          description: JSON.stringify(p),
          resolve,
        }),
      )
      this.approvals.delete(key)
      this.send({ id, result: { decision } })
      return
    }
    this.emit('approval', method, p)
    if (method === 'item/permissions/requestApproval')
      this.send({ id, result: { permissions: {}, scope: 'turn' } })
    else if (method.endsWith('/requestApproval')) this.send({ id, result: { decision: 'decline' } })
    else this.send({ id, error: { code: -32601, message: 'Unsupported request' } })
  }
  async init() {
    const info = await this.call('initialize', {
      clientInfo: { name: 'study_superagent', title: 'SuperAgent', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    this.send({ method: 'initialized' })
    return info
  }
  async open(cwd: string, dynamicTools: unknown[], write = false, threadId?: string) {
    const args = {
      cwd,
      approvalPolicy: write ? 'on-request' : 'never',
      sandbox: write ? 'workspace-write' : 'read-only',
    }
    const { thread } = await this.call(
      threadId ? 'thread/resume' : 'thread/start',
      threadId ? { ...args, threadId } : { ...args, dynamicTools },
    )
    return thread.id as string
  }
  input(text: string) {
    return [{ type: 'text', text, text_elements: [] }]
  }
  async run(
    threadId: string,
    text: string,
    started?: (id: string) => void,
    {
      signal,
      statusOnly,
      clientUserMessageId,
    }: { signal?: AbortSignal; statusOnly?: boolean; clientUserMessageId?: string } = {},
  ) {
    let turnId: string | undefined
    const done = new EventEmitter()
    const finish = once(done, 'end')
    const onEvent = (method: string, p: any) => {
      if (p.threadId !== threadId) return
      if (method === 'turn/started' && !turnId) {
        turnId = p.turn.id
        started?.(turnId!)
      }
      if (method === 'turn/completed' && (!turnId || p.turn.id === turnId)) done.emit('end', p.turn)
    }
    const lost = (e: Error) => done.emit('end', { status: 'failed', error: e })
    const cancelled = () => lost(new Error('研判已过期'))
    signal?.addEventListener('abort', cancelled, { once: true })
    this.on('event', onEvent)
    this.on('disconnect', lost)
    try {
      const { turn } = await this.call('turn/start', {
        threadId,
        input: this.input(text),
        clientUserMessageId,
        ...(statusOnly
          ? { approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false } }
          : {}),
      })
      // Either the notification or the RPC response may arrive first.
      if (!turnId) {
        turnId = turn.id
        started?.(turn.id)
      }
      const [result] = await finish
      if (result.status === 'failed') {
        if (result.error instanceof Error) throw result.error
        throw new ModelFailure(result.error)
      }
      return result.status as string
    } finally {
      signal?.removeEventListener('abort', cancelled)
      this.off('event', onEvent)
      this.off('disconnect', lost)
    }
  }
  close() {
    this.proc.stdin.end()
  }
}
