// Schemas and invalid() extracted from DeepSeek 8c32a9d app/{assessment,tools/main,tools/tool}.ts.
// Each Codex item commits independently, with fresh authorization and evaluation identity.
import { z } from 'zod'
import { wordCount, IM_WORDS, NOTE_WORDS } from './infra/text.ts'
import { latestAssignment, reasonText, type Decision } from './core/index.ts'
import { tool } from './codex.ts'
import type { InboxEngine } from './inbox.ts'
import type { Store } from './store.ts'
const RoutingNoteSchema = z
  .string()
  .trim()
  .refine(
    (text) => wordCount(text) <= NOTE_WORDS,
    `Routing note must not exceed ${NOTE_WORDS} words (Chinese uses word segmentation). Shorten it; do not split it across deliveries.`,
  )
  .describe(
    `Optional routing background or explicit human constraint, at most ${NOTE_WORDS} words. Never add implementation instructions or replace the original source.`,
  )
export const WorktreeNameSchema = z
  .string()
  .max(32)
  .regex(
    /^[a-z]+(?:-[a-z0-9]+){0,3}$/,
    'Use 1–4 short English words in lowercase kebab-case, at most 32 characters',
  )
  .describe(
    'Meaningful short English ticket name, e.g. fix-plan-color. Translate Chinese titles into English; no Chinese, pinyin or generic ticket names. 1–4 lowercase words in kebab-case, at most 32 characters.',
  )
export const AcknowledgementSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (text) => wordCount(text) <= IM_WORDS,
    `An acknowledgement has at most ${IM_WORDS} words (Chinese uses word segmentation); write one short sentence.`,
  )
const RouteItemSchema = z
  .object({
    kind: z.enum(['accept', 'attach', 'ignore', 'stop']),
    trigger_id: z
      .string()
      .describe("The candidate card's trigger_id; deciding it decides its batch."),
    ticket_id: z.string().nullish().describe('attach and stop: the ticket.'),
    title: z
      .string()
      .nullish()
      .describe(
        'accept: a short label of at most 200 characters describing the original request; no added requirements or implementation advice.',
      ),
    worktree_name: z
      .string()
      .nullish()
      .describe(`accept: ${WorktreeNameSchema.description ?? ''}`),
    acknowledgement: z
      .string()
      .nullish()
      .describe(
        `accept: one brief sentence of at most ${IM_WORDS} words naming the concrete change and intended result in the source language. It is posted as a reply to the original source on acceptance, so do not quote the source; quote an earlier proposal briefly only when the trigger merely confirms it and the sentence does not already state it. No generic I will handle it.`,
      ),
    note: z
      .string()
      .nullish()
      .describe(`accept and attach: ${RoutingNoteSchema.description ?? ''}`),
    reason: z
      .string()
      .nullish()
      .describe('ignore and stop: why, at most 500 characters; an ignore needs it.'),
  })
  .strict()
type RouteItem = z.infer<typeof RouteItemSchema>
type Kind = RouteItem['kind']
type Field = Exclude<keyof RouteItem, 'kind' | 'trigger_id'>
/** Each field's check, the kinds whose items read it and those that need it; an item of another kind leaves it unread. */
const FIELDS: Record<Field, { check: z.ZodType; reads: readonly Kind[]; needs: readonly Kind[] }> =
  {
    ticket_id: { check: z.string(), reads: ['attach', 'stop'], needs: ['attach', 'stop'] },
    title: { check: z.string().max(200), reads: ['accept'], needs: ['accept'] },
    worktree_name: { check: WorktreeNameSchema, reads: ['accept'], needs: ['accept'] },
    acknowledgement: { check: AcknowledgementSchema, reads: ['accept'], needs: ['accept'] },
    note: { check: RoutingNoteSchema, reads: ['accept', 'attach'], needs: [] },
    reason: { check: z.string().max(500), reads: ['ignore', 'stop'], needs: ['ignore'] },
  }
/** Why an item cannot run: a field its kind needs is missing, or one it reads breaks its limit. */
function invalid(item: RouteItem): string | undefined {
  for (const [field, { check, reads, needs }] of Object.entries(FIELDS) as [
    Field,
    (typeof FIELDS)[Field],
  ][]) {
    const value = item[field]
    if (!reads.includes(item.kind)) continue
    if (value === undefined || value === null || value.trim() === '') {
      if (needs.includes(item.kind)) return `${item.kind} needs ${field}`
      continue
    }
    const checked = check.safeParse(value)
    if (!checked.success) return `${field}: ${checked.error.issues[0]?.message ?? 'invalid'}`
  }
  return undefined
}
export const batchRoute = tool(
  'orchestrator_route_batch',
  'Decide offered cards independently. Accept needs title, worktree_name (1-4 lowercase English words joined by hyphens, <=32 characters), acknowledgement (<=100 words). Attach/stop need ticket_id. Ignore needs reason. Optional note <=30 words. Use null for unused fields.',
  {
    decisions: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        additionalProperties: false,
        required: Object.keys(RouteItemSchema.shape),
        properties: Object.fromEntries(
          Object.keys(RouteItemSchema.shape).map((k) => [
            k,
            k === 'kind'
              ? { type: 'string', enum: ['accept', 'attach', 'stop', 'ignore'] }
              : k === 'trigger_id'
                ? { type: 'string' }
                : { type: ['string', 'null'] },
          ]),
        ),
      },
    },
  },
)
type Card = NonNullable<ReturnType<InboxEngine['candidate']>>
export function names(text: string): string[] {
  return text.match(/(?<![a-zA-Z0-9])[a-f0-9]{32}(?![a-zA-Z0-9])/g) ?? []
}
function applyRoute(
  engine: InboxEngine,
  card: Card,
  item: RouteItem,
  db: Store,
  deliver?: (id: string) => void,
) {
  return db.atomic(() => {
    const c = engine.candidate(item.trigger_id)
    if (
      !c ||
      c.evalId !== card.evalId ||
      c.policyVersion !== card.policyVersion ||
      c.policyVersion !== engine.authorization.policy.version ||
      c.strength === 'inferred'
    )
      throw Error('研判已过期')
    const requests = engine.authorization.requests(c)
    if (!requests.length) throw Error('未授权')
    const evalId = c.evalId,
      reason = item.reason?.trim() || 'explicit request'
    let decision: Decision
    if (item.kind === 'accept') {
      decision = engine.decide(item.trigger_id, {
        kind: 'accept',
        evalId,
        reason,
        title: item.title!.trim(),
        scope: requests.map((t) => t.text).join('\n'),
        name: item.worktree_name ?? undefined,
        acknowledgement: item.acknowledgement?.trim(),
        note: item.note?.trim() || undefined,
      })
      if (decision.kind === 'accept' && decision.ticketId) deliver?.(decision.ticketId)
    } else if (item.kind === 'ignore') {
      decision = engine.decide(item.trigger_id, { kind: 'ignore', evalId, reason })
    } else {
      const id = item.ticket_id!
      const named = requests.filter((t) => names(t.text).includes(id))
      const offered = card.tickets.find((t) => t.id === id)
      const current = c.tickets.find((t) => t.id === id)
      if (
        named.length !== 1 ||
        db.triggers.disposition(named[0].id)?.handbacks?.some((h) => h.ticketId === id) ||
        !offered ||
        !current ||
        !engine.authorization.permits(current)
      )
        throw Error('无效或未授权的目标')
      // A delayed card must not act on a retry or reopen after a concurrent stop.
      if (
        latestAssignment(offered)?.id !== latestAssignment(current)?.id ||
        offered.ended?.at !== current.ended?.at
      )
        throw Error('目标工单状态已变化，请重新研判')
      if (item.kind === 'attach') {
        engine.attach(id, named[0].id, item.note?.trim() || undefined)
        deliver?.(id)
        return { ok: true, decision: 'attach', ticket_id: id }
      }
      if (c.triggers.length !== 1) throw Error('停止必须单独提出')
      decision = engine.decide(item.trigger_id, { kind: 'stop', ticketId: id, evalId, reason })
    }
    // The Engine may settle a stale stop as ignore. Report that decision honestly.
    return {
      ok: decision.kind === item.kind,
      decision: decision.kind,
      reason: reasonText(decision.reason),
      ticket_id: decision.ticketId,
    }
  })
}

// Old tool calls have no worktree name or acknowledgement. Never treat model scope as authorization.
export function applyLegacy(
  engine: InboxEngine,
  card: Card,
  raw: unknown,
  db: Store,
  deliver: (id: string) => void,
) {
  const d = z
    .object({
      kind: RouteItemSchema.shape.kind,
      title: z.string().optional(),
      target: z.string().optional(),
      scope: z.string().optional(),
      reason: z.string().max(500),
    })
    .parse(raw)
  const item: RouteItem = {
    kind: d.kind,
    trigger_id: card.triggers[0].id,
    title: d.title,
    ticket_id: d.target,
    reason: d.reason,
    note: d.kind === 'attach' ? d.reason : undefined,
  }
  if (item.kind === 'accept') {
    if (!d.scope?.trim() || !d.title?.trim() || d.title.length > 200) throw Error('无效路由')
  } else {
    const problem = invalid(item)
    if (problem) throw Error(problem)
  }
  return applyRoute(engine, card, item, db, deliver)
}

export function applyBatch(
  engine: InboxEngine,
  cards: Card[],
  raw: unknown,
  db: Store,
  onPrimary: (id: string) => void,
) {
  const items = z.array(z.unknown()).min(1).max(20).parse(raw)
  const seen = new Set<string>()
  let decided = false
  const results = items.map((value, index) => {
    try {
      const item = RouteItemSchema.parse(value)
      const error = invalid(item)
      if (error) throw Error(error)
      const card = cards.find((c) => c.triggers[0].id === item.trigger_id)
      if (!card || seen.has(card.evalId)) throw Error('未提供或重复的候选')
      seen.add(card.evalId)
      const receipt = applyRoute(engine, card, item, db, card === cards[0] ? onPrimary : undefined)
      if (card === cards[0]) decided = true
      return { index, ...receipt }
    } catch (e) {
      return { index, ok: false, ticket_id: undefined, error: String(e).slice(0, 500) }
    }
  })
  return { decided, results }
}
