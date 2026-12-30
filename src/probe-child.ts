import { Server } from './codex.ts'
import assert from 'node:assert/strict'
const s = new Server()
const timer = setTimeout(() => s.proc.kill(), 130000)
try {
  await s.init()
  const t = await s.open(process.cwd(), [])
  const children = new Set<string>()
  s.on('event', (m, p) => {
    if (p.item?.type === 'subAgentActivity') {
      console.log(p.item.kind)
      children.add(p.item.agentThreadId)
    }
    if (m === 'item/completed' && p.item.type === 'collabAgentToolCall') {
      console.log(p.item.tool, p.item.status, p.item.receiverThreadIds.length)
      if (p.item.tool === 'spawnAgent') for (const id of p.item.receiverThreadIds) children.add(id)
    }
  })
  const state = await s.run(
    t,
    'Explicitly delegate to one subagent the read-only task of replying just OK, wait for it, then reply done. No file access or commands.',
  )
  assert.equal(state, 'completed')
  assert.ok(children.size > 0)
  const status = await s.run(t, 'Count to 100 in prose, no tools.', (turnId) => {
    setTimeout(() => s.call('turn/interrupt', { threadId: t, turnId }).catch(console.error), 300)
  })
  console.log('parent', status)
  assert.equal(status, 'interrupted')
  for (const threadId of children) {
    const { thread } = await s.call('thread/read', { threadId })
    console.log('child', thread.status.type)
    assert.notEqual(thread.status.type, 'active')
  }
} finally {
  clearTimeout(timer)
  s.close()
}
