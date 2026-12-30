import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Host } from './host.ts'
import { Store } from './store.ts'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
const base = resolve('.local')
mkdirSync(base, { recursive: true })
const dir = mkdtempSync(join(base, 'cancel-'))
const pidFile = join(dir, 'child.pid')
writeFileSync(
  join(dir, 'pause.cjs'),
  "const fs=require('node:fs');fs.writeFileSync('child.pid',String(process.pid));setTimeout(()=>fs.writeFileSync('finished','natural exit'),45000)",
)
const db = new Store(':memory:')
const h = new Host(db, process.cwd(), process.cwd())
const s = h.server
const timeout = setTimeout(() => s.proc.kill(), 120000)
try {
  await h.init()
  const thread = await s.open(dir, [], true)
  const a = { thread, ref: 'probe', children: new Set<string>(), turn: '' }
  h.active.set('probe', a)
  let ended = false
  const running = s
    .run(
      thread,
      'Explicitly delegate to one new subagent: run node pause.cjs in the current directory with a 65 second timeout, wait for it to exit and report. Parent must not run the command. Do nothing else except wait for the subagent to finish. This is an authorized cancellation test in a disposable directory.',
      (id) => (a.turn = id),
    )
    .finally(() => {
      ended = true
    })
  void running.catch(() => {})
  let activeChild = ''
  let childTurn = ''
  while (!ended && !activeChild) {
    for (const threadId of a.children) {
      const { thread: state } = await s.call('thread/read', { threadId, includeTurns: true })
      const turn = state.turns.at(-1)
      if (existsSync(pidFile) && state.status.type === 'active' && turn) {
        activeChild = threadId
        childTurn = turn.id
        break
      }
    }
    await delay(250)
  }
  assert.ok(activeChild, 'No live child command observed')
  console.log('child command in progress', activeChild)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  process.kill(pid, 0)
  await h.interrupt(a)
  assert.equal(await running, 'interrupted')
  await h.drain(a)
  assert.equal(
    (await s.call('thread/backgroundTerminals/list', { threadId: activeChild })).data.length,
    0,
  )
  const { thread: result } = await s.call('thread/read', {
    threadId: activeChild,
    includeTurns: true,
  })
  const status = result.turns.find((t: any) => t.id === childTurn)?.status
  console.log('child', result.status.type, 'turn', status)
  assert.notEqual(result.status.type, 'active')
  assert.equal(status, 'interrupted')
  const start = Date.now()
  while (true) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH')
      break
    }
    assert.ok(Date.now() - start < 12000, 'child command survived the interrupt')
    await delay(200)
  }
  console.log('process exit wait ms', Date.now() - start)
  assert.ok(!existsSync(join(dir, 'finished')))
  console.log('child process exited before timer')
} finally {
  clearTimeout(timeout)
  s.close()
  db.db.close()
}
