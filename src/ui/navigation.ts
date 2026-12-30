// Interpret single-key navigation only inside the review view.
// Accidental text in review mode must not start another task.
export class Navigation {
  watch = '/list'
  review?: { ticket: string; index: number; head: string }
  resolve(line: string) {
    const state = this.review
    if (!state) return line
    if (line.startsWith('/')) {
      if (line.startsWith('/new ')) throw Error('请先用 q 退出审查，再提交新任务')
      return line
    }
    if (line === 'q') return this.watch
    let n = Number(line)
    if (line === 'n') n = state.index + 1
    else if (line === 'p') n = Math.max(0, state.index - 1)
    else if (!/^\d+$/.test(line))
      throw Error('审查中请输入文件序号、n、p、q，或使用 /tell 追加意见')
    return '/review ' + state.ticket + ' ' + n + ' ' + state.head
  }
  accept(line: string, output: string) {
    const [cmd, id, part] = line.split(/\s+/)
    if (cmd === '/review') {
      const match = output.match(/^审查 [a-f0-9]+ · [a-f0-9]+ → ([a-f0-9]{40,64}) · /)
      if (!match) throw Error('无法识别审查版本，请重启后台')
      this.review = { ticket: id, index: Number(part ?? 0), head: match[1] }
    } else if (cmd === '/list' || cmd === '/watch' || cmd === '/tell' || cmd === '/merge') {
      if (cmd === '/list' || cmd === '/watch') this.watch = line
      this.review = undefined
    }
  }
}
