// Drives the printed line of the CI read: a copier that garbles, reorders or cuts it, and the checks that make the lane read it again or stop.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { rereadAgents, runLane, copiedWith, resumedLane, resumeArgs, resumeTip, resumeFix, defectWithoutDraft, finding, reachesTheEnd, greenCi, tidy, unchangedFix, satisfied } from './lane_workflow_harness.mjs'

// The CI read: the relaying agent edits the checks.open of the printed line and keeps the printed CRC.
const withOpenChecks = (change) => (line) => {
  const [, crc, payload] = /^\{"crc":"(\w+)","v":(.*)\}$/.exec(line)
  const values = JSON.parse(payload)
  values.checks.open = change(values.checks.open)
  return `{"crc":"${crc}","v":${JSON.stringify(values)}}`
}
const listing = [{ name: 'quality / verdict', bucket: 'pass' }, { name: 'a', bucket: 'pass' }, { name: 'b', bucket: 'pass' }]
const redListing = [...listing, { name: 'c', bucket: 'fail' }, { name: 'd', bucket: 'pending' }]
const driveCiRead = (edit, checks = listing) => runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': { ...greenCi(resumeTip), checks }, 'ci-read-0': { edit } })
const swapFirstTwo = withOpenChecks(([first, second, ...rest]) => [second, first, ...rest])

test('AC-relay-list-order: a relay line whose checks.open entries were swapped verifies, with no re-read', async () => {
  const { result, launchedAgents } = await driveCiRead(swapFirstTwo, redListing)
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.doesNotMatch(result.reason, /relay line/)
  assert.deepEqual(rereadAgents({ launchedAgents }), [])
})

// The ci line as one run of a copying agent garbled it: the keys after nonce are gone, or view is renamed to video with a null.
const dropsKeysAfterNonce = copiedWith(({ head: _head, rules: _rules, runs: _runs, shared: _shared, view: _view, ...kept }) => kept)
const renamesView = copiedWith(({ view: _view, ...kept }) => ({ ...kept, video: null }))

test('AC-relay-reread: a ci line whose first copy lost the keys after nonce is read again and a red CI reaches the fixer', async () => {
  const run = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': { ...greenCi(resumeTip), checks: redListing }, 'ci-read-0': { edit: dropsKeysAfterNonce }, 'ci-read-0-reread': {} })
  assert.deepEqual(rereadAgents(run), ['ci-read-0-reread'])
  assert.ok(run.launchedAgents.some(label => label.startsWith('fix-')), run.launchedAgents.join())
})

// The printer leaves out the values equal to their default, so a copy that drops an empty list or a zero path count is the printed line.
const printedCiLine = async (edit) => {
  let printed
  const run = await driveCiRead((line) => { printed = line; return edit(line) })
  return { ...run, printed }
}
test('AC-relay-defaults: a ci line with no shared, changed or finding paths prints without those keys and reads green with no re-read', async () => {
  const { result, launchedAgents, printed } = await printedCiLine((line) => line)
  assert.doesNotMatch(printed, /"(shared|changed_index|paths)"/)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(rereadAgents({ launchedAgents }), [])
})

test('AC-relay-defaults: a printed line altered in a non-default value still fails its CRC check', async () => {
  const { result } = await driveCiRead(copiedWith(values => ({ ...values, shared: ['quality / sonar'] })), listing)
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /fails its CRC check/)
})

test('AC-relay-reread: a ci line copied with a renamed key by both agents fails its CRC and stops the lane at ci', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': { ...greenCi(resumeTip), checks: redListing }, 'ci-read-0': { edit: renamesView } })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /fails its CRC check/)
  assert.deepEqual(rereadAgents({ launchedAgents }), ['ci-read-0-reread'])
})

for (const [what, edit] of [
  ['a dropped entry', withOpenChecks(([, ...rest]) => rest)],
  ['a changed bucket', withOpenChecks(([first, ...rest]) => [{ ...first, bucket: 'pass' }, ...rest])],
  ['an entry replaced by null', withOpenChecks(([, ...rest]) => [null, ...rest])],
  ['the first and last entries replaced by null', withOpenChecks(([, ...rest]) => [null, ...rest.slice(0, -1), null])],
  ['the second entry replaced by null', withOpenChecks(([first, , ...rest]) => [first, null, ...rest])],
  ['a changed nonce', (line) => line.replace(/"nonce":"[^"]*"/, '"nonce":"other"')],
]) {
  test(`AC-relay-list-order: ${what} still fails the relay check`, async () => {
    const { result } = await driveCiRead(edit, redListing)
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line/)
  })
}

test('AC-relay-list-order: swapped entries with non-ASCII names verify', async () => {
  const names = [{ name: 'ünï / 日本語 😀', bucket: 'fail' }, ...redListing]
  const { result } = await driveCiRead(swapFirstTwo, names)
  assert.doesNotMatch(result.reason, /relay line/)
  assert.match(result.reason, /ünï \/ 日本語 😀/)
})

test('AC-relay-line-length: a green line of fourteen checks names no passing check and is read with no re-read', async () => {
  const many = Array.from({ length: 14 }, (_, n) => ({ name: `a long check name number ${n}`, bucket: 'pass' }))
  let printed
  const { result, launchedAgents } = await driveCiRead((line) => (printed = line), [...listing, ...many])
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(rereadAgents({ launchedAgents }), [])
  assert.doesNotMatch(printed, /a long check name/)
  assert.ok(printed.length < 400, `${printed.length} characters`)
  assert.doesNotMatch(printed, /"(view|runs)"/)
})

// The closing braces at the end of the CI line, where the payload's last entry is the nested view entry.
const withClosingBraces = (change) => (line) => line.replace(/\}+$/, (braces) => '}'.repeat(change(braces.length)))

for (const [what, change] of [['one more', (count) => count + 1], ['one fewer', (count) => count - 1]]) {
  test(`AC-relay-brace-count: a relay line with ${what} closing brace at its end verifies, with no re-read`, async () => {
    const { result, launchedAgents } = await driveCiRead(withClosingBraces(change))
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.deepEqual(rereadAgents({ launchedAgents }), [])
  })
}

for (const [what, edit] of [
  ['a brace added elsewhere', (line) => line.replace('"count":', '}"count":')],
  ['a changed value', (line) => line.replace('"count":', '"count":1')],
]) {
  test(`AC-relay-brace-count: ${what} still fails the relay check`, async () => {
    const { result } = await driveCiRead(edit)
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line/)
  })
}

test('AC-ci-printer-quotes: the ci relay command is the launcher on the printer blob id and the quoted arguments', async () => {
  const { agentCalls } = await driveCiRead((line) => line)
  const commandLine = agentCalls['ci-read-0'].prompt.split('\n').at(-1)
  assert.match(commandLine, /^atelier_relay\.py [0-9a-f]{40} '[^']*' 'ci' '1' '[^']*' '[^']*' '[^']*' 'ci-0-[^']*' [0-9a-f]{8}$/)
})

// A fixer line whose git commands failed: the lane stops at fix with the failed command named, before any judgement.
test('lane-relay-judgement: a fixer line whose git commands failed returns the failed command and no judgement, and does not throw', async () => {
  const { result } = await runLane({ ...resumedLane, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [], head_code: 128, main_code: 128 } })
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /reports a failed git command/)
})

// A red ci line of a real lane: many required contexts that pass, red checks of which some are red on main too, and findings in changed files.
const requiredContexts = Array.from({ length: 12 }, (_, index) => `quality / required check number ${index}`)
const sharedRed = ['quality / sonar', 'quality / codeql']
const findingPlaces = Array.from({ length: 8 }, (_, index) => `plugins/atelier/lane/module_${index}.js:${index + 10}`)
const redRun = (name, id) => ({ id, name, status: 'completed', conclusion: 'failure', completed_at: '2026-11-13T10:00:00Z' })
const realisticRed = (places = findingPlaces) => ({
  ...greenCi(resumeTip), green: false, failing: places.map(where => ({ ...finding(where, 'breaks a rule'), kind: 'defect' })),
  checks: [...requiredContexts.map(name => ({ name, bucket: 'pass' })), ...sharedRed.map(name => ({ name, bucket: 'fail' })), { name: 'Python: tests', bucket: 'fail' }],
  requiredChecks: requiredContexts, baseChecks: sharedRed.map(redRun), changedFiles: places.map(where => where.replace(/:\d+$/, '')),
})
const driveRealisticRed = (read, places, reread = {}) => runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': realisticRed(places), 'ci-read-0': read, ...(read.edit && { 'ci-read-0-reread': reread }) })
const commandOf = (call) => call.prompt.split('\n').at(-1)
const pathsArgumentOf = (call) => /^atelier_relay\.py [0-9a-f]{40} '[^']*' 'ci' '\S+' '[^']*' '([^']*)' '[^']*' '[^']*' [0-9a-f]{8}$/.exec(commandOf(call))[1]

test('AC-relay-line-length: a red line with twelve passing required contexts and eight findings names no passing context and stays short', async () => {
  let printed
  const { agentCalls } = await driveRealisticRed({ edit: (line) => (printed = line) })
  assert.doesNotMatch(printed, /required check number/)
  assert.ok(printed.length < 500, `${printed.length} characters: ${printed}`)
  assert.ok(!('ci-read-0-reread' in agentCalls))
})

// What a copier hands back of the intact line: the entries after nonce gone with the CRC of the whole line kept, or the text cut off in the middle.
const cutAfterNonce = copiedWith(({ paths: _paths, shared: _shared, ...kept }) => kept)
const cutInTheMiddle = (line) => line.slice(0, line.indexOf('"nonce"') + 20)

for (const [what, edit] of [['the entries after nonce gone', cutAfterNonce], ['the text cut off after the nonce key', cutInTheMiddle]]) {
  test(`AC-relay-reread: a red line copied with ${what} is read again with the printer command intact, and the own findings reach the fixer`, async () => {
    const { result, agentCalls, launchedAgents } = await driveRealisticRed({ edit })
    assert.deepEqual(launchedAgents.filter(label => label.endsWith('-reread')), ['ci-read-0-reread'])
    assert.equal(commandOf(agentCalls['ci-read-0-reread']), commandOf(agentCalls['ci-read-0']))
    assert.notEqual(result.stage, 'ci', result.reason)
    assert.match(agentCalls['fix-2'].prompt, /module_3\.js:13/)
  })

  test(`AC-relay-reread: a red line copied with ${what} by both reads fails its CRC check and the watcher's word is not used`, async () => {
    const { result } = await driveRealisticRed({ edit }, undefined, { edit })
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line (fails its CRC check|is not a relay line)/)
  })
}

const hostilePlaces = ['src/it\'s "q" $(touch pwned) `id` \\ \\u0027 ünï;rm.py:3', 'a b/c\td.py:4']

test('AC-ci-printer-quotes: finding paths with quotes, shell syntax, backslashes and non-ASCII reach the printer intact through an argument of unreserved characters', async () => {
  const { result, agentCalls, launchedAgents } = await driveRealisticRed({ edit: (line) => line }, hostilePlaces)
  assert.match(pathsArgumentOf(agentCalls['ci-read-0']), /^[A-Za-z0-9%._~\/,-]+$/)
  assert.ok(!launchedAgents.includes('ci-read-0-reread'), result.reason)
  assert.match(agentCalls['fix-2'].prompt, /touch pwned/)
})

const dashLedPlace = '-dash-led.py:3'
const dashLedStarts = [
  ['ci', () => runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': realisticRed([dashLedPlace]), 'ci-read-0': { edit: (line) => line } }), 'ci-read-0'],
  ['fix', () => runLane({ ...resumeArgs, fixFirst: [{ ...finding(dashLedPlace, 'breaks a rule'), kind: 'defect' }] }, { 'fix-1': { ...resumeFix, edit: (line) => line } }), 'fix-1'],
]

for (const [step, drive, label] of dashLedStarts) {
  test(`AC-relay-dash-led-path: a ${step} step whose first path starts with a dash reaches the printer as an argument that does not and the printer runs`, async () => {
    const { result, agentCalls, launchedAgents } = await drive()
    assert.doesNotMatch(commandOf(agentCalls[label]), /' '-/)
    assert.ok(!launchedAgents.includes(`${label}-reread`), result.reason)
  })
}
