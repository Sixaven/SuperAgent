// WORKER_COMMANDS and GIT_LOCATION from DeepSeek 8c32a9d src/infra/environment.ts.
export const WORKER_COMMANDS: readonly string[] = ['gh', 'git', 'lark-cli']
export const GIT_LOCATION: readonly string[] = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
]
const removed = new Set([
  ...GIT_LOCATION,
  'SUPERAGENT_GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GIT_CONFIG',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
])
export function childEnvironment(env = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !removed.has(name.toUpperCase()) && !/^GIT_CONFIG_(KEY|VALUE)_/i.test(name),
    ),
  )
}
