import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Host } from './host.ts'
import { Store } from './store.ts'
import { git, type Workspace } from './workspace.ts'
import { command } from './console.ts'

const parent = resolve('.local')
mkdirSync(parent, { recursive: true })
const home = mkdtempSync(join(parent, 'delegate-'))
const repo = join(home, 'repo')
console.log('fixture', home)
await git(home, 'init', '-b', 'main', repo)
await git(repo, 'config', 'user.name', 'SuperAgent Probe')
await git(repo, 'config', 'user.email', 'probe@example.invalid')
writeFileSync(join(repo, 'coverage.mjs'), 'export const count = rows => rows.length\n')
writeFileSync(
  join(repo, 'cli.mjs'),
  "import { count } from './coverage.mjs'\nconsole.log(count(JSON.parse(process.argv[2])))\n",
)
writeFileSync(
  join(repo, 'coverage.test.mjs'),
  "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { count } from './coverage.mjs'\ntest('count',()=>assert.equal(count([{},{}]),2))\n",
)
await git(repo, 'add', '.')
await git(repo, 'commit', '-m', 'fixture')
const db = new Store(join(home, 'state.sqlite'))
const h = new Host(db, repo, home)
try {
  await h.init()
  h.submit(
    '完成跨模块的教材覆盖统计改造。保持原有 count 接口和 CLI 默认输出不变。新增 summarize(rows) 按教材 book 分组统计总数和 covered 为 true 的数量，按教材名排序，重复 id 只保留最后记录，非法行要给出索引。CLI 新增 --summary 输出 JSON，非法输入退出码 2 并写 stderr。补充 README.md 接口示例和 coverage.test.mjs 中的单元、兼容性与 CLI 集成测试，覆盖重复、空输入、错误边界。只使用 Node 内置能力，用 node --test 验证。',
  )
  const deadline = Date.now() + 360000
  while (h.busy.size || db.list('queue').length) {
    if (Date.now() > deadline) throw Error('probe timeout')
    h.tick()
    await delay(200)
  }
  const [t] = db.tickets.list()
  assert.ok(t, 'no ticket')
  console.log(await command(h, '/tasks ' + t.id))
  console.log(t.assignments.at(-1)?.report?.summary)
  assert.equal(t.ended?.outcome, 'completed')
  const w = db.get<Workspace>('tree', t.id)!
  const files = await git(w.path, 'diff', '--name-only', w.base, 'HEAD')
  for (const name of ['coverage.mjs', 'coverage.test.mjs', 'cli.mjs', 'README.md'])
    assert.ok(files.split(/\r?\n/).includes(name))
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), w.base)
  const tasks = db.list<{ state: string }>('delegates:' + t.id)
  assert.ok(
    tasks.length >= 2 && tasks.every((d) => d.state === 'completed'),
    'expected multiple independent findings',
  )
  console.log('autonomous delegation completed', tasks.length, t.id)
} finally {
  h.server.close()
  if (!h.busy.size) db.db.close()
}
