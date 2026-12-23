// Pins that the lane bundle's coverage record becomes one record per lane source, keeping each branch's file, line and count,
// dropping what the generator adds and the harness wrapper's branches, and failing on any other branch it cannot place.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const script = path.join(root, 'scripts/map_lane_coverage.mjs')
const BUNDLE = 'plugins/atelier/workflows/lane.js'
const SOURCES = 'plugins/atelier/lane'
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-map-'))
after(() => fs.rmSync(workdir, { recursive: true, force: true }))

const linesOf = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\n$/, '').split('\n')
const bundleLines = linesOf(BUNDLE)
// A part's line in the bundle: its export keyword removed, its import a read of the other part's scope.
const asBundled = (line) => line.replace(/^export (?=const |function |async function )/, '').replace(/^import (\{ .* \}) from '\.\/(\w+)\.js'$/, 'const $1 = $2_js')
const sources = fs.readdirSync(path.join(root, SOURCES)).filter(name => name.endsWith('.js')).map(name => `${SOURCES}/${name}`)

/** A line that stands once in the bundle and once in the source, as its numbers in both. */
function markedLine(source) {
  const lines = linesOf(source)
  // The meta module is bundled as it is, every other source with its module lines rewritten.
  const bundled = (line) => bundleLines.includes(line) ? line : asBundled(line)
  const once = (all, line) => all.indexOf(line) === all.lastIndexOf(line)
  const line = lines.findIndex(text => text.trim() && once(lines, text) && bundleLines.includes(bundled(text)) && once(bundleLines, bundled(text)))
  assert.notEqual(line, -1, `${source} holds no line of its own`)
  return { source: line + 1, bundle: bundleLines.indexOf(bundled(lines[line])) + 1 }
}
const generatedLine = bundleLines.findIndex(line => line.startsWith('return { ')) + 1
const scopeLines = bundleLines.flatMap((line, index) => /^(const \w+_js = \(\(\) =>|return await \(async \(\) =>) \{$/.test(line) ? [index + 1] : [])

const record = (file, entries, totals = '') => `TN:\nSF:${file}\n${entries.map(entry => `${entry}\n`).join('')}${totals}end_of_record\n`
const branchRecord = (file, branches) => record(file, branches, `BRF:${branches.length}\nBRH:${branches.filter(branch => !/,[0-]$/.test(branch)).length}\n`)

let reports = 0
function map(text) {
  const report = path.join(workdir, `${reports++}.info`)
  fs.writeFileSync(report, text)
  const run = spawnSync(process.execPath, [script, report], { cwd: root, encoding: 'utf8' })
  return { code: run.status, out: run.stdout, errors: run.stderr, report: fs.readFileSync(report, 'utf8') }
}
const recordOf = (report, file) => report.split(/^SF:/m).find(part => part.startsWith(`${file}\n`))

for (const source of sources) {
  test(`a branch and a line of ${path.basename(source)} keep their file, line and count`, () => {
    const at = markedLine(source)
    const { code, report } = map(branchRecord(BUNDLE, [`BRDA:${at.bundle},7,0,3`, `BRDA:${at.bundle},8,0,0`, `DA:${at.bundle},5`]))
    assert.equal(code, 0)
    const mapped = recordOf(report, source)
    assert.ok(mapped.includes(`\nBRDA:${at.source},7,0,3\nBRDA:${at.source},8,0,0\n`), mapped)
    assert.ok(mapped.includes(`\nDA:${at.source},5\n`), mapped)
    assert.match(mapped, /^BRF:2\nBRH:1\nLF:1\nLH:1$/m)
  })
}

test('every line of every source gets exactly its own bundle line, and the lines the generator adds are dropped', () => {
  const { code, report } = map(record(BUNDLE, bundleLines.map((_, index) => `DA:${index + 1},${index + 1}`), 'BRF:0\nBRH:0\n'))
  assert.equal(code, 0)
  assert.equal(recordOf(report, BUNDLE), undefined)
  for (const source of sources) {
    const taken = [...recordOf(report, source).matchAll(/^DA:(\d+),(\d+)$/gm)].map(([, line, count]) => [Number(line), bundleLines[count - 1]])
    const own = linesOf(source)
    assert.deepEqual(taken.map(([line]) => line), own.map((_, index) => index + 1), source)
    assert.deepEqual(taken.filter(([line, text]) => text !== own[line - 1] && text !== asBundled(own[line - 1])), [], source)
  }
})

test('the other records of the report stay as they are', () => {
  const before = branchRecord('scripts/before.mjs', ['BRDA:1,0,0,0'])
  const behind = branchRecord('scripts/behind.mjs', ['BRDA:2,0,0,4'])
  const { report } = map(before + branchRecord(BUNDLE, ['BRDA:1,0,0,1']) + behind)
  assert.ok(report.startsWith(before), report)
  assert.ok(report.endsWith(behind), report)
})

test('the branches of the harness wrapper and of the part scopes are dropped, and the numbers before and after print', () => {
  const at = markedLine(sources[0])
  const scopes = scopeLines.map(line => `BRDA:${line},1,0,1`)
  const { code, out, report } = map(branchRecord(BUNDLE, ['BRDA:1,0,0,9', 'BRDA:1,1,0,9', ...scopes, `BRDA:${at.bundle},2,0,0`, `BRDA:${at.bundle},3,0,2`]))
  assert.equal(code, 0)
  assert.equal([...report.matchAll(/^BRDA:/gm)].length, 2)
  assert.deepEqual(out.trim().split('\n'), [
    `${BUNDLE}: ${scopes.length + 3} of ${scopes.length + 4} branches, the harness wrapper's 2 of 2, the part scopes' ${scopes.length} of ${scopes.length}`,
    `${SOURCES}/: 1 of 2 branches`,
  ])
  assert.equal(scopes.length, sources.length - 1, 'one scope for each source but the meta module')
})

for (const [name, line] of [['a line the generator adds besides a scope opening', generatedLine], ['a line past the bundle', bundleLines.length + 2]]) {
  test(`a branch on ${name} maps to no source, fails and leaves the report unchanged`, () => {
    const text = branchRecord(BUNDLE, [`BRDA:${line},0,0,1`])
    const { code, errors, report } = map(text)
    assert.equal(code, 1)
    assert.ok(errors.includes(`${BUNDLE}:${line}`), errors)
    assert.equal(report, text)
  })
}

for (const [name, text] of [['only other files', branchRecord('scripts/other.mjs', ['BRDA:1,0,0,1'])], ['nothing', '']]) {
  test(`a report holding ${name} fails for its missing lane record`, () => {
    const { code, errors } = map(text)
    assert.equal(code, 1)
    assert.match(errors, /holds no record of plugins\/atelier\/workflows\/lane\.js/)
  })
}
