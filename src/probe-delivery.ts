// Exercise the real local App Server without starting any model turns.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { Server } from './codex.ts'
import { mail } from './inbox.ts'
import { Host } from './host.ts'
import { Store } from './store.ts'

const root = resolve('.local')
mkdirSync(root, { recursive: true })
const dir = mkdtempSync(join(root, 'delivery-'))
process.env.CODEX_HOME = dir
let calls = 0,
  reads = 0
for (const restart of [false, true]) {
  const db = new Store(join(dir, 'store.sqlite'))
  const server = new Server()
  const host = new Host(db, dir, dir, undefined, server)
  const call = server.call.bind(server)
  server.call = async (method, params) => {
    assert.notEqual(method, 'turn/start')
    if (method === 'thread/read') reads++
    const result = await call(method, params)
    if (method === 'thread/inject_items') {
      calls++
      throw Error('Simulated lost response')
    }
    return result
  }
  try {
    await host.init()
    if (!restart) {
      await host.session('main', dir, false)
      const relay = { id: 'probe', text: JSON.stringify({ summary: 'receipt probe' }) }
      db.atomic(() => {
        db.set('inbox', relay.id, relay)
        db.effects.enqueue('relay', relay.id, { text: relay.text })
      })
    } else await delay(2200)
    host.tick()
    await db.effects.idle()
    assert.equal(mail(db).length, restart ? 0 : 1, JSON.stringify(db.events()))
    assert.equal(calls, 1)
  } finally {
    await db.effects.drain()
    const closed = once(server.proc, 'close')
    server.close()
    await closed
    db.close()
  }
}
assert.equal(reads, 1)
console.log('Recovered persisted notice after restart with one injection and no model turns.')
