import { allowRetry, feedbackLog } from './feedback.ts'
import { history, trace, sourceHealth } from './history.ts'
import { stopFollowup } from './followup-stop.ts'
import { link, mail } from './inbox.ts'
import { showCheckpoint } from './handoff.ts'
import type { Finding } from './delegate.ts'
import type { Host } from './host.ts'
import { dashboard, tree, tokens, timeline, status } from './ui/activity.ts'
import { review } from './ui/review.ts'
import { latestAssignment, reasonText, type Decision } from './core/index.ts'
import { local } from './engine.ts'
import { git, merge, type Workspace } from './workspace.ts'
import { randomUUID } from 'node:crypto'
export const help = [
  '  /pause 暂停新轮次   /resume 继续调度   /queue 查看队列和执行槽',
  '  /policies [版本号] 策略历史    /prompts [版本号] 提示历史    /trace 编号 投递与交接',
  '  /unsubscribe 来源:线程编号 取消该线程的订阅',
  '  /github 资源路径 只读查询                 /claim 工单编号 PR编号 认领 PR',
  '  /resume-publish 编号 完整提交哈希  核对已有推送后继续创建 PR',
  '  /publication 编号 查看发布记录           /reconcile 编号 核对 PR',
  '  /policy 查看策略版本                     /reload 重新加载授权与交付配置',
  '  直接输入需求，或 /new 需求               /list 查看工单',
  '  /watch 编号 实时跟踪                    /tree 编号 查看分工',
  '  /timeline 编号 执行时间线               /tokens 编号 线程用量',
  '  /review 编号 [文件序号] 逐文件审查       n 下一项  p 上一项  q 返回',
  '  /show 编号 进度和日志                    /tell 编号 追加指令',
  '  /problems 研判失败记录                   /reassess 决策号 重新研判',
  '  /dismiss 决策号 隐藏研判失败记录',
  '  /health 模型退避状态                    /handoff 编号 查看交接记录',
  '  /inbox 查看待送达通知                    /follow 接收工单 来源工单',
  '  /unfollow 接收工单 来源工单               /links 查看协作关系',
  '  /feedback 主会话协调记录                 /allow-retry 编号 授权主会话重试一次',
  '  /observations 只读规则评估记录',
  '  /tasks 编号 查看委派内容和子任务结论',
  '  /status 编号 请求等待中的执行者汇报',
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
  if (cmd === '/feedback') return feedbackLog(h)
  if (cmd === '/observations')
    return (
      db
        .list<Decision>('decision')
        .filter((d) => d.audit?.rule_assessments)
        .slice(-20)
        .map((d) => JSON.stringify({ id: d.id, audit: d.audit }))
        .join('\n') || '暂无规则评估'
    )
  if (cmd === '/allow-retry') {
    allowRetry(h, h.get(id))
    return '已授权主会话对本次失败重试一次'
  }
  if (cmd === '/pause' || cmd === '/resume') {
    db.atomic(() => {
      h.scheduler.pause(cmd === '/pause')
      h.engine.evaluateDue()
    })
    h.tick()
    return h.scheduler.describe()
  }
  if (cmd === '/queue') return h.scheduler.describe()
  if (cmd === '/unsubscribe' && id?.includes(':'))
    return h.engine.unsubscribe(id) ? '已退订' : '没有订阅'
  if (cmd === '/reload') {
    if (!h.reload) throw Error('当前未启用配置重载')
    h.reload()
  }
  if (cmd === '/policy' || cmd === '/reload') return h.engine.authorization.describe()
  if (cmd === '/github' || cmd === '/claim') {
    if (!h.github) throw Error('未启用 GitHub')
    const { claim, inspect } = await import('./sources/bridge.ts')
    if (cmd === '/github') return inspect(h.github, id)
    return claim(h.github, h.get(id).id, Number(parts[0]))
  }
  if (cmd === '/help') return help
  if (cmd === '/policies' || cmd === '/prompts') return history(db, cmd, id)
  if (cmd === '/health')
    return [h.recovery.health(), '投递 ' + JSON.stringify(db.board.all), sourceHealth(db, h.github)]
      .filter(Boolean)
      .join('\n')
  if (cmd === '/inbox')
    return (
      mail(db)
        .map((r) => r.text)
        .join('\n') || '暂无待送达的主会话通知'
    )
  if (cmd === '/links')
    return (
      db
        .list<{ target: string; source: string }>('links')
        .map((r) => r.source.slice(0, 8) + ' → ' + r.target.slice(0, 8))
        .join('\n') || '暂无报告订阅'
    )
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
        const name = db.get<{ name?: string }>('routing', t.id)?.name
        return (
          t.id.slice(0, 8) +
          '  ' +
          status(h, t).padEnd(12) +
          '  ' +
          t.title +
          (name ? '  [' + name + ']' : '')
        )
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
  if (['/problems', '/reassess', '/dismiss'].includes(cmd)) {
    const problems = db
      .list<Decision>('decision')
      .filter(
        (d) =>
          d.kind === 'unavailable' &&
          !d.dismissed &&
          !d.reason.some((reason) => reason.code === 'routed'),
      )
    if (cmd === '/problems')
      return (
        problems
          .map((d) =>
            [
              d.id.slice(0, 8),
              d.at,
              reasonText(d.reason),
              ...d.triggerIds.map((key) => db.triggers.get(key)?.text.slice(0, 100)),
            ].join('  '),
          )
          .join('\n') || '没有待处理的研判失败'
      )
    const matches = problems.filter((d) => id && d.id.startsWith(id))
    if (matches.length !== 1) throw Error('请输入唯一失败决策号')
    const [problem] = matches
    return db.atomic(() => {
      if (cmd === '/reassess') {
        for (const key of problem.triggerIds) {
          const last = db.triggers.disposition(key)
          if (
            last?.decisionId !== problem.id ||
            last.evalId !== problem.evalId ||
            !h.engine.reevaluate(key)
          )
            throw Error('原消息已进入其他研判，请核对记录')
        }
      }
      h.engine.dismiss(problem.id)
      return cmd === '/reassess' ? '已重新排队研判' : '已隐藏该记录'
    })
  }
  const t = h.get(id),
    w = db.get<Workspace>('tree', t.id)
  switch (cmd) {
    case '/publication': {
      const p = db.get<import('./publication.ts').Publication>('publication', t.id)
      return p ? [p.repository, p.branch, p.head, p.phase, p.pr].join(' ') : '暂无发布记录'
    }
    case '/resume-publish':
    case '/reconcile': {
      if (h.busy.has(t.id)) throw Error('工单还在执行')
      h.busy.add(t.id)
      try {
        if (cmd === '/resume-publish') return await h.resumePublication(t.id, parts[0])
        return await h.recoverPublication(t.id)
      } finally {
        h.busy.delete(t.id)
      }
    }
    case '/follow':
    case '/unfollow': {
      const source = h.get(parts[0])
      if (cmd === '/unfollow') {
        db.remove('links', source.id + ':' + t.id)
        return '已取消后续报告订阅'
      }
      if (t.ended || source.ended) throw Error('只能关联未结束的工单')
      link(db, t.id, source.id)
      return '已订阅后续报告，仅传递上下文'
    }
    case '/trace':
      return trace(db, t)
    case '/handoff':
      return showCheckpoint(db, t)
    case '/tasks':
      return (
        db
          .list<Finding>('delegates:' + t.id)
          .map((r) =>
            [
              (r.thread ?? r.id).slice(-8),
              { running: '执行中', failed: '失败', interrupted: '中断', completed: '已完成' }[
                r.state
              ],
              r.task,
              r.result,
            ]
              .filter(Boolean)
              .join('  '),
          )
          .join('\n') || '没有委派记录'
      )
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
        t.ended && ['结束', t.ended.outcome, t.ended.at].join(' '),
        ...(t.follows ?? []).map((f) =>
          [f.thread, f.own ? '工单创建' : '关联', f.closed?.outcome ?? 'open', f.closed?.at]
            .filter(Boolean)
            .join(' '),
        ),
        w?.path,
        w?.branch,
        db.get('head', t.id),
        t.delivery?.error,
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
      if (source.source !== 'local' && t.ended) throw Error('无法追加')
      // A shared PR or an earlier handback may have multiple subscribers.
      // Route the operator's explicit command only to the named ticket.
      db.atomic(() => {
        const message = local(text, randomUUID())
        h.engine.receive(message)
        h.engine.attach(t.id, message.id)
        stopFollowup(h.engine, db, message.id)
      })
      if (h.get(t.id).ended?.outcome === 'stopped') return '已停止工单'
      await h.steer(t.id)
      return '已登记补充要求'
    }
    case '/status':
      if (h.busy.has(t.id) || t.undelivered.length) return '已有待处理工作'
      return h.engine.requestStatus(t.id) ? '已请求执行者汇报状态' : '仅等待事件的工单可请求汇报'
    case '/retry':
      if (h.busy.has(t.id)) throw Error('尚未收尾')
      {
        const p = db.get<import('./publication.ts').Publication>('publication', t.id)
        if (p && p.phase !== 'bound') throw Error('发布结果待核对，请先使用 /reconcile')
        const ref = t.assignments.at(-1)?.id
        if (ref && h.delivery.pending(t.id, ref)) {
          h.busy.add(t.id)
          try {
            await h.delivery.reconcile(t.id, ref)
          } finally {
            h.busy.delete(t.id)
          }
        }
      }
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
