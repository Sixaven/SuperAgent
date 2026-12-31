// CI baseline and change rules adapted from DeepSeek src/sources/github.ts (8c32a9d).
import { key } from '../core/index.ts'
import type { Github } from '../github.ts'
import { sourceContext } from './bridge.ts'
import { ciCounts, ciFact, ciFailures, ciSummary, pullChecks } from './github-read.ts'
import { ciTrigger, branchCiTrigger } from './github-trigger.ts'
import type { Pull } from './github-pull.ts'

export async function checkChanges(
  hub: Github,
  sha: string,
  pr?: Pick<Pull, 'number' | 'user' | 'html_url'>,
  branch?: string,
) {
  if (!/^[a-f\d]{1,64}$/i.test(sha)) throw Error('CI 提交无效')
  const ctx = sourceContext(hub)
  const tally = { skipped: 0 }
  const snapshot = await pullChecks(ctx.commands, sha, tally)
  if (tally.skipped) throw Error('CI 返回不完整，保留上次快照')
  const { db, engine } = hub.host
  const counts = ciCounts(snapshot)
  db.atomic(() => {
    if (pr) {
      const number = pr.number
      const id = 'ci:pr:' + number
      const fingerprint = key(JSON.stringify(snapshot))
      const previous = db.get<{ fingerprint: string; revision: number }>('github', id)
      if (previous?.fingerprint === fingerprint) return
      const revision = previous?.fingerprint ? previous.revision + 1 : 0
      if (previous?.fingerprint)
        engine.receive(
          ciTrigger(
            pr,
            revision,
            ciSummary(snapshot, 'PR #' + number, 'github/pulls/' + number + '/checks'),
          ),
        )
      db.set('github', id, { fingerprint, revision })
      ctx.threads.describe('github:' + number, { facts: { ci: ciFact(counts) } })
    } else if (branch) {
      const previous = db.get<{ branch: string; failures: string[]; revision: number }>(
        'github',
        'branchCi',
      )
      const known = previous?.branch === branch ? previous.failures : undefined
      const failures = ciFailures(snapshot)
      const now = failures.length || !counts.running ? failures : (known ?? [])
      let revision = previous?.revision ?? 0
      if (known && JSON.stringify(now) !== JSON.stringify(known)) {
        revision++
        const summary = ciSummary(snapshot, branch, 'github/commits/' + sha + '/checks')
        engine.receive(
          branchCiTrigger(
            branch,
            sha,
            revision,
            summary,
            'https://github.com/' + hub.cfg.repository + '/commit/' + sha,
          ),
        )
        ctx.threads.describe('github:ci:' + branch, { facts: { ci: ciFact(counts) } })
      }
      db.set('github', 'branchCi', { branch, failures: now, revision })
    }
  })
}
