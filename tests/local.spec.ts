import { test, expect } from 'vitest'
import { build, local } from '../src/engine.ts'
import { Store, type Job } from '../src/store.ts'
test('rollback cancels queued assessment; replay starts a single worker', () => {
  const db = new Store(':memory:'),
    e = build(db),
    t = local('测试', 'a')
  expect(() =>
    db.atomic(() => {
      e.receive(t)
      throw Error('rollback')
    }),
  ).toThrow()
  expect(db.list('queue')).toEqual([])
  expect(e.receive(t)).toBe('stored')
  expect(e.receive(t)).toBe('duplicate')
  e.evaluateDue()
  const job = db.list<Job>('queue')[0]
  expect(job.kind).toBe('assessment')
  e.candidateDelivered(job.ref)
  e.decide('a', { kind: 'accept', reason: 'test', evalId: job.ref, title: 'title', scope: 'scope' })
  const [launch] = db.list<Job>('queue')
  expect(launch.kind).toBe('launch')
  e.assignmentStarted(launch.id, launch.ref)
  e.report(launch.id, { state: 'ready', summary: 'done' })
  expect(db.tickets.get(launch.id)?.ended?.outcome).toBe('completed')
  db.db.close()
})
