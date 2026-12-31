import type { Github } from '../github.ts'
import {
  CommentSchema,
  IssueSchema,
  commentTrigger,
  issueTrigger,
  pullTrigger,
  type PullRef,
} from './github-trigger.ts'
import { claimPull, observePull, readPull, type Pull } from './github-pull.ts'
import { cursorAt, pollThreads } from './poll.ts'
import { sourceContext } from './bridge.ts'

export type Stream = { cursor: string; attempts: number; due: number; error?: string }
type Kind = 'conversation' | 'inline' | 'review'
export async function round(hub: Github, scheduled = false) {
  const {
    host: { db },
    cfg: c,
  } = hub
  const ctx = sourceContext(hub)
  const stopped = () => hub.host.closing || hub.cfg !== c || hub.limitedUntil > Date.now()
  const until = cursorAt(new Date().toISOString())
  const legacy = db.get<string>('github', 'cursor')
  const errors: string[] = []
  // A failed page keeps its own checkpoint. Successful streams continue even during its retry delay.
  async function run(id: string, task: (since: string) => Promise<void>, initial = until) {
    if (stopped()) return
    const old = db.get<Stream>('githubStream', id)
    if (scheduled && old && old.due > Date.now()) return old.error
    const cursor = old?.cursor ?? initial
    if (!old) db.set('githubStream', id, { cursor, attempts: 0, due: 0 })
    try {
      await task(cursor)
      if (!stopped()) db.set('githubStream', id, { cursor: until, attempts: 0, due: 0 })
    } catch (e) {
      const attempts = (old?.attempts ?? 0) + 1
      const error = id + ' ' + String(e)
      errors.push(error)
      db.set('githubStream', id, {
        cursor,
        error,
        attempts,
        due: Date.now() + Math.min(3600000, 60000 * 2 ** (attempts - 1)),
      })
      return error
    }
  }
  const refs = new Map<number, PullRef>()
  const closedFollows = new Set<number>()
  const latestPull = new Map<number, Pull>()
  async function readState(number: number) {
    const pr = await readPull(ctx, number)
    latestPull.set(number, pr)
    return pr
  }
  function rebind(pr: Pull) {
    if (pr.state !== 'open' || pr.merged) return
    const key = 'github:' + pr.number
    const reopened = ctx.tickets
      .open()
      .filter((t) => t.follows?.some((f) => f.thread === key && f.closed))
    if (reopened.length === 1) claimPull(ctx, reopened[0].id, pr)
  }
  for (const t of db.tickets.list()) {
    for (const id of t.origin.triggerIds) {
      const trigger = db.triggers.get(id)
      if (trigger?.source !== 'github' || typeof trigger.meta.number !== 'number') continue
      const { number, kind } = trigger.meta
      if (kind === 'issue' || kind === 'pull' || kind === 'review' || kind === 'inline')
        refs.set(number, { number, isPr: kind !== 'issue' })
    }
    for (const f of t.follows ?? [])
      if (/^github:\d+$/.test(f.thread)) {
        const number = Number(f.thread.slice(7))
        if (f.closed) closedFollows.add(number)
        refs.set(number, { number, isPr: true })
      }
  }
  async function reference(number: number) {
    const known = refs.get(number)
    if (known) return known
    const meta = db.threads.get('github:' + number)?.meta
    if (typeof meta?.isPr === 'boolean') return { number, isPr: meta.isPr }
    const item = IssueSchema.parse(await hub.api('/issues/' + number))
    if (item.number !== number) throw Error('GitHub 讨论编号不符')
    const ref = { number, isPr: !!item.pull_request }
    refs.set(number, ref)
    ctx.threads.patch('github:' + number, ref)
    return ref
  }
  async function comments(path: string, kind: Kind, since: string, ref?: PullRef) {
    for await (const raw of hub.pages(path)) {
      if (stopped()) return
      const comment = CommentSchema.parse(raw)
      const number =
        ref?.number ?? Number((raw.issue_url ?? raw.pull_request_url)?.split('/').at(-1))
      if (!Number.isSafeInteger(number) || number < 1) throw Error('评论缺少来源编号')
      const at = Date.parse(comment.updated_at ?? comment.submitted_at ?? comment.created_at ?? '')
      if (!Number.isFinite(at) || at < Date.parse(since)) continue
      const target =
        ref ?? (kind === 'conversation' ? await reference(number) : { number, isPr: true })
      if (stopped()) return
      // A person's comment can wake a closed ticket synchronously. Restore its
      // reopened PR in the same transaction, before a worker can report ready.
      const trigger = commentTrigger(comment, target, kind, c.account)
      if (
        !target.isPr ||
        !closedFollows.has(number) ||
        !hub.host.engine.authorization.accepts(trigger)
      ) {
        hub.ingest(trigger)
        continue
      }
      const pr = latestPull.get(number) ?? (await readState(number))
      if (stopped()) return
      db.atomic(() => {
        hub.ingest(trigger)
        rebind(pr)
      })
    }
  }
  // Only read repository notifications, never mutate their read state.
  if (c.notifications) {
    const pending = new Map<number, string>()
    for (const item of db.list<{ number: number; since: string }>('githubRetry'))
      pending.set(item.number, item.since)
    await run(
      'repo:notifications',
      async (since) => {
        for await (const notification of hub.pages(
          '/notifications?all=true&since=' + encodeURIComponent(since),
        )) {
          const subject = notification.subject
          if (!['PullRequest', 'Issue'].includes(subject?.type)) continue
          const n = Number(subject.url?.split('/').at(-1))
          if (!Number.isSafeInteger(n) || n < 1) continue
          if (!pending.has(n)) {
            pending.set(n, since)
            db.set('githubRetry', String(n), { number: n, since })
          }
        }
      },
      legacy ?? until,
    )
    for (const [n, since] of pending) {
      if (stopped()) break
      const id = 'notification:' + n
      const failed = await run(
        id,
        async (start) => {
          const item = IssueSchema.parse(await hub.api('/issues/' + n))
          if (item.number !== n) throw Error('通知对象编号不匹配')
          const ref = { number: n, isPr: !!item.pull_request }
          refs.set(n, ref)
          if (stopped()) return
          if (Date.parse(item.created_at) >= Date.parse(start))
            hub.ingest((ref.isPr ? pullTrigger : issueTrigger)(item, c.account))
          if (ref.isPr) {
            const pr = await readState(n)
            if (stopped()) return
            await observePull(ctx, pr)
          }
          if (c.trackComments)
            await comments('/issues/' + n + '/comments?since=' + start, 'conversation', start, ref)
          if (ref.isPr && c.trackReviews) {
            await comments('/pulls/' + n + '/comments?since=' + start, 'inline', start, ref)
            await comments('/pulls/' + n + '/reviews', 'review', start, ref)
          }
        },
        since,
      )
      if (!failed && !stopped())
        db.atomic(() => {
          db.remove('githubRetry', String(n))
          db.remove('githubStream', id)
        })
    }
  } else db.remove('githubStream', 'repo:notifications')
  const streams: Record<string, boolean> = {
    issues: c.observeIssues,
    pulls: c.observePulls,
    comments: c.observeComments,
    inline: c.observeComments,
    branch: c.observeCi,
  }
  for (const [name, on] of Object.entries(streams)) {
    const id = 'repo:' + name
    if (!on) {
      db.remove('githubStream', id)
      continue
    }
    await run(
      id,
      async (since) => {
        if (name === 'comments')
          return comments('/issues/comments?since=' + since, 'conversation', since)
        if (name === 'inline') return comments('/pulls/comments?since=' + since, 'inline', since)
        if (name === 'branch') {
          const branch = (await hub.api('')).default_branch
          const head = await hub.api('/commits/' + encodeURIComponent(branch))
          if (!stopped()) await hub.checks(head.sha, undefined, branch)
          return
        }
        for await (const raw of hub.pages('/issues?state=all&since=' + since)) {
          if (stopped()) return
          const item = IssueSchema.parse(raw)
          const isPr = !!item.pull_request
          if (isPr !== (name === 'pulls') || Date.parse(item.created_at) < Date.parse(since))
            continue
          refs.set(item.number, { number: item.number, isPr })
          if (isPr && item.user.login.toLowerCase() === c.account.toLowerCase())
            await observePull(ctx, await readPull(ctx, item.number))
          hub.ingest((isPr ? pullTrigger : issueTrigger)(item, c.account))
        }
      },
      legacy ?? until,
    )
  }
  await pollThreads(ctx, 'github', stopped, async (thread) => {
    if (thread.ref.id.startsWith('ci:')) return
    const n = Number(thread.ref.id)
    if (!Number.isSafeInteger(n) || n < 1) throw Error('无效讨论编号')
    const failures: string[] = []
    async function part(kind: string, fn: (since: string) => Promise<void>) {
      const error = await run('thread:' + n + ':' + kind, fn, legacy ?? cursorAt(thread.createdAt))
      if (error) failures.push(error)
    }
    let ref: PullRef | undefined
    await part('info', async () => {
      ref = await reference(n)
    })
    if (ref) {
      const target = ref
      if (target.isPr)
        await part('pr', async () => {
          const pr = await readState(n)
          if (stopped()) return
          const closed = await observePull(ctx, pr)
          if (!closed) {
            rebind(pr)
            if (c.trackChecks) await part('checks', () => hub.checks(pr.head.sha, pr))
          }
        })
      if (c.trackComments)
        await part('conversation', (since) =>
          comments('/issues/' + n + '/comments?since=' + since, 'conversation', since, target),
        )
      if (target.isPr && c.trackReviews) {
        await part('review', (since) =>
          comments('/pulls/' + n + '/reviews', 'review', since, target),
        )
        await part('inline', (since) =>
          comments('/pulls/' + n + '/comments?since=' + since, 'inline', since, target),
        )
      }
    }
    if (failures.length) throw Error(failures.join('; '))
  })
  if (!errors.length && !stopped() && legacy) db.remove('github', 'cursor')
  if (errors.length) throw Error(errors.join('; '))
}
