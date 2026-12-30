import type { Host } from './host.ts'
import { dashboard, tree, tokens, timeline, status } from './ui/activity.ts'
import { review } from './ui/review.ts'
import { latestAssignment } from './core/index.ts'
import { local } from './engine.ts'
import { git, merge, type Workspace } from './workspace.ts'
import { randomUUID } from 'node:crypto'
export const help = [
  '  直接输入需求，或 /new 需求               /list 查看工单',
  '  /watch 编号 实时跟踪                    /tree 编号 查看分工',
  '  /timeline 编号 执行时间线               /tokens 编号 线程用量',
  '  /review 编号 [文件序号] 逐文件审查       n 下一项  p 上一项  q 返回',
  '  /show 编号 进度和日志                    /tell 编号 追加指令',
  '  /settle 编号 重新核对并清理未收尾的终端',
  '  /stop 编号 取消任务                      /retry 编号 重试',
  '  /diff 编号 查看变更                      /merge 编号 提交哈希',
  '  /approvals 查看请求                      /approve 请求号 或 /deny 请求号',
  '  /log 查看最近事件                        /quit 关闭界面',
  '  /shutdown 空闲时关闭后台                 /help 查看帮助',
].join('\n')
export async function command(h: Host, line: string) {
  const [cmd, id, ...parts] = line.trim().split(/\s+/)
  const db = h.db
  if (cmd === '/help') return help
  if (cmd === '/list' || !cmd) {
    const running = db.list<any>('inflight').filter((j) => j.kind === 'assessment').length
    return [
      h.repo +
        '    ' +
        (h.publish ? 'GitHub PR' : '本地交付') +
        '    研判中 ' +
        running +
        '    待审批 ' +
        h.server.approvals.size,
      ...db.tickets.list().map((t) => {
        return t.id.slice(0, 8) + '  ' + status(h, t).padEnd(12) + '  ' + t.title
      }),
    ].join('\n')
  }
  if (!cmd.startsWith('/') || cmd === '/new')
    return '已接收 ' + h.submit(cmd === '/new' ? line.slice(4).trim() : line)
  if (cmd === '/approvals')
    return (
      [...h.server.approvals].map(([k, v]) => k + ' ' + v.description).join('\n') ||
      '暂无待确认操作'
    )
  if (cmd === '/approve' || cmd === '/deny') {
    const request = h.server.approvals.get(id)
    if (!request) throw Error('请求不存在或已过期')
    request.resolve(cmd === '/approve' ? 'accept' : 'decline')
    return '已回答本次请求'
  }
  if (cmd === '/log')
    return db
      .events()
      .map((e) => e.at + ' ' + e.message)
      .join('\n')
  const t = h.get(id),
    w = db.get<Workspace>('tree', t.id)
  switch (cmd) {
    case '/watch':
      return dashboard(h, t)
    case '/tree':
      return tree(h, t)
    case '/timeline':
      return timeline(db, t)
    case '/tokens':
      return tokens(db, t)
    case '/review': {
      if (!w) throw Error('工作区未创建')
      return review(w, db.get('head', t.id), parts[0] === '0' ? undefined : parts[0], parts[1])
    }
    case '/show':
      return [
        t.title,
        t.id,
        w?.path,
        w?.branch,
        db.get('head', t.id),
        latestAssignment(t)?.report?.summary,
        ...db.events(t.id).map((e) => String(e.at).slice(11, 19) + ' ' + e.message),
      ]
        .filter(Boolean)
        .join('\n')
    case '/tell': {
      const text = parts.join(' ')
      if (t.ended?.by === 'human') throw Error('工单已停止')
      if (!text.trim()) throw Error('请输入补充内容')
      const source = db.triggers.get(t.origin.triggerId)!
      if (source.source === 'local')
        h.engine.receive(local(text, randomUUID(), source.threads[0].id))
      else if (text && !t.ended) h.engine.note(t.id, text)
      else throw Error('无法追加')
      await h.steer(t.id)
      return '已登记补充要求'
    }
    case '/retry':
      if (h.busy.has(t.id)) throw Error('尚未收尾')
      h.engine.retryTicket(t.id)
      return '已登记重试'
    case '/settle': {
      if (h.busy.has(t.id)) throw Error('工单还在执行')
      h.busy.add(t.id)
      try {
        return (await h.finishPending(t.id)) ? '已收尾' : '没有待收尾的会话'
      } finally {
        h.busy.delete(t.id)
      }
    }
    case '/stop':
      h.engine.stopTicket(t.id)
      return '已请求停止，等待会话收尾'
    case '/diff':
      if (!w) throw Error('工作区未创建')
      return [
        await git(w.path, 'status', '--short'),
        await git(w.path, 'diff', '--no-ext-diff', w.base, '--'),
        db.get('head', t.id),
      ].join('\n')
    case '/merge': {
      if (
        !w ||
        db.get('unsettled', t.id) ||
        h.publish ||
        h.busy.has(t.id) ||
        t.ended?.outcome !== 'completed' ||
        !parts[0] ||
        parts[0] !== db.get('head', t.id)
      )
        throw Error('仅可确认本地已完成工单，请核对 /diff 最后一行的完整提交哈希')
      h.busy.add(t.id)
      try {
        const result = await merge(h.repo, w, parts[0])
        db.log(t.id, '已确认合并 ' + parts[0])
        return result
      } finally {
        h.busy.delete(t.id)
      }
    }
    default:
      throw Error('未知命令，输入 /help')
  }
}
