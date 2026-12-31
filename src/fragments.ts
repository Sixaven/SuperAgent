// TypeScript AST fingerprints ignore comments, quotes, spacing and optional parentheses.
// Reference digests are from Git blobs in deepseek-ai/dsh-superagent-prototype 8c32a9d.
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
export function fingerprint(file: string, source: string, name: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const nodes = tree.statements.flatMap((stmt): ts.Node[] =>
    ts.isVariableStatement(stmt) ? [...stmt.declarationList.declarations] : [stmt],
  )
  const item = nodes.find(
    (n) =>
      (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isClassDeclaration(n)) &&
      n.name?.getText(tree) === name,
  )
  if (!item) throw Error(file + ' missing ' + name)
  function normalized(n: ts.Node): unknown {
    if (ts.isParenthesizedTypeNode(n)) return normalized(n.type)
    if (ts.isParenthesizedExpression(n)) return normalized(n.expression)
    const children: unknown[] = []
    ts.forEachChild(n, (child) => {
      children.push(normalized(child))
    })
    return [
      n.kind,
      children.length ? children : ts.isStringLiteralLike(n) ? n.text : n.getText(tree),
    ]
  }
  return createHash('sha256')
    .update(JSON.stringify(normalized(item)))
    .digest('hex')
}
export function verifyFragments() {
  const entries = JSON.parse(readFileSync('audit/fragments.json', 'utf8'))
  for (const { path, name, hash } of entries) {
    assert.equal(fingerprint(path, readFileSync(path, 'utf8'), name), hash, path + ' ' + name)
  }
  console.log('Upstream fragments verified:', entries.length)
}
