import { readFileSync, existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config, type Configuration } from './github.ts'
import { checkOrigin } from './publication.ts'
import { git } from './workspace.ts'

// This command never constructs a Host. In particular it cannot poll for work,
// create a Codex session, send a review or resume an interrupted publication.
export async function preflight(repo: string, options: Configuration, token?: string) {
  const cfg = options.github
  if (!cfg) throw Error('缺少 GitHub 配置，请核对 config.json')
  if (!token?.trim()) throw Error('未设置 SUPERAGENT_GITHUB_TOKEN')
  if (realpathSync(await git(repo, 'rev-parse', '--show-toplevel')) !== realpathSync(repo))
    throw Error('需要 Git 仓库根目录')
  await checkOrigin(repo, cfg.repository)
  const branch = await git(repo, 'branch', '--show-current')
  if (!branch) throw Error('目标仓库未检出分支')
  const head = await git(repo, 'rev-parse', 'HEAD')
  async function get(path: string) {
    const res = await fetch('https://api.github.com' + path, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(25000),
    })
    if (!res.ok) throw Error('GitHub 只读检查失败 ' + path + ' HTTP ' + res.status)
    return res.json() as Promise<any>
  }
  const user = await get('/user')
  if (typeof user?.login !== 'string' || user.login.toLowerCase() !== cfg.account.toLowerCase())
    throw Error('令牌对应的 GitHub 账号与 account 不一致')
  const path = '/repos/' + cfg.repository
  const info = await get(path)
  if (
    info?.full_name?.toLowerCase() !== cfg.repository.toLowerCase() ||
    info.archived ||
    info.disabled
  )
    throw Error('仓库身份不符、已归档或已禁用')
  const ref = await get(
    path + '/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/'),
  )
  if (
    ref?.ref !== 'refs/heads/' + branch ||
    ref.object?.type !== 'commit' ||
    !/^[a-f0-9]{40,64}$/.test(ref.object.sha)
  )
    throw Error('远端目标分支未确认')
  if (!Array.isArray(await get(path + '/pulls?state=open&per_page=1')))
    throw Error('无法读取 PR 列表')
  const warnings: string[] = []
  if (!cfg.allowed.some((id) => id.trim().toLowerCase() !== cfg.account.toLowerCase()))
    warnings.push('缺少独立的白名单审查者')
  if (!cfg.trackReviews) warnings.push('未跟踪 PR 审查')
  if (head !== ref.object.sha) warnings.push('本地与远端目标分支的提交不同，请核对基线')
  if (options.delivery !== 'github') warnings.push('当前为本地交付，不会创建 PR')
  return {
    repository: cfg.repository,
    account: cfg.account,
    branch,
    head,
    remote: ref.object.sha,
    warnings,
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const file = resolve('config.json')
    if (!existsSync(file)) throw Error('缺少 config.json。请参阅 README 的 GitHub 可选接入。')
    const options = config.parse(JSON.parse(readFileSync(file, 'utf8')))
    const result = await preflight(
      resolve(process.env.SUPERAGENT_REPO ?? '../StudyAgent'),
      options,
      process.env.SUPERAGENT_GITHUB_TOKEN,
    )
    console.log(JSON.stringify(result, null, 2))
    console.log('仅验证读取和目标信息，未验证 Git 推送及建 PR 权限。')
  } catch (e) {
    // Never print remote URLs with embedded credentials or config parser input.
    const message = e instanceof Error ? e.message : ''
    console.error(
      /^(缺少|需要|未设置|GitHub 只读|令牌对应|仓库身份|远端目标|无法读取|origin 与|目标仓库)/.test(
        message,
      )
        ? message
        : '检查失败，请核对配置文件、网络和 Git 仓库。',
    )
    process.exitCode = 1
  }
}
