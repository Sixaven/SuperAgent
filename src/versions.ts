// DeepSeek 8c32a9d src/kv.ts and src/app/versions.ts. SQLite adapter replaces only Store type.
type Store = {
  get<T>(key: Key<T>): T | undefined
  set<T>(key: Key<T>, value: T): void
  keys<T>(group: Family<T, [number]>): Key<T>[]
  atomic<T>(fn: () => T): T
}
/** Key of a KV record whose value has type `V`; a plain string represents an untyped key. */
export type Key<V> = string & { readonly __value?: V }
/** Family of KV records sharing a prefix: callable to build a key from its name parts, and exposing `prefix` for listing. */
export type Family<V, A extends unknown[]> = ((...name: A) => Key<V>) & { readonly prefix: string }
/** Define a single typed KV key; external Source plugins use `record` and `family` to type their own keys. */
export const record = <V>(key: string) => key as Key<V>
/** Define a KV key family whose keys join `prefix` and name parts with `:` (or a custom `format`). */
export function family<V, A extends unknown[] = [string]>(
  prefix: string,
  format = (...name: A) => name.join(':'),
): Family<V, A> {
  return Object.assign((...name: A) => `${prefix}${format(...name)}` as Key<V>, { prefix })
}

/**
 * Manages numbered snapshots of a versioned record in the `Store` key-value table with a pointer key tracking the active revision.
 * Each save writes a new snapshot and advances the pointer atomically, keeping full history without duplicating the active record.
 * Used by `Store` for settings history and by `Prompts` for versioned prompt configuration.
 */
export class Versions<V extends { revision: number }> {
  constructor(
    private readonly store: Pick<Store, 'get' | 'set' | 'keys' | 'atomic'>,
    private readonly pointer: Key<number>,
    private readonly family: Family<V, [revision: number]>,
  ) {}
  /** Current revision number, or `0` before the first save. */
  revision(): number {
    return this.store.get(this.pointer) ?? 0
  }
  /** Current snapshot, or `undefined` before the first save. */
  current(): V | undefined {
    const revision = this.store.get(this.pointer)
    return revision === undefined ? undefined : this.get(revision)
  }
  get(revision: number): V | undefined {
    return this.store.get(this.family(revision))
  }
  save(make: (revision: number) => V): V {
    return this.store.atomic(() => {
      const version = make(this.revision() + 1)
      this.store.set(this.family(version.revision), version)
      this.store.set(this.pointer, version.revision)
      return version
    })
  }
  /** Stores a snapshot without advancing the current revision pointer (e.g., to record an initial built-in baseline). */
  keep(version: V): void {
    this.store.set(this.family(version.revision), version)
  }
  list(limit = Infinity): V[] {
    return this.store
      .keys(this.family)
      .flatMap((name) => this.store.get(name) ?? [])
      .sort((a, b) => b.revision - a.revision)
      .slice(0, limit)
  }
}
