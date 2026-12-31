// Integration boundary: Git and SQLite are real. The REST transport and the
// advertised GitHub URL are fixtures. The only remote is a local bare repository.
import { preflight } from '../src/preflight.ts'
import { test, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Host } from '../src/host.ts'
import { Store, type Job } from '../src/store.ts'
import type { Server } from '../src/codex.ts'
import { local } from '../src/engine.ts'
import * as ws from '../src/workspace.ts'
import { reconcile, type Publication } from '../src/publication.ts'
import { Github, config } from '../src/github.ts'
import { command } from '../src/console.ts'

test('lost creation response, database reopen, one Worker revision after review replay, two actual pushes and one merged branch', async () => {
  const home = mkdtempSync(join(tmpdir(), 'superagent-pr-'))
  const repo = join(home, 'repo'),
    remote = join(home, 'origin.git'),
    path = join(home, 'work.sqlite')
  const repository = 'fixture/example'
  const cfg = config.parse({
    delivery: 'github',
    github: { repository, account: 'robot', allowed: ['reviewer'], trackChecks: false },
  })
  const git = ws.git
  function boot() {
    const db = new Store(path)
    const server = Object.assign(new EventEmitter(), { init: async () => {} }) as unknown as Server
    const h = new Host(db, repo, home, cfg, server)
    const hub = new Github(h, cfg.github!, 'fixture-token')
    h.github = hub
    h.publish = hub.publish.bind(hub)
    h.reconcile = (p) => reconcile(hub, p)
    return { db, h, hub }
  }
  let { db, h, hub } = boot()
  try {
    await git(home, 'init', '--bare', '-b', 'main', remote)
    await git(home, 'init', '-b', 'main', repo)
    await git(repo, 'config', 'user.name', 'Fixture')
    await git(repo, 'config', 'user.email', 'test@example.invalid')
    await git(repo, 'config', 'commit.gpgsign', 'false')
    await git(repo, 'commit', '--allow-empty', '-m', 'initial')
    await git(repo, 'remote', 'add', 'origin', remote)
    await git(repo, 'push', 'origin', 'main')
    h.engine.receive(local('test publication', 'request'))
    const id = h.engine.decide('request', {
      kind: 'accept',
      title: 'fixture',
      scope: 'fixture',
      reason: 'direct',
    }).ticketId!
    const [job] = db.list<Job>('queue')
    db.remove('queue', job.key)
    h.engine.assignmentStarted(id, job.ref)
    const w = await ws.prepare(repo, home, id)
    db.set('tree', id, w)
    const pushes: string[] = []
    vi.spyOn(ws, 'git').mockImplementation(async (cwd, ...args) => {
      if (args[0] === 'remote' && args[1] === 'get-url') {
        expect(await git(cwd, ...args)).toBe(remote)
        return 'https://github.com/' + repository + '.git'
      }
      if (args[0] === 'push') pushes.push(args[2])
      return git(cwd, ...args)
    })
    async function revision(text: string) {
      writeFileSync(join(w.path, 'answer.txt'), text)
      await git(w.path, 'add', 'answer.txt')
      await git(w.path, 'commit', '-m', text)
      const sha = await git(w.path, 'rev-parse', 'HEAD')
      db.set('head', id, sha)
      return sha
    }
    const first = await revision('one')
    const receipt = () => db.get<Publication>('publication', id)!
    let posts = 0,
      mergedAt: string | undefined
    const submitted = new Date().toISOString()
    const pull = async () => ({
      number: 19,
      state: mergedAt ? 'closed' : 'open',
      merged: !!mergedAt,
      merged_at: mergedAt,
      user: { login: 'robot' },
      html_url: 'https://github.com/fixture/example/pull/19',
      head: {
        ref: w.branch,
        sha: await git(remote, 'rev-parse', 'refs/heads/' + w.branch),
        repo: { full_name: repository },
      },
      base: { ref: 'main' },
    })
    let beforeCreate: string | undefined
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const request = new URL(url)
      expect(request.origin).toBe('https://api.github.com')
      expect(request.pathname.startsWith('/repos/' + repository + '/')).toBe(true)
      expect(options.redirect).toBe('error')
      expect(new Headers(options.headers).get('authorization')).toBe('Bearer fixture-token')
      const route = request.pathname.slice(('/repos/' + repository).length)
      if (options.method === 'POST') {
        expect(route).toBe('/pulls')
        expect(JSON.parse(String(options.body))).toMatchObject({ base: 'main', head: w.branch })
        expect((await pull()).head.sha).toBe(first)
        posts++
        throw Error('lost after POST')
      }
      expect(options.method).toBe('GET')
      if (route === '/pulls') {
        expect(request.searchParams.get('head')).toBe('fixture:' + w.branch)
        expect(options.cache).toBe('no-store')
        expect(request.searchParams.get('state')).toBe('all')
        if (!posts) beforeCreate = url
        // Simulate the stale empty response seen after creating PR #1.
        if (url === beforeCreate) return Response.json([])
        expect(Number(request.searchParams.get('per_page'))).toBeGreaterThanOrEqual(2)
        return Response.json([await pull()])
      }
      if (route === '/pulls/19') return Response.json(await pull())
      if (route === '/pulls/19/reviews')
        return Response.json([
          {
            id: 31,
            body: 'replace the answer with two',
            user: { login: 'reviewer' },
            state: 'CHANGES_REQUESTED',
            submitted_at: submitted,
            commit_id: first,
          },
        ])
      if (route === '/issues/19/comments' || route === '/pulls/19/comments')
        return Response.json([])
      throw Error('unexpected path ' + route)
    })
    db.set('inflight', job.key, { ...job, phase: 'publishing' })
    await expect(hub.publish(w, 'first')).rejects.toThrow('lost after POST')
    expect(receipt().phase).toBe('creating')
    await db.effects.drain()
    db.db.close()
    ;({ db, h, hub } = boot())
    await h.init()
    expect(receipt()).toMatchObject({ phase: 'bound', head: first, pr: '19' })
    await hub.round()
    const ids = h.get(id).undelivered
    expect(ids).toHaveLength(1)
    // Restart with the review persisted but not yet delivered to a Worker.
    await db.effects.drain()
    db.db.close()
    ;({ db, h, hub } = boot())
    await h.init()
    await hub.round()
    expect(h.get(id).undelivered).toEqual(ids)
    // Exercise the queued Worker through the normal delivery, tool and publication paths.
    // Only Codex's side of the turn is scripted.
    const prompts: string[] = []
    h.server.handlers = new Map()
    h.server.open = async () => 'review-worker'
    h.server.call = async (method) => {
      if (method !== 'thread/backgroundTerminals/list') throw Error('unexpected ' + method)
      return { data: [] }
    }
    h.server.run = async (thread, prompt, start) => {
      prompts.push(prompt)
      start!('revision')
      writeFileSync(join(w.path, 'answer.txt'), 'two')
      await h.server.handlers.get(thread)!(
        'orchestrator_report',
        { state: 'ready', summary: 'revised' },
        'revision',
      )
      return 'completed'
    }
    h.tick()
    await vi.waitFor(() => expect(h.busy.has(id)).toBe(false), { timeout: 10000 })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('replace the answer with two')
    expect(await command(h, '/trace ' + id)).toContain('待投 0  已读 1')
    expect(db.list('sendingWorker')).toEqual([])
    const second = await git(w.path, 'rev-parse', 'HEAD')
    expect(second).not.toBe(first)
    expect(receipt()).toMatchObject({ phase: 'bound', head: second, pr: '19' })
    await hub.round()
    expect(h.get(id).undelivered).toEqual([])
    expect(db.list<Job>('queue').filter((j) => j.id === id)).toEqual([])
    expect(await git(remote, 'show', w.branch + ':answer.txt')).toBe('two')
    // A separate reviewer fast-forwards the disposable remote, never the user's repository.
    await git(repo, 'fetch', 'origin', w.branch)
    await git(repo, 'merge', '--ff-only', 'FETCH_HEAD')
    await git(repo, 'push', 'origin', 'main')
    expect(await git(remote, 'rev-parse', 'main')).toBe(second)
    mergedAt = new Date().toISOString()
    await hub.round()
    await hub.round()
    expect(h.get(id).ended?.outcome).toBe('merged')
    expect(await command(h, '/show ' + id)).toContain('github:19 工单创建 merged ' + mergedAt)
    expect(pushes).toEqual([first, second].map((sha) => sha + ':refs/heads/' + w.branch))
    expect(posts).toBe(1)
    expect(db.tickets.list()).toHaveLength(1)
  } finally {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await db.effects.drain()
    db.db.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)

test('read-only acceptance preflight refuses a mismatched token and distinguishes missing review settings', async () => {
  const home = mkdtempSync(join(tmpdir(), 'superagent-read-'))
  try {
    await ws.git(home, 'init', '-b', 'main')
    await ws.git(
      home,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-m',
      'initial',
    )
    await ws.git(home, 'remote', 'add', 'origin', 'https://github.com/fixture/check.git')
    const cfg = config.parse({
      github: { repository: 'fixture/check', account: 'robot', trackReviews: false },
    })
    const head = await ws.git(home, 'rev-parse', 'HEAD')
    let login = 'wrong'
    const request = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.method).toBe('GET')
      expect(init.redirect).toBe('error')
      const path = new URL(url).pathname
      if (path === '/user') return Response.json({ login })
      if (path === '/repos/fixture/check') return Response.json({ full_name: 'Fixture/Check' })
      if (path.endsWith('/git/ref/heads/main'))
        return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } })
      if (path.endsWith('/pulls')) return Response.json([])
      throw Error('unexpected path')
    })
    vi.stubGlobal('fetch', request)
    await expect(preflight(home, cfg)).rejects.toThrow(/未设置/)
    expect(request).not.toHaveBeenCalled()
    await expect(preflight(home, cfg, 'fixture-token')).rejects.toThrow(/不一致/)
    expect(request).toHaveBeenCalledTimes(1)
    login = 'Robot'
    const result = await preflight(home, cfg, 'fixture-token')
    expect(result.warnings).toHaveLength(3)
    expect(result.remote).toBe(head)
    expect(JSON.stringify(result)).not.toContain('fixture-token')
  } finally {
    vi.unstubAllGlobals()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
