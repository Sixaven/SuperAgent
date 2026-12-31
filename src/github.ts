import { z } from 'zod'
import { ExecutorConfigSchema, RuleSchema } from './policy.ts'
import { round } from './sources/round.ts'
import { checkChanges } from './sources/ci.ts'
import type { Pull } from './sources/github-pull.ts'
import { sourceContext } from './sources/bridge.ts'
import { publish } from './publication.ts'
import { type Workspace } from './workspace.ts'
import type { Host } from './host.ts'
import { type Trigger } from './core/index.ts'

const roles = z.enum(['main', 'worker', 'feedback', 'observe'])
export const config = z
  .strictObject({
    executor: ExecutorConfigSchema.pick({ maxWorkers: true }).optional(),
    rules: z.array(RuleSchema).max(24).optional(),
    models: z.partialRecord(roles, z.string().trim().min(1).max(120)).optional(),
    promptAppend: z.partialRecord(roles, z.string().trim().min(1).max(2000)).optional(),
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
        notifications: z.boolean().default(false),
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
  limitedUntil = 0
  constructor(
    public host: Host,
    public cfg: Settings,
    private token: string,
  ) {
    if (!token) throw Error('启用 GitHub 需设置 SUPERAGENT_GITHUB_TOKEN')
  }
  async api(path: string, body?: unknown, signal?: AbortSignal, raw = false) {
    const res = await fetch('https://api.github.com/repos/' + this.cfg.repository + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + this.token,
        Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
        : AbortSignal.timeout(25000),
    })
    if (path.startsWith('/notifications?')) {
      const seconds = Number(res.headers.get('x-poll-interval'))
      if (Number.isFinite(seconds) && seconds > 0)
        this.next = Math.max(this.next, Date.now() + seconds * 1000)
    }
    if (!res.ok) {
      const delay = Number(res.headers.get('retry-after')) * 1000
      const reset =
        res.headers.get('x-ratelimit-remaining') === '0'
          ? Number(res.headers.get('x-ratelimit-reset')) * 1000
          : 0
      if (delay || reset || res.status === 429)
        this.limitedUntil = Math.max(this.limitedUntil, Date.now() + (delay || 60000), reset || 0)
      this.next = Math.max(this.next, this.limitedUntil)
      throw Error('GitHub HTTP ' + res.status + ' ' + path.split('?')[0])
    }
    return raw ? await res.text() : ((await res.json()) as any)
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
    return publish(this, w, summary)
  }
  ingest(t: Trigger) {
    if (!this.host.engine.authorization.accepts(t) || !t.text.trim()) return
    this.host.db.atomic(() => {
      this.host.engine.receive(t)
      if (typeof t.meta.number === 'number')
        sourceContext(this).threads.patch('github:' + t.meta.number, {
          number: t.meta.number,
          isPr: t.meta.isPr,
          url: t.url,
        })
    })
  }
  async poll() {
    if (Date.now() < this.next) return
    this.next = Date.now() + this.cfg.pollSeconds * 1000
    try {
      await round(this, true)
      this.failures = 0
    } catch (e) {
      this.failures++
      this.host.db.log('', String(e))
    }
  }
  async round() {
    return round(this)
  }
  async checks(sha: string, pr?: Pick<Pull, 'number' | 'user' | 'html_url'>, branch?: string) {
    return checkChanges(this, sha, pr, branch)
  }
}
