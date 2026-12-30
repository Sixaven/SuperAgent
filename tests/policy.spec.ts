// DeepSeek 8c32a9d tests/policy.spec.ts. Preserve the test cases with an in-memory
// scope fixture in place of the Cordis source registry. No external channel is loaded.
import { describe, expect, it } from 'vitest'
import {
  SettingsSchema,
  assessmentOutcome,
  policyEffects,
  settingsPolicy,
  policyVersion,
  allowedSender,
  anyoneAllowed,
  type Settings,
} from '../src/policy.ts'
import type { MandateBasis } from '../src/core/index.ts'
import type { Thread, Ticket, Trigger } from '../src/core/index.ts'

const MEMBER = 'ou_alice'
const CHAT = 'oc_team'
const OBSERVED = 'oc_1111111111111111111111111111'
const feishuSource = (
  config: { chats: { chatId: string; listen: 'mentions' | 'all' }[]; directMessages: boolean },
  enabled = true,
) => ({ enabled, config })
const base = SettingsSchema.parse({
  policy: {
    sources: {
      feishu: { allowed: [{ id: MEMBER, name: 'Alice' }], syncChat: CHAT },
      github: { allowed: [{ id: 'Alice' }] },
    },
  },
  eval: { mode: 'auto' },
  sources: {
    feishu: feishuSource({
      chats: [
        { chatId: CHAT, listen: 'mentions' },
        { chatId: OBSERVED, listen: 'all' },
      ],
      directMessages: true,
    }),
  },
})
function setup(settings: Settings = base) {
  const sources: import('../src/core/index.ts').SourceScope = {
    scope({ source, meta }) {
      if (source === 'github') return { listened: true, observed: false }
      const cfg = settings.sources.feishu?.config
      if (meta.direct && cfg?.directMessages) return { listened: true, observed: false }
      const row = (cfg?.chats as { chatId: string; listen: string }[])?.find(
        (c) => c.chatId === meta.chatId,
      )
      return row
        ? { listened: true, observed: row.listen === 'all', row: row.chatId }
        : { listened: false, reason: 'disabled' }
    },
  }
  return { sources, policy: settingsPolicy(settings, sources), version: policyVersion(settings) }
}
const { sources, policy } = setup()
const thread = (subscriptions: string[] = []): Thread => ({
  key: 'feishu:x',
  ref: { source: 'feishu', id: 'x' },
  createdAt: '',
  subscriptions,
  correlated: [],
  pending: [],
  meta: {},
})
const feishu = (
  overrides: Partial<Trigger> & { meta?: Record<string, unknown> } = {},
): Trigger => ({
  id: 't',
  source: 'feishu',
  threads: [{ source: 'feishu', id: 'x' }],
  actor: { source: 'feishu', id: MEMBER },
  human: true,
  at: '',
  text: 'hi',
  addressed: 'mention',
  meta: { chatId: CHAT, direct: false, mentioned: true },
  ...overrides,
})
const unaddressed = (overrides: Partial<Trigger> = {}): Trigger => {
  const { addressed: _addressed, ...rest } = feishu(overrides)
  return rest
}
const github = (login: string, addressed?: 'mention'): Trigger => ({
  id: 'g',
  source: 'github',
  threads: [{ source: 'github', id: '1' }],
  actor: { source: 'github', id: login },
  human: true,
  at: '',
  text: 'x',
  ...(addressed ? { addressed } : {}),
  meta: { number: 1, isPr: true },
})
const ticket = {
  id: 'ticket',
  ended: { at: '', by: 'executor', reason: 'closed', outcome: 'closed' },
} as Ticket
describe('gate', () => {
  it("grants explicit strength when the sender is allowed in its Source's part and the Source marked the Trigger addressed", () => {
    expect(policy.gate(feishu(), thread(), [])).toMatchObject({
      admissible: true,
      strength: 'explicit',
      basis: {
        via: 'addressed',
        source: 'feishu',
        sender: 'Alice',
        addressed: 'mention',
        scope: { chatId: CHAT },
      },
    })
    expect(
      policy.gate(
        feishu({ addressed: 'direct', meta: { chatId: 'p2p', direct: true, mentioned: false } }),
        thread(),
        [],
      ),
    ).toMatchObject({ admissible: true, strength: 'explicit', basis: { addressed: 'direct' } })
    // GitHub logins compare without case; the entry's id names the sender when it has no display name.
    expect(policy.gate(github('alice', 'mention'), thread(), [])).toMatchObject({
      admissible: true,
      strength: 'explicit',
      basis: { source: 'github', sender: 'Alice' },
    })
  })
  it("checks each Source's own list: a Feishu id allows nothing on GitHub", () => {
    expect(policy.gate(github(MEMBER, 'mention'), thread(), [])).toEqual({
      admissible: false,
      reason: 'not_a_member',
    })
    expect(allowedSender(base, { source: 'github', id: 'ALICE' })).toEqual({ id: 'Alice' })
    expect(allowedSender(base, { source: 'feishu', id: 'Alice' })).toBeUndefined()
    expect(anyoneAllowed(base)).toBe(true)
    expect(anyoneAllowed(SettingsSchema.parse({}))).toBe(false)
  })
  it('assesses follow-ups on Threads with Tickets, explicit from an allowed sender and inferred from anyone else', () => {
    const quiet = { meta: { chatId: CHAT, direct: false, mentioned: false } }
    expect(
      policy.gate(
        unaddressed({ ...quiet, actor: { source: 'feishu', id: 'ou_guest' } }),
        thread(['ticket']),
        [],
      ),
    ).toMatchObject({ admissible: true, strength: 'inferred', basis: { via: 'followup' } })
    expect(policy.gate(unaddressed(quiet), thread(['ticket']), [])).toMatchObject({
      admissible: true,
      strength: 'explicit',
      basis: { via: 'followup', sender: 'Alice' },
    })
    expect(policy.gate(github('someone'), thread(), [ticket])).toMatchObject({
      admissible: true,
      strength: 'inferred',
    })
    // A Thread a ticket follows only for context lends no follow-up: the admission table decides, as on any Thread.
    const context = { ...thread(['ticket']), context: ['ticket'] }
    expect(policy.gate(unaddressed(quiet), context, [ticket])).toMatchObject({ admissible: false })
  })
  it("infers strength for allowed senders' messages the Source observes, unless Eval is off", () => {
    const observed = unaddressed({ meta: { chatId: OBSERVED, direct: false, mentioned: false } })
    expect(policy.gate(observed, thread(), [])).toMatchObject({
      admissible: true,
      strength: 'inferred',
      basis: { via: 'admission', observation: { mode: 'auto' } },
    })
    expect(
      setup({ ...base, eval: { ...base.eval, mode: 'off' } }).policy.gate(observed, thread(), []),
    ).toEqual({ admissible: false, reason: 'no_mention' })
  })
  it("admits no direct message from a sender the Source's part does not allow, not even as a follow-up", () => {
    expect(
      policy.gate(
        feishu({
          actor: { source: 'feishu', id: 'ou_guest' },
          addressed: 'direct',
          meta: { chatId: 'p2p', direct: true, mentioned: false },
        }),
        thread(['ticket']),
        [],
      ),
    ).toEqual({ admissible: false, reason: 'not_a_member' })
  })
  it('rejects automated messages, unknown senders without a Thread, and allowed senders who did not address the agent', () => {
    expect(policy.gate(feishu({ human: false }), thread(), [])).toEqual({
      admissible: false,
      reason: 'not_human',
    })
    expect(
      policy.gate(feishu({ actor: { source: 'feishu', id: 'ou_guest' } }), thread(), []),
    ).toEqual({ admissible: false, reason: 'not_a_member' })
    expect(
      policy.gate(
        unaddressed({ meta: { chatId: CHAT, direct: false, mentioned: false } }),
        thread(),
        [],
      ),
    ).toEqual({ admissible: false, reason: 'no_mention' })
  })
})
describe('revalidating a Mandate from the admission table', () => {
  type Cell = 'listedUnaddressed' | 'unlistedAddressed' | 'unlistedUnaddressed'
  const cells: Cell[] = ['listedUnaddressed', 'unlistedAddressed', 'unlistedUnaddressed']
  const SENDER = 'ou_sender'
  const origins: { cell: Cell; strength: 'explicit' | 'inferred' }[] = [
    { cell: 'listedUnaddressed', strength: 'inferred' },
    { cell: 'unlistedAddressed', strength: 'explicit' },
    { cell: 'unlistedAddressed', strength: 'inferred' },
    { cell: 'unlistedUnaddressed', strength: 'inferred' },
  ]
  const cases = origins.flatMap((origin) =>
    [true, false].flatMap((listed) =>
      (['off', 'observe', 'auto'] as const).flatMap((mode) =>
        [true, false].flatMap((rule) =>
          (['all', 'mentions', 'none'] as const).flatMap((scope) =>
            [true, false].map((holds) => ({ ...origin, listed, mode, rule, scope, holds })),
          ),
        ),
      ),
    ),
  )
  /** docs/002: the Thread must still be received; a listed sender who addresses the agent is explicit; a sender listed since takes the listed cell. */
  function expected({
    cell,
    strength,
    listed,
    mode,
    rule,
    scope,
    holds,
  }: (typeof cases)[number]): boolean {
    if (scope === 'none') return false
    if (cell === 'unlistedAddressed' && listed) return true
    const now = cell === 'unlistedUnaddressed' && listed ? 'listedUnaddressed' : cell
    if ((now === 'listedUnaddressed' && !listed) || !holds) return false
    return strength === 'explicit' || (mode === 'auto' && rule)
  }
  it.each(cases)(
    '$cell ($strength), listed now $listed, mode $mode, rule on $rule, chat receives $scope, cell holds $holds',
    (item) => {
      // The row gives each cell the strength the Mandate was accepted with, or, when it no longer holds, ignore.
      const grant = (cell: Cell) =>
        !item.holds ? 'ignore' : cell === 'unlistedAddressed' ? item.strength : 'inferred'
      const chats = item.scope === 'none' ? [] : [{ chatId: CHAT, listen: item.scope }]
      const settings = SettingsSchema.parse({
        eval: { mode: item.mode },
        sources: { feishu: feishuSource({ chats, directMessages: true }) },
        policy: {
          rules: [{ id: 'copy', name: 'Copy', enabled: item.rule, instruction: 'x' }],
          sources: {
            feishu: {
              allowed: item.listed ? [{ id: SENDER }] : [],
              admission: { [CHAT]: Object.fromEntries(cells.map((cell) => [cell, grant(cell)])) },
            },
          },
        },
      })
      const addressed = item.cell === 'unlistedAddressed'
      const observed =
        item.strength === 'inferred'
          ? { observation: { mode: 'auto' as const }, rules: ['copy'] }
          : {}
      const basis: MandateBasis = {
        via: 'admission',
        source: 'feishu',
        scope: { chatId: CHAT, direct: false, mentioned: addressed },
        row: CHAT,
        cell: item.cell,
        ...(addressed ? { addressed: 'mention' as const } : {}),
        ...observed,
      }
      const mandate = {
        strength: item.strength,
        policyVersion: 'v',
        basis,
        actor: { source: 'feishu', id: SENDER },
        scope: '',
      }
      expect(setup(settings).policy.revalidate(mandate)).toBe(expected(item))
    },
  )
})
describe('revalidate and version', () => {
  it('keeps explicit Mandates while the sender stays allowed and the Source still listens, and rule Mandates only while auto mode and the rules hold', () => {
    const basis: MandateBasis = {
      via: 'addressed',
      source: 'feishu',
      scope: { chatId: CHAT, direct: false },
      sender: 'Alice',
      addressed: 'mention',
    }
    const mandate = {
      strength: 'explicit' as const,
      policyVersion: 'v',
      basis,
      actor: { source: 'feishu', id: MEMBER },
      scope: '',
    }
    expect(policy.revalidate(mandate)).toBe(true)
    const nobody = { ...base, policy: { ...base.policy, sources: {} } }
    expect(setup(nobody).policy.revalidate(mandate)).toBe(false)
    const silent = {
      ...base,
      sources: { feishu: feishuSource({ chats: [], directMessages: true }) },
    }
    expect(setup(silent).policy.revalidate(mandate)).toBe(false)
    // A Mandate from before the gate recorded how it admitted a Trigger holds while its sender is listed and the Source listens.
    const listed: MandateBasis = {
      via: 'listed',
      source: 'feishu',
      scope: { chatId: CHAT, direct: false },
      sender: 'Alice',
    }
    expect(setup(silent).policy.revalidate({ ...mandate, basis: listed })).toBe(false)
    expect(policy.revalidate({ ...mandate, basis: listed })).toBe(true)
    const inferred = {
      ...mandate,
      strength: 'inferred' as const,
      basis: { via: 'listed', observation: {}, rules: ['copy'] } satisfies MandateBasis,
    }
    expect(policy.revalidate(inferred)).toBe(true)
    expect(
      setup({ ...base, eval: { ...base.eval, mode: 'observe' } }).policy.revalidate(inferred),
    ).toBe(false)
    expect(
      setup({
        ...base,
        policy: {
          ...base.policy,
          rules: base.policy.rules.map((rule) => ({ ...rule, enabled: rule.id !== 'copy' })),
        },
      }).policy.revalidate(inferred),
    ).toBe(false)
    expect(setup(nobody).policy.revalidate({ ...mandate, basis: { via: 'followup' } })).toBe(true)
  })
  it("changes the Policy version for rules, accept mode and the Sources' parts, not for pause, concurrency, models or Source configuration", () => {
    const version = setup().version
    expect(
      setup({
        ...base,
        paused: true,
        executor: { ...base.executor, maxWorkers: 9 },
        eval: { ...base.eval, timeoutSeconds: 300 },
        sources: { ...base.sources, github: { enabled: true, config: { pollSeconds: 600 } } },
      }).version,
    ).toBe(version)
    expect(
      setup({ ...base, sources: { feishu: feishuSource({ chats: [], directMessages: false }) } })
        .version,
    ).toBe(version)
    expect(setup({ ...base, eval: { ...base.eval, mode: 'off' } }).version).not.toBe(version)
    expect(
      setup({
        ...base,
        policy: {
          ...base.policy,
          sources: { ...base.policy.sources, github: { allowed: [], admission: {} } },
        },
      }).version,
    ).not.toBe(version)
  })
})
describe('assessment outcomes', () => {
  const settings = (mode: 'auto' | 'observe') => {
    const parsed = SettingsSchema.parse({})
    return { ...parsed, eval: { ...parsed.eval, mode } }
  }
  const direction = {
    implementation_requested: true,
    target_basis: 'specified',
    requires_design_decision: false,
    evidence: 'asked',
  }
  const judged = (current: ReturnType<typeof settings>, matched: boolean) =>
    current.policy.rules
      .filter((rule) => rule.enabled)
      .map((rule) => ({ rule_id: rule.id, matched, reason: 'judged' }))
  const accept = (current: ReturnType<typeof settings>, matched = true) => ({
    decision: 'accept' as const,
    rule_assessments: judged(current, matched),
    direction,
    title: 'Fix',
    scope: 'small',
    reason: 'asked',
    intent_evidence: 'quote',
    worktree_name: 'fix-copy',
  })
  it('accepts an inferred candidate on its matched rules in auto mode only, and the Policy admits only enabled matched rules', () => {
    const auto = settings('auto')
    const outcome = assessmentOutcome(accept(auto), auto, 'inferred')
    expect(outcome).toMatchObject({
      kind: 'accept',
      rules: auto.policy.rules.filter((rule) => rule.enabled).map((rule) => rule.id),
      name: 'fix-copy',
    })
    expect(
      assessmentOutcome(accept(settings('observe')), settings('observe'), 'inferred'),
    ).toMatchObject({
      kind: 'ignore',
      reason: { code: 'observed', values: { text: 'asked' } },
      audit: { would_accept: true },
    })
    expect(assessmentOutcome(accept(auto, false), auto, 'inferred')).toMatchObject({
      kind: 'ignore',
      reason: { code: 'noRuleMatched' },
    })
    expect(() =>
      assessmentOutcome({ ...accept(auto), rule_assessments: [] }, auto, 'inferred'),
    ).toThrow('Exactly one assessment for every enabled rule')
    expect(() =>
      assessmentOutcome({ ...accept(auto), intent_evidence: null }, auto, 'inferred'),
    ).toThrow('Acceptance requires intent_evidence')
    const scope = { scope: () => ({ listened: true as const, observed: true }) }
    const enabled = auto.policy.rules.find((rule) => rule.enabled)!.id
    expect(settingsPolicy(auto, scope).admitsInferred([enabled])).toBe(true)
    expect(settingsPolicy(auto, scope).admitsInferred(['unknown'])).toBe(false)
    expect(settingsPolicy(auto, scope).admitsInferred([])).toBe(false)
    expect(settingsPolicy(settings('observe'), scope).admitsInferred([enabled])).toBe(false)
  })
})
describe('rule judgements', () => {
  it('refuses an assessment that judges one enabled rule twice and leaves another unjudged', () => {
    const parsed = SettingsSchema.parse({
      eval: { mode: 'auto' },
      policy: {
        rules: [
          { id: 'copy', name: 'Copy', enabled: true, instruction: 'Fix typos.' },
          { id: 'visual', name: 'Visual', enabled: true, instruction: 'Fix colors.' },
        ],
      },
    })
    const direction = {
      implementation_requested: true,
      target_basis: 'specified',
      requires_design_decision: false,
      evidence: 'asked',
    }
    const assessment = {
      decision: 'accept' as const,
      direction,
      title: 'Fix',
      scope: 'small',
      reason: 'asked',
      intent_evidence: 'quote',
      rule_assessments: [
        { rule_id: 'copy', matched: true, reason: 'typo' },
        { rule_id: 'copy', matched: false, reason: 'again' },
      ],
    }
    expect(() => assessmentOutcome(assessment, parsed, 'inferred')).toThrow(
      'Exactly one assessment for every enabled rule',
    )
    const once = {
      ...assessment,
      rule_assessments: [
        assessment.rule_assessments[0]!,
        { rule_id: 'visual', matched: false, reason: 'no colors' },
      ],
    }
    expect(assessmentOutcome(once, parsed, 'inferred')).toMatchObject({
      kind: 'accept',
      rules: ['copy'],
    })
  })
})
describe('policy effects', () => {
  const scope = () => ({ scope: () => ({ listened: true as const, observed: true }) })
  const base = SettingsSchema.parse({
    policy: {
      rules: [
        { id: 'copy', name: 'Copy', enabled: true, instruction: 'Fix typos.' },
        { id: 'visual', name: 'Visual', enabled: true, instruction: 'Fix colors.' },
      ],
      sources: { feishu: { allowed: [{ id: 'ou_alice' }] } },
    },
  })
  const ticket = (id: string, mandate: object) => ({ id, mandate }) as unknown as Ticket
  const inferred = ticket('t1', {
    strength: 'inferred',
    actor: { source: 'feishu', id: 'ou_guest' },
    basis: { via: 'listed', rules: ['copy'] },
  })
  const explicit = ticket('t2', {
    strength: 'explicit',
    actor: { source: 'feishu', id: 'ou_alice' },
    basis: { via: 'listed', source: 'feishu' },
  })
  it('tells a ticket how a change bears on it, and leaves the others alone', () => {
    const rules = (copy: object, visual: object = {}) => ({
      ...base,
      policy: {
        ...base.policy,
        rules: [
          { ...base.policy.rules[0]!, ...copy },
          { ...base.policy.rules[1]!, ...visual },
        ],
      },
    })
    // A rule the ticket was not accepted under changes nothing for it.
    expect(
      policyEffects([inferred, explicit], base, rules({}, { enabled: false }), scope).size,
    ).toBe(0)
    expect(
      policyEffects([inferred], base, rules({ instruction: 'Fix typos only.' }), scope).get('t1'),
    ).toEqual({
      rules: [{ id: 'copy', name: 'Copy', change: 'changed', instruction: 'Fix typos only.' }],
    })
    expect(policyEffects([inferred], base, rules({ enabled: false }), scope).get('t1')).toEqual({
      rules: [{ id: 'copy', name: 'Copy', change: 'disabled' }],
    })
    // Another sender on the list, as a member sync adds, bears on no ticket; taking the requester off it does.
    const allowed = (list: { id: string }[]) => ({
      ...base,
      policy: {
        ...base.policy,
        sources: {
          ...base.policy.sources,
          feishu: { ...base.policy.sources.feishu!, allowed: list },
        },
      },
    })
    expect(
      policyEffects(
        [inferred, explicit],
        base,
        allowed([{ id: 'ou_alice' }, { id: 'ou_bob' }]),
        scope,
      ).size,
    ).toBe(0)
    expect(policyEffects([explicit], base, allowed([]), scope).get('t2')).toEqual({
      requesterAllowed: false,
      requester: { source: 'feishu', id: 'ou_alice' },
    })
  })
  it('tells an inferred ticket that inferred work is no longer accepted when the accept mode leaves auto, and names a bot it is for', () => {
    const auto = { ...base, eval: { ...base.eval, mode: 'auto' as const } }
    const observe = { ...base, eval: { ...base.eval, mode: 'observe' as const } }
    const rule = ticket('t3', {
      strength: 'inferred',
      actor: { source: 'feishu', id: 'ou_alice' },
      basis: { via: 'listed', source: 'feishu', rules: ['copy'], observation: {} },
    })
    const effects = policyEffects([rule, explicit], auto, observe, scope)
    // Not a sender's removal: the person who wrote it may still start work.
    expect(effects.get('t3')).toEqual({ proactive: false })
    expect(effects.has('t2')).toBe(false)
    const bot = ticket('t4', {
      strength: 'explicit',
      actor: { source: 'feishu', id: 'cli_ci_bot' },
      basis: { via: 'listed', source: 'feishu' },
    })
    const listed = {
      ...base,
      policy: {
        ...base.policy,
        sources: {
          ...base.policy.sources,
          feishu: { ...base.policy.sources.feishu!, allowed: [{ id: 'cli_ci_bot' }] },
        },
      },
    }
    expect(policyEffects([bot], listed, base, scope).get('t4')).toEqual({
      requesterAllowed: false,
      requester: { source: 'feishu', id: 'cli_ci_bot' },
    })
  })
  it("keeps an inferred follow-up's Mandate only while candidates become work and its rules are on, as any inferred one", () => {
    const followup = ticket('t5', {
      strength: 'inferred',
      actor: { source: 'feishu', id: 'ou_guest' },
      scope: '',
      basis: { via: 'followup', source: 'feishu', scope: { chatId: 'oc_team' }, rules: ['copy'] },
    })
    const mode = (value: 'auto' | 'observe' | 'off') => ({
      ...base,
      eval: { ...base.eval, mode: value },
    })
    const disabled = {
      ...mode('auto'),
      policy: {
        ...base.policy,
        rules: base.policy.rules.map((rule) => ({ ...rule, enabled: rule.id !== 'copy' })),
      },
    }
    expect(settingsPolicy(mode('auto'), scope()).revalidate(followup.mandate)).toBe(true)
    for (const settings of [mode('observe'), mode('off'), disabled])
      expect(settingsPolicy(settings, scope()).revalidate(followup.mandate)).toBe(false)
    expect(policyEffects([followup], mode('auto'), mode('observe'), scope).get('t5')).toEqual({
      proactive: false,
    })
    // An explicit follow-up holds whatever the mode.
    const explicitFollowup = ticket('t6', {
      ...followup.mandate,
      strength: 'explicit',
      actor: { source: 'feishu', id: 'ou_alice' },
    })
    expect(settingsPolicy(mode('off'), scope()).revalidate(explicitFollowup.mandate)).toBe(true)
  })
  it('revokes an inferred ticket whose cell weakens or whose candidates no longer become work, and reports a deleted rule disabled', () => {
    const chat = 'oc_1111111111111111111111111111'
    const table = (cell: 'inferred' | 'ignore', mode: 'auto' | 'observe' = 'auto') =>
      SettingsSchema.parse({
        ...base,
        eval: { ...base.eval, mode },
        policy: {
          ...base.policy,
          sources: {
            feishu: {
              ...base.policy.sources.feishu!,
              admission: { [chat]: { unlistedUnaddressed: cell } },
            },
          },
        },
      })
    const observed = () => ({
      scope: () => ({ listened: true as const, observed: true, row: chat }),
    })
    const proactive = ticket('t3', {
      strength: 'inferred',
      actor: { source: 'feishu', id: 'ou_guest' },
      scope: '',
      basis: {
        via: 'admission',
        cell: 'unlistedUnaddressed',
        source: 'feishu',
        scope: { chatId: chat },
        row: chat,
        rules: ['copy'],
        observation: { mode: 'auto' },
      },
    })
    expect(policyEffects([proactive], table('inferred'), table('inferred'), observed).size).toBe(0)
    // A weaker cell takes the work from its sender, whom the effect names; a mode change only stops inferred work.
    expect(
      policyEffects([proactive], table('inferred'), table('ignore'), observed).get('t3'),
    ).toEqual({ requesterAllowed: false, requester: { source: 'feishu', id: 'ou_guest' } })
    expect(
      policyEffects([proactive], table('inferred'), table('inferred', 'observe'), observed).get(
        't3',
      ),
    ).toEqual({ proactive: false })
    const deleted = {
      ...base,
      policy: { ...base.policy, rules: base.policy.rules.filter((rule) => rule.id !== 'visual') },
    }
    const visual = ticket('t4', {
      strength: 'explicit',
      actor: { source: 'feishu', id: 'ou_alice' },
      basis: { via: 'listed', source: 'feishu', rules: ['visual'] },
    })
    expect(policyEffects([visual], base, deleted, scope).get('t4')).toEqual({
      rules: [{ id: 'visual', name: 'Visual', change: 'disabled' }],
    })
  })
})
