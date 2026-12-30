import { git, type Workspace } from '../workspace.ts'

// Review only a pinned pair of commits. Paths are read from Git and never parsed as options.
export async function review(
  w: Workspace,
  head: string | undefined,
  selection?: string,
  pinned?: string,
) {
  if (!head) throw Error('尚无交付提交。输入 /diff ' + w.id.slice(0, 8) + ' 查看工作区变化。')
  if (pinned && head !== pinned)
    throw Error('交付提交已更新，请重新打开 /review ' + w.id.slice(0, 8))
  const args = [
    '--literal-pathspecs',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
  ]
  const paths = (await git(w.path, ...args, '--name-only', '-z', w.base, head, '--'))
    .split('\0')
    .filter(Boolean)
  const title =
    '审查 ' +
    w.id.slice(0, 8) +
    ' · ' +
    w.base.slice(0, 8) +
    ' → ' +
    head +
    ' · ' +
    paths.length +
    ' 个文件'
  if (!paths.length) return title + '\n没有已提交的变化'
  if (!selection) {
    return [
      title,
      ...paths.map((path, i) => String(i + 1).padStart(3) + '  ' + JSON.stringify(path)),
      '输入文件序号或 n 开始浏览，q 返回。仅展示交付提交，未提交内容见 /diff。',
    ].join('\n')
  }
  const i = Number(selection) - 1
  if (!/^\d+$/.test(selection) || !paths[i])
    throw Error('请输入 1 至 ' + paths.length + ' 的文件序号')
  const patch = await git(w.path, ...args, w.base, head, '--', paths[i])
  return [
    title,
    '[' + (i + 1) + '/' + paths.length + ']  ' + JSON.stringify(paths[i]),
    patch,
    'n 下一文件   p 上一文件   0 目录   q 返回   /tell ' + w.id.slice(0, 8) + ' 修改要求',
  ].join('\n')
}
