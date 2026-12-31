import { spawn } from 'node:child_process'
import { createServer, createConnection } from 'node:net'
import { resolve, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, createHash } from 'node:crypto'
import {
  realpathSync,
  readFileSync,
  writeFileSync,
  existsSync,
  openSync,
  mkdirSync,
  closeSync,
} from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { retryAt } from './recovery.ts'
import { Store, type Job } from './store.ts'
import { Host } from './host.ts'
import { reconcile } from './publication.ts'
import { Github, config } from './github.ts'
import { Navigation } from './ui/navigation.ts'
import { command, help } from './console.ts'
import { git } from './workspace.ts'
const script = fileURLToPath(import.meta.url)
const root = resolve(script, '../..')
const repo = realpathSync(process.env.SUPERAGENT_REPO ?? resolve(root, '../StudyAgent'))
const tag = createHash('sha256').update(repo).digest('hex').slice(0, 16)
const home = join(root, '.local', tag)
const workspaceRoot = existsSync(join(home, 'workspace-root'))
  ? realpathSync(readFileSync(join(home, 'workspace-root'), 'utf8').trim())
  : home
mkdirSync(home, { recursive: true, mode: 0o700 })
const secretPath = join(home, 'access')
const endpoint =
  process.platform === 'win32' ? '\\\\.\\pipe\\study-superagent-' + tag : join(home, 'app.sock')
const safe = (s: string) =>
  stripVTControlCharacters(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
async function daemon() {
  const file = join(root, 'config.json')
  const settings = config.parse(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
  const token = process.env.SUPERAGENT_GITHUB_TOKEN ?? ''
  delete process.env.SUPERAGENT_GITHUB_TOKEN
  if (realpathSync(await git(repo, 'rev-parse', '--show-toplevel')) !== repo)
    throw Error('需要 Git 仓库根目录')
  const secret = randomBytes(32).toString('hex')
  let ready = false,
    polling = false,
    ending = false
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    socket.setTimeout(15000, () => socket.destroy())
    let input = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      input += chunk
      if (input.length > 64000) {
        socket.destroy()
        return
      }
      if (!input.includes('\n')) return
      socket.removeAllListeners('data')
      void (async () => {
        const req = JSON.parse(input)
        if (req.secret !== secret || typeof req.line !== 'string') throw Error('本地连接认证失败')
        if (!ready || ending) throw Error('服务启动或关闭中')
        if (req.line === '/shutdown') {
          if (
            h.recovery.checking ||
            h.server.approvals.size ||
            h.busy.size ||
            db
              .list<Job>('queue')
              .some(
                (j) =>
                  j.kind === 'stop' || (!h.scheduler.paused && retryAt(db, j.ref) <= Date.now()),
              ) ||
            polling
          )
            throw Error('仍有任务运行，稍后重试')
          ending = true
          clearInterval(timer)
          h.closing = true
          await db.effects.drain()
          h.server.close()
          server.close()
          return '后台已停止'
        }
        return command(h, req.line)
      })()
        .then((data) => socket.end(JSON.stringify({ data })))
        .catch((e) => socket.end(JSON.stringify({ error: String(e) })))
    })
  })
  await new Promise<void>((ok, fail) => {
    server.once('error', fail)
    server.listen(endpoint, () => ok())
  })
  const db = new Store(join(home, 'superagent.sqlite'))
  if (settings.github) {
    const prior = db.get<string>('github', 'repo')
    if (prior && prior !== settings.github.repository) throw Error('目标已绑定其他 GitHub 仓库')
    if (!token) throw Error('缺少 GitHub 凭据')
    db.set('github', 'repo', settings.github.repository)
  }
  const h = new Host(db, repo, workspaceRoot, settings)
  const github = settings.github ? new Github(h, settings.github, token) : undefined
  h.github = github
  if (github) {
    h.publish = settings.delivery === 'github' ? github.publish.bind(github) : undefined
    h.reconcile = (p) => reconcile(github, p)
  }
  h.reload = () => {
    const next = config.parse(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
    if (
      next.github?.repository !== settings.github?.repository ||
      next.github?.account !== settings.github?.account
    )
      throw Error('切换 GitHub 来源或身份需重启后台')
    if (
      JSON.stringify([settings.models, settings.promptAppend]) !==
      JSON.stringify([next.models, next.promptAppend])
    )
      throw Error('模型或提示修改需空闲后重启后台')
    h.engine.authorization.update(next)
    h.scheduler.configure(next.executor?.maxWorkers)
    if (github && next.github) {
      github.cfg = next.github
      h.publish = next.delivery === 'github' ? github.publish.bind(github) : undefined
    }
    h.tick()
  }
  await h.init()
  h.server.once('disconnect', () => {
    if (!ending) process.exit(2)
  })
  writeFileSync(secretPath, secret, { mode: 0o600 })
  ready = true
  const timer = setInterval(() => {
    h.tick()
    if (github && !polling && Date.now() >= github.next) {
      polling = true
      void github.poll().finally(() => {
        polling = false
      })
    }
  }, 500)
}
function request(line: string) {
  return new Promise<string>((ok, fail) => {
    const secret = readFileSync(secretPath, 'utf8')
    const socket = createConnection(endpoint, () =>
      socket.write(JSON.stringify({ line, secret }) + '\n'),
    )
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => (buffer += chunk))
    socket.on('error', fail)
    socket.on('end', () => {
      try {
        const r = JSON.parse(buffer)
        if (r.error) fail(Error(r.error))
        else ok(safe(String(r.data)))
      } catch (e) {
        fail(e)
      }
    })
  })
}
async function connect() {
  try {
    return await request('/list')
  } catch (e: any) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e
  }
  const log = openSync(join(home, 'service.log'), 'a')
  const child = spawn(process.execPath, ['--experimental-transform-types', script, '--daemon'], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, SUPERAGENT_REPO: repo },
  })
  child.unref()
  closeSync(log)
  for (let n = 0; n < 120; n++) {
    await delay(250)
    try {
      return await request('/list')
    } catch {
      if (child.exitCode !== null) break
    }
  }
  throw Error('服务未启动，请查看 ' + join(home, 'service.log'))
}
async function ui() {
  const list = await connect()
  if (process.argv[2] === '--once') {
    console.log(await request(process.argv.slice(3).join(' ') || '/list'))
    return
  }
  console.log(
    '\x1b[36m◆ SuperAgent   ·   ' +
      safe(basename(repo)) +
      '   ·   Codex\x1b[0m\n' +
      help +
      '\n\n' +
      list,
  )
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '\x1b[36m› \x1b[0m',
  })
  const nav = new Navigation()
  let generation = 0
  let refreshing = false
  const ansi = process.stdout.isTTY && !process.env.NO_COLOR
  function render(line: string, data: string) {
    if (ansi && line.startsWith('/watch ')) process.stdout.write('\x1b[2J\x1b[H')
    if (ansi && line.startsWith('/review ')) {
      data = data
        .split('\n')
        .map((row) => {
          if (row.startsWith('+')) return '\x1b[32m' + row + '\x1b[0m'
          if (row.startsWith('-')) return '\x1b[31m' + row + '\x1b[0m'
          if (row.startsWith('@@')) return '\x1b[36m' + row + '\x1b[0m'
          return row
        })
        .join('\n')
    }
    console.log(data)
  }
  let last = list,
    writing = false
  const timer = setInterval(async () => {
    if (writing || refreshing || nav.review || rl.line || !process.stdin.isTTY) return
    const epoch = generation
    refreshing = true
    try {
      const data = await request(nav.watch)
      if (epoch === generation && data !== last && !writing && !rl.line && !nav.review) {
        last = data
        process.stdout.write('\n')
        render(nav.watch, data)
        rl.prompt(true)
      }
    } catch (e) {
      clearInterval(timer)
      console.error(safe(String(e)))
    } finally {
      refreshing = false
    }
  }, 3000)
  rl.on('close', () => clearInterval(timer))
  rl.prompt()
  for await (const line of rl) {
    const q = line.trim()
    if (q === '/quit') break
    writing = true
    try {
      generation++
      const action = nav.resolve(q)
      const data = await request(action)
      nav.accept(action, data)
      if (action === nav.watch) last = data
      render(action, data)
      rl.setPrompt(nav.review ? '审查 › ' : '› ')
      if (q === '/shutdown') break
    } catch (e) {
      console.error(safe(String(e)))
    }
    writing = false
    rl.prompt()
  }
  clearInterval(timer)
  rl.close()
}
try {
  if (process.argv[2] === '--daemon') await daemon()
  else await ui()
} catch (e) {
  console.error(e)
  process.exit(1)
}
