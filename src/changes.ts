// DeepSeek 8c32a9d app/settings-history.ts, with local and GitHub field descriptions.
import type { Settings } from './policy.ts'
type FieldSpec =
  { key: string; type: 'rows'; columns: { key: string }[] } | { key: string; type: 'value' }
export type SettingsChangeCode =
  | 'ruleAdded'
  | 'ruleRenamed'
  | 'ruleInstruction'
  | 'ruleEnabled'
  | 'ruleDisabled'
  | 'ruleRemoved'
  | 'sourceEnabled'
  | 'sourceDisabled'
  | 'sourceField'
  | 'sourceRowsAdded'
  | 'sourceRowsRemoved'
  | 'sourceRowsChanged'
  | 'sourceAdmission'
  | 'mode'
  | 'timeout'
  | 'evalModel'
  | 'executorModel'
  | 'maxWorkers'
  | 'paused'
  | 'resumed'
  | 'executionDirectory'
  | 'prepareCommand'
  | 'blockedCommands'
/** A single settings diff entry rendered by the panel using `change.<code>` and field labels from the Source listing. */
export interface SettingsChange {
  code: SettingsChangeCode
  items?: string[]
  from?: string | number | boolean
  to?: string | number | boolean
  name?: string
  source?: string
  field?: string
  part?: true
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function fieldChanges(
  id: string,
  fields: readonly FieldSpec[],
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  part?: true,
): SettingsChange[] {
  const changes: SettingsChange[] = []
  const at = { source: id, ...(part ? { part } : {}) }
  for (const field of fields) {
    const from = a[field.key],
      to = b[field.key]
    if (same(from, to)) continue
    if (field.type === 'rows') {
      const rowKey = field.columns[0]!.key
      const rows = (value: unknown) =>
        new Map(
          (Array.isArray(value) ? (value as Record<string, unknown>[]) : []).map((row) => [
            String(row[rowKey]),
            row,
          ]),
        )
      // Prefer the second column (human-readable label) over the row key when naming changed rows.
      const label = (row: Record<string, unknown> | undefined, item: string) =>
        String((field.columns[1] && row?.[field.columns[1].key]) || item)
      const old = rows(from),
        next = rows(to)
      const added = [...next.keys()]
          .filter((item) => !old.has(item))
          .map((item) => label(next.get(item), item)),
        removed = [...old.keys()]
          .filter((item) => !next.has(item))
          .map((item) => label(old.get(item), item))
      const changed = [...next.keys()]
        .filter((item) => old.has(item) && !same(old.get(item), next.get(item)))
        .map((item) => label(next.get(item), item))
      if (added.length)
        changes.push({ code: 'sourceRowsAdded', ...at, field: field.key, items: added })
      if (removed.length)
        changes.push({ code: 'sourceRowsRemoved', ...at, field: field.key, items: removed })
      if (changed.length)
        changes.push({ code: 'sourceRowsChanged', ...at, field: field.key, items: changed })
    } else
      changes.push({
        code: 'sourceField',
        ...at,
        field: field.key,
        from: from as string | number | boolean,
        to: to as string | number | boolean,
      })
  }
  return changes
}
export function changes(before: Settings, after: Settings) {
  const result: SettingsChange[] = []
  if (before.eval.mode !== after.eval.mode)
    result.push({ code: 'mode', from: before.eval.mode, to: after.eval.mode })
  const a = before.policy.sources,
    b = after.policy.sources
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const old = a[id],
      next = b[id]
    if (!old || !next) {
      result.push({ source: id, code: next ? 'sourceEnabled' : 'sourceDisabled' })
      continue
    }
    const fields: FieldSpec[] = []
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (key === 'allowed') fields.push({ key, type: 'rows', columns: [{ key: 'id' }] })
      else if (key === 'admission') {
        if (!same(old.admission, next.admission))
          result.push({ code: 'sourceAdmission', source: id })
      } else fields.push({ key, type: 'value' })
    }
    result.push(...fieldChanges(id, fields, old, next))
  }
  return result
}
