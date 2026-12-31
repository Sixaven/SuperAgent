import { policies } from './history.ts'
import type { Store } from './store.ts'
import type { Candidate, Engine, PolicyEffect, SourceScope, Ticket, Trigger } from './core/index.ts'
import {
  allowedSender,
  policyEffects,
  settingsPolicy,
  SettingsSchema,
  type Settings,
} from './policy.ts'
import type { Configuration } from './github.ts'

// DeepSeek 8c32a9d src/sources/github.ts, OBSERVED and scopeOf.
const OBSERVED = {
  issues: 'observeIssues',
  pulls: 'observePulls',
  comments: 'observeComments',
  ci: 'observeCi',
} as const
type Scope = keyof typeof OBSERVED
function scopeOf(meta: Record<string, unknown>): Scope | undefined {
  if (meta.ci === true) return typeof meta.branch === 'string' ? 'ci' : undefined
  if (meta.kind === 'issue') return 'issues'
  if (meta.kind === 'pull') return 'pulls'
  return meta.kind === 'conversation' || meta.kind === 'inline' || meta.kind === 'review'
    ? 'comments'
    : undefined
}

function scopeFor(settings: Settings): SourceScope {
  return {
    scope({ source, meta }) {
      if (source === 'local') return { listened: true, observed: false }
      const config = settings.policy.sources.github
      if (source !== 'github' || !config) return { listened: false, reason: 'disabled' }
      const row = scopeOf(meta)
      return {
        listened: true,
        observed: row !== undefined && config[OBSERVED[row]] === true,
        ...(row ? { row } : {}),
      }
    },
  }
}

function compile(options: Configuration) {
  const g = options.github
  // Keep delivery and observation boundaries in the version, but exclude polling and credentials.
  const local = { allowed: [{ id: 'operator' }], delivery: options.delivery }
  const github = g && {
    allowed: [...new Set(g.allowed.map((s) => s.trim().toLowerCase()))]
      .sort()
      .map((id) => ({ id })),
    admission: Object.fromEntries(
      Object.entries(g.admission ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    ),
    repository: g.repository,
    account: g.account,
    notifications: g.notifications,
    observeIssues: g.observeIssues,
    observePulls: g.observePulls,
    observeComments: g.observeComments,
    observeCi: g.observeCi,
    trackComments: g.trackComments,
    trackReviews: g.trackReviews,
    trackChecks: g.trackChecks,
  }
  const settings = SettingsSchema.parse({
    executor: options.executor,
    eval: { mode: options.evaluation ?? 'observe', timeoutSeconds: 180 },
    policy: { rules: options.rules ?? [], sources: { local, ...(github ? { github } : {}) } },
  })
  const scope = scopeFor(settings)
  const original = settingsPolicy(settings, scope)
  // Keep the same local membership boundary for resume, retry and fresh work.
  const policy: typeof original = {
    ...original,
    revalidate: (m) => !!allowedSender(settings, m.actor) && original.revalidate(m),
  }
  const target =
    options.delivery === 'github' && g ? JSON.stringify([g.repository, g.account]) : undefined
  return { settings, scope, policy, target }
}

export class Authorization {
  private active: ReturnType<typeof compile>
  private engine!: Engine
  constructor(
    private db: Store,
    options: Configuration,
  ) {
    this.active = compile(options)
  }
  get policy() {
    // An operator pause freezes Evals, without changing the authorization version.
    if (this.db.get('scheduler', 'paused')) return { ...this.active.policy, paused: true }
    return this.active.policy
  }
  get scope() {
    return this.active.scope
  }
  connect(engine: Engine) {
    this.engine = engine
    this.apply(this.active)
  }
  update(options: Configuration) {
    this.apply(compile(options))
  }
  private apply(next: ReturnType<typeof compile>) {
    const previous = this.active
    this.active = next
    try {
      this.db.atomic(() => {
        const old = this.db.get<Settings>('authorization', 'current')
        const before = old ? settingsPolicy(old, scopeFor(old)).version : 'local-1'
        const archive = policies(this.db)
        if (old && !archive.revision())
          archive.save((revision) => ({
            revision,
            source: 'internal',
            savedAt: new Date().toISOString(),
            settings: old,
            policyVersion: before,
            policyChanged: false,
            notified: [],
          }))
        if (before !== next.policy.version) {
          const tickets = this.db.tickets.open()
          const effects = old
            ? policyEffects(tickets, old, next.settings, scopeFor)
            : new Map<string, PolicyEffect>()
          // Explicit follow-ups survive upstream revalidation. Local GitHub access also requires current membership.
          for (const t of tickets) {
            if (!this.permits(t) && !effects.has(t.id))
              effects.set(t.id, { requesterAllowed: false, requester: t.mandate.actor })
          }
          this.engine.policyChanged(before, next.policy.version, effects)
          archive.save((revision) => ({
            revision,
            source: 'sync',
            savedAt: new Date().toISOString(),
            settings: next.settings,
            policyVersion: next.policy.version,
            policyChanged: true,
            notified: [...effects.keys()],
          }))
          this.db.set('authorization', 'current', next.settings)
        }
        // Recheck persisted follow-ups on restart too. The original trigger remains audit evidence.
        const withdraw = (id: string) => {
          const trigger = this.db.triggers.get(id)
          if (trigger && (!trigger.human || this.accepts(trigger))) return false
          if (!this.db.get('withdrawn', id)) this.db.set('withdrawn', id, true)
          return true
        }
        for (const relay of this.db.list<{ id: string }>('inbox')) {
          if (!relay.id.startsWith('followup:') || !withdraw(relay.id.slice('followup:'.length)))
            continue
          this.db.effects.cancel('relay', relay.id)
          this.db.remove('inbox', relay.id)
          // Keep an uncertain sending receipt for audit, without a replayable payload.
        }
        for (const t of this.db.tickets.open()) {
          for (const input of t.inputs) {
            if (input.kind === 'trigger' && input.human) withdraw(input.triggerId)
          }
          if (!this.permits(t)) {
            this.db.log(t.id, '授权复核未通过，停止工单')
            this.engine.stopTicket(t.id, '授权已失效，请重新提交')
          }
        }
      })
    } catch (e) {
      this.active = previous
      throw e
    }
  }
  describe() {
    const { settings, policy, target } = this.active
    return [
      '策略 ' + policy.version,
      '推断 ' + settings.eval.mode,
      '交付 ' + (target ?? 'local'),
      'GitHub 白名单 ' +
        (settings.policy.sources.github?.allowed.map((user) => user.id).join(', ') || '无'),
    ].join(' · ')
  }
  // The core retains every trigger in an evaluation for audit. Only explicit ones
  // can supply instructions, even when the whole evaluation is explicit.
  requests(c: Candidate) {
    return c.triggers.filter((t) => {
      if (!this.accepts(t)) return false
      const gate = this.policy.gate(t, c.thread, c.tickets)
      return gate.admissible && gate.strength === 'explicit'
    })
  }
  goals(ticket: Ticket) {
    return ticket.origin.triggerIds.flatMap((id) => {
      const t = this.db.triggers.get(id)
      return t && this.accepts(t) && (t.addressed || ticket.mandate.basis.via === 'followup')
        ? [t.text]
        : []
    })
  }
  get settings() {
    return this.active.settings
  }
  sourceAllowed(source: string, id: string) {
    return !!allowedSender(this.active.settings, { source, id })
  }
  accepts(t: Trigger) {
    return (
      !this.db.get('withdrawn', t.id) &&
      t.actor.source === t.source &&
      t.human &&
      !!allowedSender(this.active.settings, t.actor)
    )
  }
  record(t: Trigger) {
    if (this.active.target) this.db.set('publishGrant', t.id, this.active.target)
  }
  permits(t: Ticket) {
    const m = t.mandate
    if (!this.policy.revalidate(m)) return false
    // Legacy GitHub mandates did not distinguish observation from explicit authorization.
    if (
      m.actor.source === 'github' &&
      m.basis.via === 'listed' &&
      !this.db.triggers.get(t.origin.triggerId)?.addressed
    )
      return false
    return true
  }
  canPublish(t: Ticket, repo?: string) {
    return (
      !t.ended &&
      this.permits(t) &&
      (!repo || this.active.settings.policy.sources.github?.repository === repo) &&
      !!this.active.target &&
      t.origin.triggerIds.every((id) => this.db.get('publishGrant', id) === this.active.target)
    )
  }
}
