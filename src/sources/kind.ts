import type { Trigger } from '../core/index.ts'
import type { Commands } from '../infra/commands.ts'
export interface ContextMessage {
  id: string
  from: string
  at: string
  text: string
  bot?: true
  deleted?: true
  reply_to?: string
  url?: string
  path?: string
  line?: number
}
export type ContextPartName = 'thread' | 'root' | 'parent'
export interface ContextPart {
  messages: ContextMessage[]
  next?: string | undefined
  body: Record<string, unknown>
  status?: string
}
/** Bounded thread context reader used by assessments to inspect messages and images around a trigger. */
export interface ThreadContext<C> {
  /** The ID of the Trigger's own message among the messages of its Thread. */
  messageId(trigger: Trigger): string
  /** Reads a page of thread messages (`thread`, first page when `cursor` is omitted), the topic root (`root`), or the replied-to message (`parent`). */
  read(
    commands: Commands,
    trigger: Trigger,
    part: ContextPartName,
    cursor: string | undefined,
    config: C,
  ): Promise<ContextPart>
}

// Read-only subset of the upstream TriggerContext. No image downloads.
export interface TriggerContext {
  readonly messageId: string
  read(commands: Commands, part: ContextPartName, cursor?: string): Promise<ContextPart>
}
