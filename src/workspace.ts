import { childEnvironment } from './infra/environment.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
const run = promisify(execFile)
export async function git(cwd: string, ...args: string[]) {
  const r = await run('git', args, {
    cwd,
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 4e6,
    env: { ...childEnvironment(), GIT_TERMINAL_PROMPT: '0' },
  })
  return args.includes('-z') ? r.stdout : r.stdout.trim()
}
export type Workspace = { id: string; path: string; branch: string; base: string; target: string }
export async function prepare(
  repo: string,
  home: string,
  id: string,
  previous?: Workspace,
): Promise<Workspace> {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error('Invalid ticket id')
  const path = resolve(home, 'trees', id),
    branch = 'superagent/' + id
  if (previous) {
    if (
      path !== previous.path ||
      branch !== previous.branch ||
      (await git(path, 'branch', '--show-current')) !== branch ||
      resolve(await git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir')) !==
        resolve(await git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
    )
      throw Error('工作区与工单不匹配')
    return previous
  }
  if (existsSync(path)) throw Error('已有目录，需人工核对')
  mkdirSync(join(home, 'trees'), { recursive: true })
  const base = await git(repo, 'rev-parse', 'HEAD'),
    target = await git(repo, 'branch', '--show-current')
  if (!target) throw Error('请选择已检出分支的仓库')
  await git(repo, 'worktree', 'add', '-b', branch, path, base)
  return { id, path, branch, base, target }
}
export async function merge(repo: string, w: Workspace, head: string) {
  if (
    !/^[a-f0-9]{40,64}$/.test(head) ||
    (await git(repo, 'branch', '--show-current')) !== w.target ||
    (await git(repo, 'status', '--porcelain')) ||
    (await git(w.path, 'status', '--porcelain')) ||
    (await git(w.path, 'rev-parse', 'HEAD')) !== head ||
    (await git(repo, 'rev-parse', w.branch)) !== head
  )
    throw Error('工作区非干净、目标分支不符或提交已更新，请重新检查')
  await git(repo, 'merge-base', '--is-ancestor', 'HEAD', head)
  return git(repo, 'merge', '--ff-only', head)
}
