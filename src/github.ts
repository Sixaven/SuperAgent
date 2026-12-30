import { z } from 'zod'
import {
  commentTrigger,
  issueTrigger,
  pullTrigger,
  ciTrigger,
  branchCiTrigger,
  CommentSchema,
  IssueSchema,
} from './sources/github-trigger.ts'
import { git, type Workspace } from './workspace.ts'
import type { Host } from './host.ts'
import { key, type Trigger } from './core/index.ts'

export const config = z
  .strictObject({
    evaluation: z.enum(['observe', 'off']).default('observe'),
    delivery: z.enum(['local', 'github']).default('local'),
    github: z
      .strictObject({
        repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
        account: z.string().trim().min(1),
        allowed: z.array(z.string().trim().min(1)).default([]),
        admission: z
          .partialRecord(
            z.enum(['issues', 'pulls', 'comments']),
            z.strictObject({ listedUnaddressed: z.enum(['inferred', 'ignore']) }),
          )
          .optional(),
        pollSeconds: z.number().int().min(60).max(3600).default(60),
        observeIssues: z.boolean().default(false),
        observePulls: z.boolean().default(false),
        observeComments: z.boolean().default(false),
        observeCi: z.boolean().default(false),
        trackChecks: z.boolean().default(true),
        trackReviews: z.boolean().default(true),
        trackComments: z.boolean().default(true),
      })
      .optional(),
  })
  .refine((c) => c.delivery !== 'github' || c.github, '缺少 github 配置')
export type Configuration = Omit<z.infer<typeof config>, 'evaluation'> & {
  evaluation?: 'observe' | 'off'
}
type Settings = NonNullable<z.infer<typeof config>['github']>
export class Github {
  next = 0
  failures = 0
  constructor(
    public host: Host,
    public cfg: Settings,
    private token: string,
  ) {
    if (!token) throw Error('启用 GitHub 需设置 SUPERAGENT_GITHUB_TOKEN')
  }
  async api(path: string, body?: unknown) {
    const res = await fetch('https://api.github.com/repos/' + this.cfg.repository + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + this.token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
    })
    if (!res.ok) {
      const delay = Number(res.headers.get('retry-after')) * 1000
      const reset =
        res.headers.get('x-ratelimit-remaining') === '0'
          ? Number(res.headers.get('x-ratelimit-reset')) * 1000
          : 0
      this.next = Math.max(this.next, Date.now() + (delay || 0), reset || 0)
      throw Error('GitHub HTTP ' + res.status + ' ' + path.split('?')[0])
    }
    return (await res.json()) as any
  }
  async *pages(path: string, field?: 'check_runs') {
    for (let page = 1; page <= 100; page++) {
      const response = await this.api(
        path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page,
      )
      const items = field ? response[field] : response
      if (!Array.isArray(items)) throw Error('GitHub 响应缺少分页数据')
      yield* items
      if (items.length < 100) return
    }
    throw Error('分页过多，保留游标')
  }
  async publish(w: Workspace, summary: string) {
    const check = () => {
      const ticket = this.host.db.tickets.get(w.id)
      if (!ticket || !this.host.engine.authorization.canPublish(ticket, this.cfg.repository))
        throw Error('GitHub 发布授权失效')
    }
    check()
    const origin = await git(w.path, 'remote', 'get-url', '--push', '--all', 'origin')
    const repo = this.cfg.repository.toLowerCase()
    if (
      ![
        'https://github.com/' + repo,
        'git@github.com:' + repo,
        'ssh://git@github.com/' + repo,
      ].includes(origin.toLowerCase().replace(/\.git$/, ''))
    )
      throw Error('origin 与配置不符')
    const [owner] = this.cfg.repository.split('/')
    const [previous] = await this.api(
      '/pulls?state=all&head=' + encodeURIComponent(owner + ':' + w.branch),
    )
    if (previous && (previous.state !== 'open' || previous.base.ref !== w.target))
      throw Error('旧 PR 已关闭或目标不同，请人工核对')
    check()
    await git(w.path, 'push', 'origin', 'HEAD:refs/heads/' + w.branch)
    check()
    const pr =
      previous ??
      (await this.api('/pulls', {
        title: this.host.get(w.id).title,
        body: summary,
        head: w.branch,
        base: w.target,
      }))
    this.host.db.log(w.id, pr.html_url)
    return String(pr.number)
  }
  ingest(t: Trigger) {
    if (!this.host.engine.authorization.accepts(t) || !t.text.trim()) return
    this.host.engine.receive(t)
  }
  async poll() {
    if (Date.now() < this.next) return
    this.next = Date.now() + this.cfg.pollSeconds * 1000
    try {
      await this.round()
      this.failures = 0
    } catch (e) {
      this.next = Math.max(this.next, Date.now() + Math.min(3600000, 60000 * 2 ** this.failures++))
      this.host.db.log('', String(e))
    }
  }
  async round() {
    const { cfg: c, host: h } = this
    const until = new Date(Date.now() - 5000).toISOString()
    const saved = h.db.get<string>('github', 'cursor')
    const since = saved ?? until
    if (!saved) h.db.set('github', 'cursor', since)
    const active = new Set<string>()
    const subscribedIssues = new Set<string>()
    for (const t of h.db.tickets.open()) {
      for (const id of t.origin.triggerIds) {
        const r = h.db.triggers.get(id)
        if (r?.source === 'github' && typeof r.meta.number === 'number') {
          if (r.meta.isPr) active.add(String(r.meta.number))
          else subscribedIssues.add(String(r.meta.number))
        }
      }
    }
    for (const t of h.db.tickets.open())
      for (const f of t.follows ?? [])
        if (!f.closed && /^github:\d+$/.test(f.thread)) active.add(f.thread.slice(7))
    if (c.observeIssues || c.observePulls) {
      for await (const raw of this.pages('/issues?state=open&since=' + since)) {
        const i = IssueSchema.parse(raw)
        if (Date.parse(i.created_at) < Date.parse(since)) continue
        if (i.pull_request ? c.observePulls : c.observeIssues)
          this.ingest((i.pull_request ? pullTrigger : issueTrigger)(i, c.account))
      }
    }
    const comments = async (
      path: string,
      kind: 'inline' | 'conversation' | 'review',
      number?: number,
    ) => {
      for await (const raw of this.pages(path)) {
        const n = number ?? Number((raw.issue_url ?? raw.pull_request_url)?.split('/').at(-1))
        if (!n || (!number && active.has(String(n)))) continue
        const trigger = commentTrigger(
          CommentSchema.parse(raw),
          { number: n, isPr: kind !== 'conversation' || !!number },
          kind,
          c.account,
        )
        if (Date.parse(trigger.at) < Date.parse(since)) continue
        this.ingest(trigger)
      }
    }
    if (c.observeComments) {
      await comments('/issues/comments?since=' + since, 'conversation')
      await comments('/pulls/comments?since=' + since, 'inline')
    }
    if (c.trackComments)
      for (const id of subscribedIssues) {
        if (!active.has(id))
          await comments('/issues/' + id + '/comments?since=' + since, 'conversation', Number(id))
      }
    for (const id of active) {
      const pr = await this.api('/pulls/' + id)
      if (pr.state === 'closed') {
        h.engine.threadClosed(
          { source: 'github', id },
          pr.merged ? 'merged' : 'closed',
          new Date().toISOString(),
        )
        continue
      }
      if (c.trackComments) await comments('/issues/' + id + '/comments', 'conversation', pr.number)
      if (c.trackReviews) {
        await comments('/pulls/' + id + '/reviews', 'review', pr.number)
        await comments('/pulls/' + id + '/comments', 'inline', pr.number)
      }
      if (c.trackChecks) await this.checks(pr.head.sha, pr)
    }
    if (c.observeCi) {
      const repo = await this.api('')
      const branch = repo.default_branch
      const head = await this.api('/commits/' + encodeURIComponent(branch))
      await this.checks(head.sha, undefined, branch)
    }
    h.db.set('github', 'cursor', until)
  }
  async checks(sha: string, pr?: any, branch?: string) {
    // Commit the check snapshot only after every page succeeds.
    const byId = new Map<number, [number, string, string | null]>()
    for await (const check of this.pages('/commits/' + sha + '/check-runs', 'check_runs')) {
      byId.set(check.id, [check.id, check.status, check.conclusion])
    }
    const facts = [...byId.values()].sort((a, b) => a[0] - b[0])
    const signature = key(sha, JSON.stringify(facts))
    const id = pr ? 'ci:pr:' + pr.number : 'ci:branch:' + branch
    const db = this.host.db
    if (db.get('github', id) === signature) return
    const failed = facts.filter(
      ([, , result]) => result && ['failure', 'timed_out', 'action_required'].includes(result),
    )
    const summary = 'CI ' + sha + ' ' + JSON.stringify({ checks: facts.length, failed })
    db.atomic(() => {
      db.set('github', id, signature)
      // One poll can see multiple PRs and multiple state transitions in the same millisecond.
      const rev = Math.max(Date.now(), (db.get<number>('github', id + ':revision') ?? 0) + 1)
      db.set('github', id + ':revision', rev)
      if (pr) {
        const seen = db.get<{ sha: string; ids: number[] }>('github', id + ':failures')
        const previous = new Set(seen?.sha === sha ? seen.ids : [])
        const failures = failed.map((f) => f[0])
        db.set('github', id + ':failures', { sha, ids: failures })
        if (failures.some((x) => !previous.has(x))) {
          this.host.engine.receive(ciTrigger(pr, rev, summary))
        }
      } else if (branch) {
        const t = branchCiTrigger(
          branch,
          sha,
          rev,
          summary,
          'https://github.com/' + this.cfg.repository + '/commit/' + sha,
        )
        this.host.engine.receive(t)
      }
      db.log('', summary)
    })
  }
}
