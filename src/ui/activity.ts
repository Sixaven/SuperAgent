import { retryAt, type Retry } from '../recovery.ts'
import type { Store } from '../store.ts'
import type { Ticket } from '../core/index.ts'
import { ticketStage, latestAssignment } from '../core/index.ts'
import type { Host } from '../host.ts'

type Usage = {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  totalTokens: number
}
type Agent = { id: string; parent?: string; state: string; usage?: Usage; at?: string }
type Update = {
  threadId: string
  tokenUsage?: { total: Usage }
  turn?: { status: string }
  item?: {
    type: string
    kind?: string
    agentThreadId?: string
    tool?: string
    receiverThreadIds?: string[]
    agentsStates?: Record<string, { status: string }>
  }
}
const states: Record<string, string> = {
  started: '执行中',
  interacted: '执行中',
  interrupted: '已中断',
  completed: '已完成',
  running: '执行中',
  pendingInit: '启动中',
  errored: '失败',
  failed: '失败',
  shutdown: '已退出',
  notFound: '未找到',
  inProgress: '执行中',
  stopped: '已停止',
  working: '执行中',
  person: '等待确认',
  idle: '空闲',
  ended: '已结束',
  merged: '已合并',
  closed: '已关闭',
  dropped: '已搁置',
}
const bucket = (id: string) => 'activity:' + id
const label = (s: string) => (Object.hasOwn(states, s) ? states[s] : s)
const number = (n: number) => n.toLocaleString('en-US')
const short = (text: string, n = 86) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > n ? line.slice(0, n - 1) + '…' : line
}

export function observe(db: Store, ticket: string, method: string, p: Update) {
  const scope = bucket(ticket)
  function record(id: string, change: Partial<Agent>) {
    const prior = db.get<Agent>(scope, id)
    db.set(scope, id, { state: '未知', ...prior, ...change, id, at: new Date().toISOString() })
  }
  if (method === 'thread/tokenUsage/updated') {
    const u = p.tokenUsage?.total
    if (!u) return
    const { inputTokens, outputTokens, cachedInputTokens, totalTokens } = u
    if (
      ![inputTokens, outputTokens, cachedInputTokens, totalTokens].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    )
      return
    // The protocol reports cumulative thread totals, including cached input.
    record(p.threadId, { usage: { inputTokens, outputTokens, cachedInputTokens, totalTokens } })
  } else if (method === 'turn/started' || method === 'turn/completed') {
    record(p.threadId, {
      state: method === 'turn/started' ? 'started' : (p.turn?.status ?? '未知'),
    })
  } else if (method === 'item/completed' || method === 'item/started') {
    const item = p.item
    if (
      item?.type === 'subAgentActivity' &&
      item.agentThreadId &&
      item.agentThreadId !== p.threadId
    ) {
      record(item.agentThreadId, { parent: p.threadId, state: item.kind ?? '未知' })
    }
    if (item?.type === 'collabAgentToolCall') {
      for (const id of item.receiverThreadIds ?? []) {
        if (id === p.threadId) continue
        const state = item.agentsStates?.[id]?.status
        if (item.tool === 'spawnAgent')
          record(id, { parent: p.threadId, state: state ?? 'started' })
        else if (state && db.get(scope, id)) record(id, { state })
      }
    }
  }
}
export function status(h: Host, t: Ticket) {
  if (h.db.get('unsettled', t.id)) return '待收尾 /settle'
  if (h.active?.get(t.id)?.background && !t.ended) return '等待后台结果'
  if (h.busy.has(t.id)) return t.ended ? '收尾中' : '执行中'
  const assignment = latestAssignment(t)
  if (!t.ended && assignment) {
    const retry = h.db.get<Retry>('retry', assignment.id)
    const until = retryAt(h.db, assignment.id)
    if (until > Date.now() && (retry || assignment.state === 'pending' || t.undelivered.length))
      return (retry?.mode ?? '额度等待') + ' ' + new Date(until).toISOString()
  }
  const stage = ticketStage(t)
  if (stage.stage === 'idle' && latestAssignment(t)?.report?.state === 'waiting')
    return '等待事件 /status'
  const action = 'action' in stage ? stage.action : undefined
  const actions: Record<string, string> = {
    queued: '排队中',
    review: '等待审查',
    answer: '等待答复',
    delivery: '投递失败',
    blocked: '受阻',
    failed: '失败',
  }
  return t.ended ? label(t.ended.outcome) : action ? actions[action] : label(stage.stage)
}
function agents(db: Store, t: Ticket) {
  const id = db.get<string>('session', t.id)
  const rows = db.list<Agent>(bucket(t.id))
  // Old activity records identify the child, but not necessarily its direct parent.
  const historical = new Map<string, Agent>()
  for (const event of db.events(t.id)) {
    const match =
      /^subAgentActivity (started|completed|interrupted|interacted) ([a-f0-9-]+)$/i.exec(
        String(event.message).trim(),
      )
    if (match && match[2] !== id && !rows.some((row) => row.id === match[2])) {
      historical.set(match[2], { id: match[2], state: match[1] })
    }
  }
  rows.push(...historical.values())
  if (!id) return rows
  const root = rows.find((r) => r.id === id) ?? { id, state: '未知' }
  // Older versions only saved the worker ID and unstructured activity events.
  return [root, ...rows.filter((r) => r.id !== id)]
}
export function tree(h: Host, t: Ticket) {
  const rows = agents(h.db, t)
  if (!rows.length) return '尚无执行线程'
  const seen = new Set<string>()
  const lines: string[] = []
  function render(a: Agent, prefix: string, marker: string) {
    if (seen.has(a.id)) return
    seen.add(a.id)
    const worker = a.id === h.db.get('session', t.id)
    const name = worker ? 'Worker' : a.parent ? 'Agent' : 'Agent（历史）'
    const phase = worker ? status(h, t) : label(a.state)
    const usage = a.usage ? number(a.usage.totalTokens) + ' tokens' : '用量未上报'
    lines.push(prefix + marker + name + ' ' + a.id.slice(-8) + '  ' + phase + '  ' + usage)
    const children = rows.filter((child) => child.parent === a.id)
    children.forEach((child, i) =>
      render(
        child,
        prefix + (marker === '├─ ' ? '│  ' : marker ? '   ' : ''),
        i === children.length - 1 ? '└─ ' : '├─ ',
      ),
    )
  }
  for (const a of rows) render(a, '', '')
  return lines.join('\n')
}
export function tokens(db: Store, t: Ticket) {
  const rows = agents(db, t)
  const lines = ['线程尾号       输入      缓存输入        输出        总量']
  for (const { id, usage: u } of rows) {
    lines.push(
      id.slice(-8) +
        (u
          ? [u.inputTokens, u.cachedInputTokens, u.outputTokens, u.totalTokens]
              .map((n) => number(n).padStart(12))
              .join('')
          : '    未上报'),
    )
  }
  if (!rows.length) lines.push('尚无用量记录')
  lines.push('按线程展示最新累计值，缓存已包含在输入中。共享路由线程不计入。')
  return lines.join('\n')
}
export function timeline(db: Store, t: Ticket, limit = 50) {
  const labels: Record<string, string> = {
    'thread.subscribed': '订阅来源',
    'ticket.created': '创建工单',
    'ticket.resumed': '恢复工单',
    'ticket.ended': '结束工单',
    'assignment.started': '开始执行',
    'assignment.ended': '执行结束',
    progress: '进度',
    ready: '准备交付',
    blocked: '受阻',
    failed: '失败',
    commandExecution: '命令',
    fileChange: '文件变更',
    collabAgentToolCall: '协作',
    subAgentActivity: '子 Agent',
  }
  return (
    db
      .events(t.id)
      .slice(-limit)
      .map((row) => {
        const [kind, ...parts] = String(row.message).split(' ')
        let text = parts.join(' ')
        if (kind === 'commandExecution' || kind === 'fileChange') text = label(parts[0])
        if (kind === 'collabAgentToolCall') text = parts[0] === 'wait' ? '等待结果' : parts[0]
        if (kind === 'subAgentActivity') text = label(parts[0]) + ' ' + (parts[1] ?? '').slice(-8)
        if (kind.includes('.') && text.startsWith('{')) {
          try {
            const data = JSON.parse(text)
            text = data.outcome
              ? label(data.outcome)
              : (data.assignmentId?.slice(0, 8) ?? data.threadKey ?? '')
          } catch {
            text = short(text)
          }
        }
        return (
          String(row.at).slice(11, 19) +
          '  ' +
          short((Object.hasOwn(labels, kind) ? labels[kind] : kind) + ' ' + text)
        )
      })
      .join('\n') || '暂无事件'
  )
}
export function dashboard(h: Host, t: Ticket) {
  const report = latestAssignment(t)?.report
  return [
    '◆ ' + t.id.slice(0, 8) + '  ' + status(h, t) + '   ' + short(t.title, 56),
    '分工与用量  ──────────────────────────────',
    tree(h, t),
    '最近事件 · UTC  ─────────────────────────',
    timeline(h.db, t, 7),
    t.attention
      ? '待答复  ' + short(t.attention.question)
      : '最新报告  ' + short(report?.summary ?? '等待首次回报'),
    '待审批 ' +
      h.server.approvals.size +
      '   /approvals   /review ' +
      t.id.slice(0, 8) +
      '   /list 返回',
  ].join('\n')
}
