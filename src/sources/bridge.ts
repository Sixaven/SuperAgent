import type { Github } from '../github.ts'
import { Commands } from '../infra/commands.ts'
import type { Ticket } from '../core/index.ts'
import type { SourceContext } from './host.ts'
import { claimPull, readPull, observePull } from './github-pull.ts'
import { readGithub, readRepositoryPath } from './github-read.ts'
import type { Workspace } from '../workspace.ts'

export function sourceContext(hub: Github): SourceContext {
  const { db, engine } = hub.host
  const deployment = { repository: hub.cfg.repository, github: { login: hub.cfg.account } }
  // Execution names match the last segment of the actual Codex worktree branch.
  function execution(t: Ticket) {
    const w = db.get<Workspace>('tree', t.id)
    if (!w || w.id !== t.id || w.branch !== 'superagent/' + t.id) return t
    return {
      ...t,
      execution: { name: t.id, directory: w.path, assignment: t.assignments.at(-1)!.id },
    }
  }
  function patch(key: string, meta: Record<string, unknown>) {
    const thread = db.threads.get(key)
    if (thread) db.threads.save({ ...thread, meta: { ...thread.meta, ...meta } })
  }
  return {
    deployment,
    commands: new Commands(() => deployment, {
      get: (path, signal, raw) => hub.api(path, undefined, signal, raw),
    }),
    atomic: (fn) => db.atomic(fn),
    triggers: db.triggers,
    tickets: {
      get(id) {
        const t = db.tickets.get(id)
        return t && execution(t)
      },
      open: () => db.tickets.open().map(execution),
      bindThread: (...args) => engine.bindThread(...args),
      threadClosed: (...args) => engine.threadClosed(...args),
    },
    threads: {
      subscribed: (source) =>
        db.threads.list().filter((t) => t.ref.source === source && t.subscriptions.length > 0),
      patch,
      describe(key, { facts }) {
        const prior = db.threads.get(key)?.meta.facts as Record<string, unknown> | undefined
        const changed = { ...prior, ...facts }
        for (const name in changed) if (changed[name] === null) delete changed[name]
        patch(key, { facts: changed })
      },
    },
  }
}

export async function claim(hub: Github, id: string, number: number, live = () => true) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('PR 编号无效')
  const ctx = sourceContext(hub)
  const pr = await readPull(ctx, number)
  const t = ctx.tickets.get(id)
  if (!live() || !t || t.ended || !hub.host.engine.authorization.permits(t))
    throw Error('执行已结束或授权已失效')
  if (pr.state !== 'open' || pr.merged) {
    await observePull(ctx, pr)
    throw Error('PR 已关闭或合并')
  }
  const reason = claimPull(ctx, id, pr)
  if (reason) throw Error(reason.replace('DSH_SUPERAGENT_NAME', 'the ticket ID'))
  return '已绑定 PR #' + number
}

export async function inspect(hub: Github, resource: string, allowed?: Set<string>) {
  const ctx = sourceContext(hub)
  if (allowed) {
    const match = /^github\/(?:issues|pulls)\/([1-9]\d*)(?:\/|$)/.exec(resource)
    if (!match || !allowed.has(match[1])) throw Error('只能读取已关联的 GitHub 讨论')
  }
  const file = /^github\/(file|directory)\/(.*)$/.exec(resource)
  const data =
    file && !allowed
      ? await readRepositoryPath(ctx.commands, file[2], file[1] === 'file' ? 'file' : 'directory')
      : await readGithub(ctx.commands, resource)
  const text = JSON.stringify(data)
  return text.length > 32000 ? text.slice(0, 32000) + '…[已截断]' : text
}
