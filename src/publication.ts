import { agentPull, pullsOf } from './sources/github-pull.ts'
import { latestAssignment } from './core/index.ts'
import { git, type Workspace } from './workspace.ts'
import type { Github } from './github.ts'
import type { Host } from './host.ts'

// External writes cannot share a transaction with SQLite. Persist intent first.
// Only a matching remote fact advances an interrupted attempt.
export type Publication = {
  id: string
  ref: string
  repository: string
  branch: string
  target: string
  head: string
  summary: string
  phase: 'pushing' | 'pushed' | 'creating' | 'confirmed' | 'bound'
  pr?: string
}
function current(h: Host, p: Publication) {
  const t = h.db.tickets.get(p.id)
  const recorded = h.db.get<string>('head', p.id)
  if (recorded && recorded !== p.head) throw Error('工单交付提交已改变')
  if (
    !t ||
    latestAssignment(t)?.id !== p.ref ||
    !h.engine.authorization.canPublish(t, p.repository)
  )
    throw Error('GitHub 发布授权失效')
  return t
}
function exclusive(h: Host, p: Publication, number: number) {
  if (
    h.db.tickets.open().some((other) => other.id !== p.id && pullsOf(other, true).includes(number))
  )
    throw Error('PR 已归属其他工单')
}
function verify(hub: Github, p: Publication, pr: any, exact = true) {
  if (
    typeof pr?.user?.login !== 'string' ||
    typeof pr?.head?.repo?.full_name !== 'string' ||
    !agentPull(pr, { repository: p.repository, github: { login: hub.cfg.account } })
  )
    throw Error('PR 作者或仓库不符')
  exclusive(hub.host, p, pr.number)

  if (
    pr?.state !== 'open' ||
    pr.base?.ref !== p.target ||
    pr.head?.ref !== p.branch ||
    pr.head?.repo?.full_name?.toLowerCase() !== p.repository.toLowerCase() ||
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    (p.pr && String(pr.number) !== p.pr) ||
    (exact && pr.head.sha !== p.head)
  )
    throw Error('PR 已关闭或仓库、分支、提交与发布记录不一致')
}
async function lookup(hub: Github, p: Publication) {
  if (p.repository !== hub.cfg.repository) throw Error('发布仓库不一致')
  current(hub.host, p)
  const owner = p.repository.split('/')[0]
  // A cached pre-create miss can outlive the POST. Use a distinct recovery
  // query, keeping two results so ambiguous ownership still fails closed.
  const query = new URLSearchParams({ state: 'all', head: owner + ':' + p.branch })
  if (p.phase !== 'pushing' || p.pr) query.set('per_page', '2')
  // A revision can also leave a pre-push SHA cached under the list URL.
  if (p.pr && p.phase !== 'pushing') query.set('page', '1')
  const rows = await hub.api('/pulls?' + query)
  if (!Array.isArray(rows) || rows.length > 1) throw Error('PR 归属不唯一')
  current(hub.host, p)
  if (rows.length) verify(hub, p, rows[0], false)
  return rows[0]
}
function save(h: Host, p: Publication, phase: Publication['phase']) {
  p.phase = phase
  h.db.set('publication', p.id, p)
  h.db.log(p.id, ['GitHub', phase, p.head, p.pr].join(' '))
}
function confirm(hub: Github, p: Publication, pr: any) {
  const h = hub.host
  verify(hub, p, pr)
  current(h, p)
  p.pr = String(pr.number)
  save(h, p, 'confirmed')
  return p.pr
}
export async function checkOrigin(path: string, repository: string) {
  const origin = await git(path, 'remote', 'get-url', '--push', '--all', 'origin')
  const repo = repository.toLowerCase()
  if (
    ![
      'https://github.com/' + repo,
      'git@github.com:' + repo,
      'ssh://git@github.com/' + repo,
    ].includes(origin.toLowerCase().replace(/\.git$/, ''))
  )
    throw Error('origin 与配置不符')
}
export async function publish(hub: Github, w: Workspace, summary: string) {
  const h = hub.host
  const repository = hub.cfg.repository
  const id = w.id
  const t = h.db.tickets.get(id)
  const ref = t && latestAssignment(t)?.id
  if (!t || !ref || !h.engine.authorization.canPublish(t, repository))
    throw Error('GitHub 发布授权失效')
  await checkOrigin(w.path, repository)
  const head = await git(w.path, 'rev-parse', 'HEAD')
  if (
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ||
    (h.db.get('head', id) && h.db.get('head', id) !== head)
  )
    throw Error('提交与交付记录不符')
  const old = h.db.get<Publication>('publication', id)
  const pending = old && old.phase !== 'bound' ? old : undefined
  if (
    pending &&
    (pending.ref !== ref ||
      pending.head !== head ||
      pending.repository !== repository ||
      pending.branch !== w.branch ||
      pending.target !== w.target)
  )
    throw Error('上次发布尚未对账')
  const p: Publication = pending ?? {
    id,
    ref,
    repository,
    head,
    summary,
    branch: w.branch,
    target: w.target,
    phase: 'pushing',
  }
  // A still-open owned follow must be reconciled before changing its branch.
  if (
    !pending &&
    old?.pr &&
    t.follows?.some((f) => f.own && !f.closed && f.thread === 'github:' + old.pr)
  )
    p.pr = old.pr
  const previous = await lookup(hub, p)
  if (p.pr && !previous) throw Error('已绑定的 PR 不可见，禁止另建')
  if (previous?.head.sha === head) return confirm(hub, p, previous)
  // Pin a matched PR before pushing a revision so a replacement cannot inherit its receipt.
  if (previous) p.pr = String(previous.number)
  if (pending) {
    if (previous || p.phase === 'creating' || p.phase === 'confirmed')
      throw Error('等待远端 PR 对账，禁止重复发布')
    await verifyBranch(hub, p)
  } else {
    if (current(h, p).undelivered.length) throw Error('有新输入，暂停推送')
    save(h, p, 'pushing')
    await git(w.path, 'push', 'origin', head + ':refs/heads/' + p.branch)
    save(h, p, 'pushed')
  }
  if (current(h, p).undelivered.length) throw Error('有新输入，暂停发布')
  if (previous) return confirm(hub, p, await hub.api('/pulls/' + previous.number))
  save(h, p, 'creating')
  const pr = await hub.api('/pulls', {
    title: t.title,
    body: p.summary,
    head: p.branch,
    base: p.target,
  })
  return confirm(hub, p, pr)
}
async function verifyBranch(hub: Github, p: Publication) {
  const remote = await hub.api(
    '/git/ref/heads/' + p.branch.split('/').map(encodeURIComponent).join('/'),
  )
  if (remote?.ref !== 'refs/heads/' + p.branch || remote.object?.sha !== p.head)
    throw Error('远端分支提交未确认')
  current(hub.host, p)
  save(hub.host, p, 'pushed')
}
export function bind(h: Host, p: Publication) {
  h.db.atomic(() => {
    const receipt = h.db.get<Publication>('publication', p.id)
    if (!receipt || receipt.ref !== p.ref || receipt.head !== p.head || receipt.pr !== p.pr)
      throw Error('发布回执已过期')
    if (receipt.phase === 'bound') return
    const t = current(h, p)
    if (!p.pr || p.phase !== 'confirmed') throw Error('缺少 PR 回执')
    exclusive(h, p, Number(p.pr))
    h.engine.bindThread(p.id, { source: 'github', id: p.pr }, true)
    if (t.undelivered.length) h.db.queue('delivery', p.id, p.ref)
    else h.engine.report(p.id, { state: 'ready', summary: p.summary, question: null })
    save(h, p, 'bound')
    for (const j of h.db.list<import('./store.ts').Job>('inflight'))
      if (j.id === p.id && j.ref === p.ref && j.phase === 'publishing')
        h.db.remove('inflight', j.key)
  })
}
// Recovery is read-only on GitHub. A lost POST is never repeated on a miss.
export async function reconcile(hub: Github, p: Publication) {
  if (p.phase === 'bound') return
  const pr = await lookup(hub, p)
  if (!pr) {
    if (p.pr) throw Error('已绑定的 PR 不可见，禁止另建')
    if (p.phase === 'pushing' || p.phase === 'pushed') await verifyBranch(hub, p)
    throw Error('未找到已发布的 PR，请先人工核对')
  }
  confirm(hub, p, pr)
  bind(hub.host, p)
}
