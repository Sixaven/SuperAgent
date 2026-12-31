import { verifyFragments } from './fragments.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const records = readFileSync('UPSTREAM.sha256', 'utf8').trim().split(/\r?\n/)
for (const record of records) {
  const [expected, path] = record.split('  ')
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.equal(actual, expected, path)
}
console.log('Upstream source verified:', records.length)

verifyFragments()
