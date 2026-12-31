// DeepSeek 8c32a9d assessment.ts, bound to one read-only Codex turn.
import { z } from 'zod'
import { oneShotThread, tool } from './codex.ts'
import { TextCache } from './app/cache.ts'
import { admissionContext } from './sources/admission-context.ts'
import { githubThreadContext } from './sources/github-read.ts'
import { sourceContext } from './sources/bridge.ts'
import {
  AdmissionDirectionSchema,
  RuleAssessmentSchema,
  assessmentOutcome,
  type Settings,
} from './policy.ts'
import type { Host } from './host.ts'
import type { Job } from './store.ts'
import type { Candidate } from './core/index.ts'

const judgement = z.strictObject({
  decision: z.enum(['accept', 'ignore', 'unavailable']),
  rule_assessments: z.array(RuleAssessmentSchema),
  direction: AdmissionDirectionSchema,
  title: z.string().max(200),
  scope: z.string().max(2000),
  reason: z.string().trim().min(1).max(700),
  intent_evidence: z.string().trim().max(700),
})
const read = tool('orchestrator_eval_read', 'Read the bounded source window by trigger id.', {
  trigger_id: { type: 'string' },
})
const decide = {
  ...tool(
    'orchestrator_eval_decide',
    'Record an observation only. Judge all enabled rules once.',
    {},
  ),
  inputSchema: z.toJSONSchema(judgement),
}
export async function observeCandidate(h: Host, j: Job, c: Candidate, settings: Settings) {
  const { server, engine, db } = h
  const rules = settings.policy.rules.filter((r) => r.enabled)
  const authorized = () =>
    engine.candidate(j.id)?.evalId === j.ref &&
    c.triggers.every((t) => engine.authorization.accepts(t))
  if (!authorized() || !rules.length || settings.eval.mode !== 'observe') {
    engine.decide(j.id, { kind: 'ignore', evalId: j.ref, reason: '仅观察，未收到明确授权' })
    return
  }
  return oneShotThread(server, h.repo, [read, decide], async (thread) => {
    if (!authorized()) return
    h.scheduler.check()
    const cache = new TextCache(96000)
    const cancel = new AbortController()
    let turn = '',
      decided = false
    const check = (id: string) => {
      if (
        !turn ||
        turn !== id ||
        decided ||
        !authorized() ||
        cancel.signal.aborted ||
        engine.authorization.policy.paused
      )
        throw Error('评估已失效')
    }
    server.handlers.set(thread, async (name, data, id) => {
      check(id)
      if (name === read.name) {
        const t = c.triggers.find((x) => x.id === data.trigger_id)
        if (!t || t.source !== 'github' || !h.github) throw Error('来源窗口不可用')
        const prior = cache.get(t.id)
        if (prior) return prior
        const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(10000)])
        const snapshot = await admissionContext(
          {
            messageId: githubThreadContext.messageId(t),
            read: (commands, part, cursor) =>
              githubThreadContext.read(commands, t, part, cursor, {}),
          },
          sourceContext(h.github).commands.withSignal(signal),
          3,
        )
        check(id)
        const { window, complete, status } = snapshot
        const entries = window.entries.map((e) => {
          const allowed =
            !e.message.deleted &&
            !e.message.bot &&
            engine.authorization.sourceAllowed('github', e.message.from)
          return {
            ...e,
            message: allowed
              ? { ...e.message, text: e.message.text.slice(0, 1500) }
              : { id: e.message.id, hidden: true },
          }
        })
        const result = JSON.stringify({ ...window, entries, complete, status })
        cache.set(t.id, result)
        return result
      }
      if (name !== decide.name) throw Error('仅允许只读评估')
      const a = judgement.parse(data)
      if (
        a.decision === 'accept' &&
        (!a.title.trim() ||
          !a.scope.trim() ||
          !a.intent_evidence ||
          !c.triggers.some((t) => t.text.includes(a.intent_evidence)))
      )
        throw Error('提案需标题、范围及请求原文证据')
      const outcome = assessmentOutcome(a, settings, 'inferred')
      if (outcome.kind === 'accept' || outcome.kind === 'stop') throw Error('观察不可执行')
      const receipt = engine.decide(j.id, { ...outcome, evalId: j.ref })
      decided = true
      h.committed(cancel)
      return JSON.stringify(receipt)
    })
    const clientUserMessageId = h.delivery.prepareBatch(thread, j.ref, [])
    try {
      await server.run(
        thread,
        h.prompts.observe +
          JSON.stringify({
            rules,
            requests: c.triggers.map((t) => ({ trigger_id: t.id, text: t.text.slice(0, 4000) })),
          }),
        (id) => {
          turn = id
          db.atomic(() => {
            db.set('assessing', j.ref, { thread, turn, clientId: clientUserMessageId })
            engine.candidateDelivered(j.ref)
          })
          h.assessing = { thread, turn, job: j, cancel }
        },
        { signal: cancel.signal, clientUserMessageId, model: h.models?.observe },
      )
      if (!decided) throw Error('观察未提交')
    } catch (error) {
      if (!decided) throw error
    } finally {
      h.finishMain(cancel)
      server.handlers.delete(thread)
      cancel.abort()
    }
  })
}
