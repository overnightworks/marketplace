// The error text of a relay line: each failed command keeps the front of its error within the line's budget, and a line that fails its CRC twice still names the first failed command's exit and error front.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, built, builtLane, resumeArgs, resumeTip, reachesTheEnd, greenCi, unchangedFix, satisfied, tidy, copiedWith, noWait } from './lane_workflow_harness.mjs'
import { RELAY_SHARED } from '../plugins/atelier/lane/baked.js'
import { ERROR_CUT_MARKER as marker } from '../plugins/atelier/lane/relayline.js'

// Quoted from lane journals (the repository names and the user id replaced): the refusal aco prints when the forge is down, and the rate-limit text GitHub answers a run listing with.
const ACO_REFUSAL = "ERROR: cannot reach origin refs/aco/state: auth or transport failure (ls-remote exited 128): fatal: konnte nicht auf 'https://github.com/overnightworks/platform.git/' zugreifen: Could not resolve host: github.com"
const GITHUB_ERROR = 'HTTP 403: API rate limit exceeded for user ID 44832414. If you reach out to GitHub Support for help, please include the request ID 3BBE:1703:7C12F6:BB3F84:6B01FE2A and timestamp 2026-11-21 20:25:15 UTC. For more on scraping GitHub and how it may affect your rights, please review our Terms of Service (https://docs.github.com/en/site-policy/github-terms/github-terms-of-service) (https://api.github.com/repos/overnightworks/platform/actions/runs?exclude_pull_requests=true&head_sha=64a36fda0a7f536de36892db49dba2b4c74ff173&per_page=100)'
const GITHUB_CAUSE = GITHUB_ERROR.slice(0, 55)
const ACO_CAUSE = ACO_REFUSAL.slice(0, 55)

const throughFix = { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] } }
const resumeWith = (answers) => runLane({ ...resumeArgs, foldIn: [tidy] }, { ...throughFix, ...answers }, noWait)
const errorValues = (printed) => Object.values(JSON.parse(/^\{"crc":"\w+","v":(.*)\}$/.exec(printed)[1])).filter(value => value?.err).map(value => value.err)
const spoiled = copiedWith(values => ({ ...values, step: 'other' }))
const ciWith = (failure) => ({ 'ci-0': { ...greenCi(resumeTip), checks: [{ name: 'quality / verdict', bucket: 'pass' }] }, ...failure })

test('relay-error-budget: failed commands that share one line each keep the front of their GitHub error and the line stays within its budget', async () => {
  let printed
  await resumeWith(ciWith({ 'ci-read-0': { checks_code: 1, checks_error: GITHUB_ERROR, runlist_code: 4, runlist_error: GITHUB_ERROR, changed_code: 4, changed_error: GITHUB_ERROR, edit: (line) => { if (line.includes('"step":"ci"')) printed = line; return line } } }))
  const errors = errorValues(printed)
  assert.ok(errors.length >= 3, `${errors.length} errors in ${printed}`)
  for (const error of errors) {
    assert.ok(error.startsWith(GITHUB_CAUSE), error)
    assert.ok(error.endsWith(marker), error)
  }
  assert.ok(errors.join('').length <= RELAY_SHARED.ERROR_LINE_BUDGET)
})

test('relay-error-budget: an aco refusal in the line of a failed command reaches the head whole', async () => {
  const { result } = await runLane(builtLane, { build: built, 'scope-0': { remote_tip: built.tip, brief_error: ACO_REFUSAL } })
  assert.equal(result.stage, 'scope')
  assert.ok(result.reason.includes(ACO_REFUSAL), result.reason)
})

for (const [what, cause, answers] of [
  ['a GitHub error', GITHUB_CAUSE, ciWith({ 'ci-read-0': { view_code: 1, view_error: GITHUB_ERROR, edit: spoiled } })],
  ['a short aco refusal', 'aco: no claim store here', { build: built, 'scope-0': { remote_tip: built.tip, brief_error: 'aco: no claim store here', edit: spoiled } }],
  ['an aco refusal', ACO_CAUSE, { build: built, 'scope-0': { remote_tip: built.tip, brief_error: ACO_REFUSAL, edit: spoiled } }],
]) {
  test(`relay-error-budget: a line with ${what} that fails its CRC in both reads still gives the head the exit and the error front`, async () => {
    const { result } = await runLane(answers.build ? builtLane : { ...resumeArgs, foldIn: [tidy] }, { ...throughFix, ...answers }, noWait)
    assert.equal(result.status, 'failed')
    assert.match(result.reason, /fails its CRC check/)
    assert.match(result.reason, /exited 1 with the error/)
    assert.ok(result.reason.includes(cause), result.reason)
  })
}

const ESCAPED_ERROR = `said "no" on line one and then ${"x".repeat(250)}`
const garbled = (line) => spoiled(line).replace('"err":"', '"err":"\\q')
for (const [what, error, edit, front] of [
  ['JSON escapes unescaped before the cut', ESCAPED_ERROR, spoiled, 'said "no" on line one and then xxx'],
  ['an invalid escape kept as the raw text', 'aco: no claim store here', garbled, '\\qaco: no claim store here'],
]) {
  test(`relay-error-budget: a twice-failed line whose error holds ${what}`, async () => {
    const { result } = await runLane(builtLane, { ...throughFix, build: built, 'scope-0': { remote_tip: built.tip, brief_error: error, edit } }, noWait)
    assert.match(result.reason, /fails its CRC check/)
    assert.ok(result.reason.includes(`exited 1 with the error ${front}`), result.reason)
  })
}
