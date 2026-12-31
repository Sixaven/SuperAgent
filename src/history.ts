// SettingsVersion and PromptVersion adapted from DeepSeek 8c32a9d app/{store,prompts}.ts.
import { changes } from './changes.ts'
import type { Store } from './store.ts'
import type { Settings } from './policy.ts'
import { Versions, record, family, type Key } from './versions.ts'
import type { Ticket } from './core/index.ts'
import type { Snapshot } from './handoff.ts'
import type { Retry } from './recovery.ts'
import type { Receipt } from './delivery.ts'
import { latestAssignment } from './core/index.ts'
interface SettingsVersion {
  revision: number
  savedAt: string
  source: 'sync' | 'internal'
  policyVersion: string
  policyChanged: boolean
  notified: string[]
  settings: Settings
}
interface PromptVersion {
  revision: number
  previousRevision: number | null
  savedAt: string
  source: string
  config: Record<string, string>
}
function versions<V extends { revision: number }>(db: Store, bucket: string) {
  const store = {
    atomic: <T>(fn: () => T) => db.atomic(fn),
    get: <T>(key: Key<T>) => db.get<T>(bucket, key),
    set: <T>(key: Key<T>, value: T) => db.set(bucket, key, value),
    keys: <T>(group: { prefix: string }) => db.keys(bucket, group.prefix) as Key<T>[],
  }
  return new Versions<V>(store, record<number>('revision'), family<V, [number]>('v:'))
}
export const policies = (db: Store) => versions<SettingsVersion>(db, 'settingsHistory')
export const prompts = (db: Store) => versions<PromptVersion>(db, 'promptHistory')
export function registerPrompts(db: Store, config: Record<string, string>) {
  const history = prompts(db)
  const previous = history.current()
  if (previous && JSON.stringify(previous.config) === JSON.stringify(config))
    return previous.revision
  return history.save((revision) => ({
    revision,
    previousRevision: previous?.revision ?? null,
    savedAt: new Date().toISOString(),
    source: 'builtin',
    config,
  })).revision
}
export function history(db: Store, kind: string, id?: string) {
  const archive = kind === '/prompts' ? prompts(db) : policies(db)
  if (id) {
    const entry = archive.get(Number(id))
    if (!entry) throw Error('版本不存在')
    if ('settings' in entry) {
      const previous = policies(db).get(entry.revision - 1)
      return JSON.stringify(
        { ...entry, changes: previous ? changes(previous.settings, entry.settings) : [] },
        null,
        2,
      )
    }
    return JSON.stringify(entry, null, 2)
  }
  return archive
    .list(50)
    .map((v) =>
      [
        '#' + v.revision,
        v.savedAt,
        v.source,
        'policyVersion' in v
          ? v.policyVersion + ' 通知 ' + v.notified.length + ' 个工单'
          : '前版 ' + (v.previousRevision ?? '无'),
      ].join('  '),
    )
    .join('\n')
}
export function trace(db: Store, t: Ticket) {
  const ref = latestAssignment(t)?.id
  const retry = ref && db.get<Retry>('retry', ref)
  const checkpoint = db.get<Snapshot>('handoff', t.id)
  const thread = db.get<string>('session', t.id)
  const turn = db.get<{
    ref: string
    thread: string
    turn: string
    prompt?: number
    policy?: number
  }>('turn', t.id)
  return [
    '准入策略 ' + t.mandate.policyVersion + '  依据 ' + t.mandate.basis.via,
    '当前执行 ' + (ref ?? '无') + '  线程 ' + (thread ?? '无'),
    turn &&
      '上次启动 ' +
        turn.turn +
        '  执行 ' +
        turn.ref +
        '  线程 ' +
        turn.thread +
        '  提示版本 ' +
        (turn.prompt ?? '未知') +
        '  策略版本 ' +
        (turn.policy ?? '未知'),
    '待投 ' +
      t.undelivered.length +
      '  已读 ' +
      t.inputs.filter((i) => i.kind === 'trigger' && readTime(i)).length,
    ...db
      .list<Receipt>('sendingWorker')
      .filter((r) => r.id === t.id)
      .map((r) =>
        [
          r.mode,
          r.clientId,
          r.thread,
          r.accepted ? '接口已接收，待读取' : '回执待核对',
          ...r.ids,
        ].join('  '),
      ),
    ...t.inputs
      .slice(-20)
      .map((i) =>
        [
          i.id,
          i.kind,
          ...(i.kind === 'trigger'
            ? [i.deliveredTo ?? '尚未投递', readTime(i) ?? '未读']
            : [t.undelivered.includes(i.id) ? '待投' : '已投递']),
        ].join('  '),
      ),
    retry &&
      retry.mode +
        '  ' +
        new Date(Math.max(retry.due, db.get<number>('limits', 'until') ?? 0)).toISOString(),
    checkpoint &&
      [
        '交接',
        checkpoint.at,
        checkpoint.ref,
        checkpoint.turn,
        checkpoint.completed,
        checkpoint.evidence,
        checkpoint.next,
      ].join('  '),
  ]
    .filter(Boolean)
    .join('\n')
}

function readTime(input: Extract<Ticket['inputs'][number], { kind: 'trigger' }>) {
  return input.readAt === undefined ? input.deliveredAt : input.readAt
}
export function sourceHealth(
  db: Store,
  hub?: Pick<import('./github.ts').Github, 'next' | 'limitedUntil'>,
) {
  if (!hub) return ''
  const due = Math.max(hub.next, hub.limitedUntil)
  const ids = db.keys('githubStream')
  const lines = ids.map((id) => {
    const stream = db.get<import('./sources/round.ts').Stream>('githubStream', id)!
    return [
      id,
      '游标',
      stream.cursor,
      stream.attempts
        ? '连续失败 ' +
          stream.attempts +
          ' 次，复查 ' +
          new Date(Math.max(stream.due, due)).toISOString()
        : '正常',
    ].join(' ')
  })
  return [
    'GitHub ' + (due ? '下次轮询 ' + new Date(due).toISOString() : '等待首次轮询'),
    ...lines,
  ].join('\n')
}
