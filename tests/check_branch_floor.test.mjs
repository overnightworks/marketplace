// Pins that the branch floor passes at or above its percentage, fails below it, fails when the report holds no such file
// and covers only files under the given path; below 100 % it lists each uncovered branch line of the path once, in order.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/check_branch_floor.mjs', import.meta.url))
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-floor-'))
const report = ['a/one.js:4:3', 'a/two.js:2:1', 'b/other.js:10:0', 'xa/three.js:2:0']
  .map(entry => entry.split(':'))
  .map(([file, found, hit]) => `TN:\nSF:${file}\nBRF:${found}\nBRH:${hit}\nend_of_record\n`)
  .join('')
fs.writeFileSync(path.join(workdir, 'lcov.info'), report)
fs.writeFileSync(path.join(workdir, 'full.info'), 'SF:a/two.js\nBRDA:1,0,0,3\nBRF:1\nBRH:1\nend_of_record\n')
after(() => fs.rmSync(workdir, { recursive: true, force: true }))

fs.writeFileSync(
  path.join(workdir, 'untaken.info'),
  [
    'SF:a/z.js\nBRDA:9,0,0,-\nBRDA:3,0,0,0\nBRDA:3,0,1,0\nBRDA:3,1,0,2\nBRF:4\nBRH:1\nend_of_record\n',
    'SF:a/b.js\nBRDA:5,0,0,0\nBRF:1\nBRH:0\nend_of_record\n',
    'SF:out/c.js\nBRDA:1,0,0,0\nBRF:1\nBRH:0\nend_of_record\n',
  ].join(''),
)

function check(floor, files, lcov = 'lcov.info') {
  const run = spawnSync(process.execPath, [script, lcov, String(floor), files], { cwd: workdir, encoding: 'utf8' })
  return { code: run.status, out: run.stdout, errors: run.stderr }
}

test('the floor holds when the files measure exactly its percentage', () => {
  const { code, out } = check(66.66, 'a/')
  assert.equal(code, 0)
  assert.match(out, /4 of 6 branches, 66\.67 %/)
})

test('the floor fails when the files measure below its percentage', () => {
  const { code, errors } = check(75, 'a/')
  assert.equal(code, 1)
  assert.match(errors, /below its branch-coverage floor of 75 %/)
})

test('the check fails when the report holds no file of the path', () => {
  const { code, errors } = check(0, 'missing/')
  assert.equal(code, 1)
  assert.match(errors, /holds no branches of missing\//)
})

test('a single file path covers only that file', () => {
  assert.match(check(0, 'a/one.js').out, /3 of 4 branches/)
})

test('below 100 % every uncovered branch line prints once with its count, in file and line order, before the total', () => {
  const lines = check(0, 'a/', 'untaken.info').out.trim().split('\n')
  assert.deepEqual(lines.slice(0, 3), ['a/b.js:5', 'a/z.js:3 (2 branches)', 'a/z.js:9'])
  assert.match(lines[3], /1 of 5 branches/)
})

test('at 100 % no uncovered branch line prints', () => {
  assert.equal(check(100, 'a/two.js', 'full.info').out.trim().split('\n').length, 1)
})

test('a branch outside the covered path is not listed', () => {
  assert.doesNotMatch(check(0, 'a/', 'untaken.info').out, /out\/c\.js/)
})
