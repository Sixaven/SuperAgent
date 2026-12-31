import { test, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Server } from '../src/codex.ts'
import { config } from '../src/github.ts'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import { local } from '../src/engine.ts'
import { command } from '../src/console.ts'
import { prompts, registerPrompts, policies } from '../src/history.ts'
import { instructions } from '../src/prompts.ts'
import { preview, followupRelay } from '../src/relay.ts'
import { transient } from '../src/transient.ts'

function fixture() {
  const db = new Store(':memory:')
  const server = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    approvals: new Map(),
  }) as unknown as Server
  return { db, server, h: new Host(db, 'demo', 'demo', undefined, server) }
}
test('settings and prompt revisions are atomic, immutable and survive reloading identical defaults', async () => {
  const { db, h } = fixture()
  try {
    expect(registerPrompts(db, instructions)).toBe(1)
    expect(() =>
      db.atomic(() => {
        registerPrompts(db, { main: 'aborted' })
        throw Error('rollback')
      }),
    ).toThrow()
    expect(prompts(db).list()).toHaveLength(1)
    expect(registerPrompts(db, { ...instructions, main: 'updated' })).toBe(2)
    expect(JSON.parse(await command(h, '/prompts 1')).config.main).toBe(instructions.main)
    expect(await command(h, '/prompts')).toContain('前版 1')
    h.engine.authorization.update({ delivery: 'local', evaluation: 'off' })
    h.engine.authorization.update({ delivery: 'local', evaluation: 'off' })
    expect(
      policies(db)
        .list()
        .map((x) => x.revision),
    ).toEqual([2, 1])
    expect(JSON.parse(await command(h, '/policies 2')).settings.eval.mode).toBe('off')
    expect(JSON.parse(await command(h, '/policies 1')).settings.eval.mode).toBe('observe')
  } finally {
    db.db.close()
  }
})
test('trace distinguishes pending, accepted, and consumed messages without logging prompt data', async () => {
  const { db, h } = fixture()
  try {
    h.engine.receive(local('private text', 'a'))
    h.engine.decide('a', { kind: 'accept', title: 'task', scope: 'task', reason: 'ok' })
    const [job] = db.list<Job>('queue')
    h.engine.assignmentStarted(job.id, job.ref)
    await command(h, '/tell ' + job.id + ' confidential')
    const key = h.delivery.begin(job.id, job.ref, 'thread', h.get(job.id).undelivered, 'steer')
    const trace = () => command(h, '/trace ' + job.id)
    expect(await trace()).toContain('回执待核对')
    h.delivery.confirm('thread', key, false)
    expect(await trace()).toContain('接口已接收')
    h.delivery.confirm('thread', key, true)
    expect(await trace()).toContain('已读 1')
    expect(await trace()).not.toMatch(/confidential|private text|接口已接收/)
  } finally {
    db.db.close()
  }
})
test('pinned DeepSeek cards, notices and transport examples', () => {
  expect(preview('a\n \t' + 'b'.repeat(170))).toBe('a ' + 'b'.repeat(158))
  expect(followupRelay({ trigger_id: 'abc' }, [])).toMatchObject({
    id: 'followup:abc',
    text: expect.stringContaining('"kind":"follow_up"'),
  })
  expect([408, 429, 500, 505, 403, 404].map((status) => transient({ status }))).toEqual([
    true,
    true,
    true,
    true,
    false,
    false,
  ])
  expect(transient(Object.assign(Error('error'), { code: 'EAI_AGAIN' }))).toBe(true)
  expect(transient('HTTP 505')).toBe(false)
})

test('policy history identifies individual allowlist changes', async () => {
  const { db, h } = fixture()
  try {
    for (const allowed of [
      ['alice', 'bob'],
      ['bob', 'charlie'],
    ])
      h.engine.authorization.update(
        config.parse({ github: { repository: 'org/demo', account: 'bot', allowed } }),
      )
    expect(JSON.parse(await command(h, '/policies 3')).changes).toEqual([
      { code: 'sourceRowsAdded', source: 'github', field: 'allowed', items: ['charlie'] },
      { code: 'sourceRowsRemoved', source: 'github', field: 'allowed', items: ['alice'] },
    ])
  } finally {
    db.db.close()
  }
})

test('stream status reports replay boundary and effective delay without leaking error bodies', async () => {
  const { db } = fixture()
  try {
    const { sourceHealth } = await import('../src/history.ts')
    db.set('githubStream', 'thread:1:review', {
      cursor: 'saved',
      attempts: 1,
      due: 2000,
      error: 'secret',
    })
    const line = sourceHealth(db, { next: 1000, limitedUntil: 3000 })
    expect(line).toContain(
      'thread:1:review 游标 saved 连续失败 1 次，复查 1970-01-01T00:00:03.000Z',
    )
    expect(line).not.toContain('secret')
  } finally {
    db.db.close()
  }
})
