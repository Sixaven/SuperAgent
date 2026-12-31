// DeepSeek 8c32a9d validation helpers and read API, using the host's scoped REST transport.
import { z } from 'zod'
import type { Deployment } from '../deployment.ts'
export interface Tally {
  skipped: number
}
/** Parses array elements against a schema, skipping invalid items and incrementing `tally.skipped`. */
export function validItems<T>(item: z.ZodType<T>, list: readonly unknown[], tally?: Tally): T[] {
  const items = list.flatMap((value) => {
    const parsed = item.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  if (tally) tally.skipped += list.length - items.length
  return items
}

type Transport = { get?: (path: string, signal?: AbortSignal, raw?: boolean) => Promise<unknown> }
export class Commands {
  constructor(
    private deployment: () => Deployment,
    private transport: Transport,
    private signal?: AbortSignal,
  ) {}
  withSignal(signal?: AbortSignal) {
    return new Commands(this.deployment, this.transport, signal ?? this.signal)
  }
  private path(path: string) {
    if (
      !/^(issues|pulls|commits|contents)\//.test(path) ||
      path.split('/').some((part) => decodeURIComponent(part).startsWith('.'))
    )
      throw Error('GitHub 路径无效')
    return 'repos/' + this.deployment().repository + '/' + path
  }
  async gh(args: string[]): Promise<unknown> {
    const prefix = 'repos/' + this.deployment().repository + '/'
    const get = this.transport.get
    if (!get || args[0] !== 'api' || !args[1]?.startsWith(prefix))
      throw Error('GitHub 只读接口未启用')
    const path = '/' + args[1].slice(prefix.length)
    const pages: unknown[] = []
    for (let page = 1; page <= 100; page++) {
      this.signal?.throwIfAborted()
      const result = await get(path + (page === 1 ? '' : '&page=' + page), this.signal)
      if (!args.includes('--paginate')) return result
      const items = Array.isArray(result)
        ? result
        : (result as { check_runs?: unknown[] })?.check_runs
      if (!Array.isArray(items)) throw Error('GitHub 分页响应无效')
      pages.push(result)
      if (items.length < 100) return pages
    }
    throw Error('GitHub 分页过多')
  }
  async api<T>(schema: z.ZodType<T>, path: string, ...flags: string[]): Promise<T>
  async api(path: string, ...flags: string[]): Promise<string>
  async api<T>(schema: z.ZodType<T> | string, ...rest: string[]): Promise<T | string> {
    if (typeof schema === 'string') {
      this.path(schema)
      if (!this.transport.get) throw Error('GitHub 读取未启用')
      return z.string().parse(await this.transport.get('/' + schema, this.signal, true))
    }
    const [path = '', ...flags] = rest
    return schema.parse(await this.gh(['api', this.path(path), ...flags]))
  }
  /** Fetches all pages of a GitHub API list within the configured repository, skipping items that fail schema validation. */
  async pages<T>(item: z.ZodType<T>, path: string, tally?: Tally): Promise<T[]> {
    const pages = z
      .array(z.array(z.unknown()))
      .parse(await this.gh(['api', this.path(path), '--paginate', '--slurp']))
    return validItems(item, pages.flat(), tally)
  }
}
