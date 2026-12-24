// Pins the CI guard that refuses a workflow whose meta the Workflow tool would reject.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { metaLiteralProblem, metaNameProblem } from '../scripts/check_workflow_meta.mjs'

const literalMetas = [
  ['strings, numbers, booleans and null', `export const meta = { name: 'lane', whenToUse: "one string", turns: 3, ratio: -1.5, ok: true, no: false, none: null }`],
  ['nested objects, arrays and comments', `export const meta = {\n  // why\n  inputs: [{ key: 'a' }, { key: 'b' }],\n}\nconst later = 'a' + 'b'`],
  ['an object closed by a semicolon and a comment', `export const meta = { name: 'lane' }; // done\nexport default 1`],
  ['an object that ends the file', `export const meta = { name: 'lane' }\n`],
  ['keys that start with or spell a constant word', `export const meta = { nullable: true, trueColor: 1, falsey: null, true: 2, null: 3 }`],
  ['numeric keys', `export const meta = { 1: 'a', 2.5: 'b' }`],
  ['strings with the JSON escapes, an escaped quote of either kind and quotes of the other kind', `export const meta = { a: 'it\\'s "x"', b: "say \\"x\\" and 'y'", c: 'a\\nb\\t\\u0041\\\\\\/' }`],
  ['trailing commas in nested objects and arrays', `export const meta = { list: [1, 2,], inner: { a: 'b', }, }`],
]
for (const [shape, source] of literalMetas) {
  test(`accepts a meta made of ${shape}`, () => {
    assert.equal(metaLiteralProblem(source), null)
  })
}

const nonLiteralMetas = [
  ['string concatenation', `export const meta = { whenToUse: 'a' + 'b' }`],
  ['a template literal', 'export const meta = { whenToUse: `a` }'],
  ['a referenced name', `export const meta = { whenToUse: WHEN }`],
  ['a function call', `export const meta = { whenToUse: describe() }`],
  ['an expression after the object', `export const meta = { name: 'lane' } + suffix`],
  ['literal tokens that are not valid JavaScript', `export const meta = { name: 'x' description: 'y' }`],
  ['a string with a JavaScript-only escape', `export const meta = { name: 'a\\x41' }`, /near: 'a\\x41'/],
  ['a string with a raw tab', `export const meta = { name: 'a\tb' }`, /near: 'a\tb'/],
  ['a legacy octal key', `export const meta = { name: 'x', 01: 2 }`],
  ['an expression continued on the next line', `export const meta = { name: 'lane' }\n  // why\n  .name`],
]
for (const [expression, source, place = /not a pure literal/] of nonLiteralMetas) {
  test(`refuses a meta containing ${expression}`, () => {
    assert.match(metaLiteralProblem(source), /not a pure literal/)
    assert.match(metaLiteralProblem(source), place)
  })
}

test('refuses a script without an exported meta object', () => {
  assert.match(metaLiteralProblem(`const meta = { name: 'x' }`), /no export const meta/)
})

const nameProblems = [
  ['refuses a name that differs even when it holds escaped quotes', `export const meta = { name: 'it\\'s "x"', list: [1, 2,], }`, 'other', /meta\.name "it's \\"x\\"" differs/],
  ['accepts a name equal to the file stem', `export const meta = { name: 'lane', phases: [{ title: 'a' }] }`, 'lane', null],
  ['refuses a name that differs from the file stem', `export const meta = { name: 'lane' }`, 'other', /meta\.name "lane" differs from the file stem "other"/],
  ['refuses a meta without a name', `export const meta = { description: 'x' }`, 'lane', /differs from the file stem "lane"/],
  ['ignores a meta that is not a pure literal, which the literal check reports', `export const meta = { name: 'a' + 'b' }`, 'lane', null],
  ['ignores a meta whose literal tokens are not valid JavaScript, which the literal check reports', `export const meta = { name: 'x' description: 'y' }`, 'x', null],
]
for (const [shape, source, stem, expected] of nameProblems) {
  test(`name check: ${shape}`, () => {
    const problem = metaNameProblem(source, stem)
    if (expected === null) assert.equal(problem, null)
    else assert.match(problem, expected)
  })
}

test('every shipped workflow carries a pure literal meta', () => {
  const workflows = new URL('../plugins/atelier/workflows/', import.meta.url)
  for (const file of fs.readdirSync(workflows).filter(name => name.endsWith('.js'))) {
    assert.equal(metaLiteralProblem(fs.readFileSync(new URL(file, workflows), 'utf8')), null, file)
  }
})

test('the guard names each workflow with a non-literal meta and fails the run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-meta-'))
  try {
    const literal = path.join(dir, 'literal.js')
    const computed = path.join(dir, 'computed.js')
    fs.writeFileSync(literal, `export const meta = { name: 'literal' }\n`)
    fs.writeFileSync(computed, `export const meta = { name: 'a' + 'b' }\n`)
    const guard = fileURLToPath(new URL('../scripts/check_workflow_meta.mjs', import.meta.url))
    const run = spawnSync(process.execPath, [guard, literal, computed], { encoding: 'utf8' })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /computed\.js: meta is not a pure literal/)
    assert.doesNotMatch(run.stderr, /literal\.js/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the guard names a workflow whose meta name differs from its file stem', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-meta-'))
  try {
    const matching = path.join(dir, 'matching.js')
    const renamed = path.join(dir, 'renamed.js')
    fs.writeFileSync(matching, `export const meta = { name: 'matching' }\n`)
    fs.writeFileSync(renamed, `export const meta = { name: 'original' }\n`)
    const guard = fileURLToPath(new URL('../scripts/check_workflow_meta.mjs', import.meta.url))
    const run = spawnSync(process.execPath, [guard, matching, renamed], { encoding: 'utf8' })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /renamed\.js: meta\.name "original" differs from the file stem "renamed"/)
    assert.doesNotMatch(run.stderr, /matching\.js/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the guard passes a run whose workflows all carry a pure literal meta', () => {
  const guard = fileURLToPath(new URL('../scripts/check_workflow_meta.mjs', import.meta.url))
  const workflows = fileURLToPath(new URL('../plugins/atelier/workflows/', import.meta.url))
  const files = fs.readdirSync(workflows).filter(name => name.endsWith('.js')).map(name => path.join(workflows, name))
  const run = spawnSync(process.execPath, [guard, ...files], { encoding: 'utf8' })
  assert.equal(run.status, 0)
  assert.equal(run.stderr, '')
  assert.equal(run.stdout, `workflow meta check passed: ${files.length} files\n`)
})

test('the guard refuses a run that was given no workflow file', () => {
  const guard = fileURLToPath(new URL('../scripts/check_workflow_meta.mjs', import.meta.url))
  const run = spawnSync(process.execPath, [guard], { encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /0 files/)
})
