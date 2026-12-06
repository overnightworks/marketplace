// The printer (Python) leaves off the entries equal to their declared defaults and the reader (JavaScript) does the same to compare the CRC: both must leave off the same entries over every declared default.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { bundleConstant } from './lane_workflow_harness.mjs'

const PRINTER = fileURLToPath(new URL('../plugins/atelier/lane/printer.py', import.meta.url))
const shared = await bundleConstant('RELAY_SHARED')
const withoutDefaults = await bundleConstant('withoutDefaults')
const relayDefaults = await bundleConstant('relayDefaults')
const plain = (value) => JSON.parse(JSON.stringify(value))

// The values a copier or a command could report in place of a default: each one equal to some default only by loose comparison (0 and false, an empty text and null) or not at all.
const LOOKALIKES = [0, 1, false, true, null, '', 'x', [], {}]
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Every values object that differs from the defaults in one entry, at any depth, by one lookalike.
function* oneEntryChanged(defaults, node = defaults, path = []) {
  for (const key of Object.keys(node)) {
    for (const lookalike of LOOKALIKES) {
      const changed = plain(defaults)
      path.reduce((object, step) => object[step], changed)[key] = lookalike
      yield changed
    }
    if (isObject(node[key])) yield* oneEntryChanged(defaults, node[key], [...path, key])
  }
}
const cases = Object.entries(shared.defaults).flatMap(([step, defaults]) => [defaults, ...oneEntryChanged(defaults)].map(values => ({ step, values: plain(values) })))

// The printer's own function over the same cases, in one run of Python.
const PYTHON_SIDE = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("printer", sys.argv[1])
printer = importlib.util.module_from_spec(spec)
sys.modules["printer"] = printer
spec.loader.exec_module(printer)
cases = json.load(sys.stdin)
print(json.dumps([printer.without_defaults(case["values"], printer.SHARED["defaults"][case["step"]]) for case in cases]))
`
const printed = () => {
  const run = spawnSync('python3', ['-I', '-B', '-c', PYTHON_SIDE, PRINTER], { input: JSON.stringify(cases), encoding: 'utf8', maxBuffer: 1 << 26 })
  assert.equal(run.status, 0, run.stderr)
  return JSON.parse(run.stdout)
}

test('relay-defaults: the printer and the reader leave off the same entries over every declared default and each lookalike of one', () => {
  const python = printed()
  assert.equal(python.length, cases.length)
  cases.forEach(({ step, values }, index) => {
    assert.deepEqual(plain(withoutDefaults(relayDefaults(step), values)), python[index], `${step}: ${JSON.stringify(values)}`)
  })
})

test('relay-defaults: the declared defaults themselves leave nothing, and 0 is not false, nor an empty text null', () => {
  const python = printed()
  const at = (step, values) => python[cases.findIndex(entry => entry.step === step && JSON.stringify(entry.values) === JSON.stringify(values))]
  assert.deepEqual(at('wait', shared.defaults.wait), {})
  assert.deepEqual(at('wait', { ...shared.defaults.wait, slept: false }), { slept: false })
  assert.deepEqual(at('begin', { ...shared.defaults.begin, lane: { ...shared.defaults.begin.lane, gateRan: 0 } }), { lane: { gateRan: 0 } })
  assert.deepEqual(at('show', { lane: { ...shared.defaults.show.lane, lastGate: '' } }), { lane: { lastGate: '' } })
})

test('relay-timeouts: the relay agent is asked to wait longer than the printer runs', () => {
  assert.ok(shared.RELAY_ASK_TIMEOUT_SECONDS > shared.PRINTER_BOUND_SECONDS)
})
