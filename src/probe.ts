import { Server, tool } from './codex.ts'
import assert from 'node:assert/strict'
const s = new Server()
const timeout = setTimeout(() => {
  s.proc.kill()
  process.exitCode = 1
}, 120000)
try {
  await s.init()
  const t = await s.open(process.cwd(), [
    tool('orchestrator_report', 'Report test state', { state: { type: 'string' } }),
  ])
  console.log('thread/start OK')
  const states: string[] = []
  s.handlers.set(t, async (name, data, turn) => {
    assert.equal(name, 'orchestrator_report')
    states.push(data.state)
    console.log('report', data.state)
    if (states.length === 1) {
      await s.call('turn/steer', {
        threadId: t,
        expectedTurnId: turn,
        input: s.input('Now call orchestrator_report with state ready, then finish.'),
      })
      console.log('steer OK')
    }
    return 'OK'
  })
  s.on('event', (m, p) => {
    if (m === 'error') console.error(p.error.message)
    if (m === 'item/completed') console.log(m, p.item.type)
  })
  assert.equal(
    await s.run(
      t,
      'Protocol test only. Call orchestrator_report with state progress once, follow subsequent user instruction. No other tools, files or agents.',
    ),
    'completed',
  )
  assert.deepEqual(states, ['progress', 'ready'])
  console.log('resume', (await s.open(process.cwd(), [], false, t)) === t)
} finally {
  clearTimeout(timeout)
  s.close()
}
