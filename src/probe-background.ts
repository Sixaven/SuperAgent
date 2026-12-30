import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ModelFailure } from './recovery.ts'
import { Host } from './host.ts'
import { Store } from './store.ts'
import { git, type Workspace } from './workspace.ts'

const parent = resolve('.local')
mkdirSync(parent, { recursive: true })
const home = mkdtempSync(join(parent, 'wake-'))
console.log('fixture', home)
const repo = join(home, 'repo')
await git(home, 'init', '-b', 'main', repo)
await git(repo, 'config', 'user.name', 'SuperAgent Probe')
await git(repo, 'config', 'user.email', 'probe@example.invalid')
await git(repo, 'commit', '--allow-empty', '-m', 'fixture')
const db = new Store(join(home, 'state.sqlite'))
const h = new Host(db, repo, home)
try {
  await h.init()
  const recovery = process.argv.includes('--recovery')
  let injected = 0
  const run = h.server.run.bind(h.server)
  if (recovery)
    h.server.run = async (thread, ...args) => {
      if (!injected && thread !== h.threads.get('main')) {
        injected = Date.now()
        throw new ModelFailure({
          message: 'probe synthetic 503',
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } },
        })
      }
      if (thread !== h.threads.get('main')) assert.ok(Date.now() - injected >= 15000)
      return run(thread, ...args)
    }
  h.submit(
    (recovery
      ? '必须先用 orchestrator_handoff 保存交接，注明尚未写入、验证计划和下一步，human_action 及 question_for_trigger_id 均传空串。随后按以下要求执行。'
      : '') +
      '请开发一个最小的 Node 模块 answer.mjs，仅导出 export const answer = 42。验收异步协作，第一轮必须先用 orchestrator_background 委派一个只读子任务分析如何验证导出值，然后汇报 waiting 并结束本轮，不要轮询。收到后台结果后再写入并验证，只委派一次。',
  )
  const deadline = Date.now() + 300000
  while (h.busy.size || db.list('queue').length || db.list('inbox').length) {
    if (Date.now() > deadline) throw Error('probe timeout')
    h.tick()
    await delay(250)
  }
  const [t] = db.tickets.list()
  assert.ok(t, 'missing ticket')
  if (recovery) {
    assert.ok(injected)
    assert.ok(db.get('handoff', t.id), 'missing checkpoint')
    assert.equal(db.list('retry').length, 0)
    console.log('synthetic 503 recovered and checkpoint saved')
  }
  console.log(t.assignments.at(-1)?.report)
  assert.equal(t.ended?.outcome, 'completed')
  assert.equal(t.assignments.length, 1)
  assert.equal(
    t.inputs.filter((i) => i.kind === 'note' && i.text.includes('后台委派已结束')).length,
    1,
  )
  assert.equal(t.undelivered.length, 0)
  assert.deepEqual(
    db.list<{ state: string }>('delegates:' + t.id).map((x) => x.state),
    ['completed'],
  )
  const w = db.get<Workspace>('tree', t.id)!
  assert.match(readFileSync(join(w.path, 'answer.mjs'), 'utf8'), /export const answer\s*=\s*42/)
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), w.base)
  console.log('async worker resumed and inbox drained', t.id)
} finally {
  h.server.close()
  if (!h.busy.size) db.db.close()
}
