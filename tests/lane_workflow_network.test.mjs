// A network failure of a relayed printer call is retried; a call that stays unreachable ends the lane awaiting-head, any other error still ends it failed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumeArgs, resumeTip, resumeFix, unchangedFix, resumeFixedTip, defectWithoutDraft, APPROVE, PASS, greenCi, mergeOnlyFix, mergedOnlyTip, noWait, NO_WAIT, withConstants, bundleConstant } from './lane_workflow_harness.mjs'

const acoMarker = 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com'
const acoDown = { network_stdout: JSON.stringify({ reason: 'unreachable' }), network_error: 'aco: forge unreachable' }
const ghDown = 'Could not resolve host: github.com'
const throughCi = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
// A retried read adds exactly the one failed attempt to the gh calls of a clean run.
const RETRIED_READS = 1
// The branch step's one gh call (the open pull request list) precedes every other gh call of a run.
const BRANCH_READS = 1
async function cleanRunGhCalls() {
  const { calls } = await runLane(resumeArgs, throughCi, noWait)
  return calls.gh
}

test('a scope call that fails once with a network error is retried and the lane goes on', async () => {
  const { result, calls } = await runLane(resumeArgs, { 'scope-resume': { ...acoDown, network_fails: 1 }, ...throughCi }, noWait)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(calls.aco, 2)
})

test('a scope call that fails every time ends the lane awaiting-head, unreachable, with the resume of the scope stop', async () => {
  const { result, calls, launchedAgents } = await runLane(resumeArgs, { 'scope-resume': { ...acoDown, network_fails: 'always' } }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.match(result.reason, /GitHub is unreachable: brief[\s\S]*new run with pr and tip once/)
  assert.deepEqual(result.resume, { pr: resumeArgs.pr, tip: resumeArgs.tip })
  assert.equal(calls.aco, 3)
  assert.ok(!launchedAgents.some(label => label.includes('review')))
})

const forgeDown = { ...acoDown, network_fails: 'always' }

const reviseOnce = { verdict: 'REVISE', blocking: [{ ...defectWithoutDraft, kind: 'docs' }], followups: [] }
const unreachableAfterFix = [
  ['a fix that commits resumes with the tip before the fix as deltaFrom', { ...resumeFix, regression: [] }, resumeFixedTip, resumeTip],
  ['a fix that commits nothing resumes with no deltaFrom at the unchanged tip', { ...unchangedFix, outside: [{ finding: 1, where: 'PR body' }] }, resumeTip, undefined],
]
for (const [behaviour, fix, expectedTip, expectedDeltaFrom] of unreachableAfterFix) {
  test(`a scope call that stays unreachable after a review fix: ${behaviour}`, async () => {
    const { result } = await runLane(resumeArgs, { 'r0-review': reviseOnce, 'fix-1': fix, 'scope-1': forgeDown }, noWait)
    assert.deepEqual([result.status, result.stage, result.tip], ['awaiting-head', 'scope', expectedTip])
    assert.equal(result.resume.deltaFrom, expectedDeltaFrom)
    assert.equal(result.reason.includes(' and deltaFrom '), expectedDeltaFrom !== undefined, result.reason)
  })
}

test('a scope call that stays unreachable after a checkpoint resumes with the checkpoint\'s fixFirst', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeFixedTip }, 'scope-checkpoint-fix-1': forgeDown }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.deepEqual(result.resume.fixFirst.map(entry => entry.where), [defectWithoutDraft.where])
})

test('a ci read whose first gh call fails with a network error is retried and the lane goes on', async () => {
  const { result, calls } = await runLane(resumeArgs, { 'ci-read-0': { network_error: ghDown, network_fails: 1 }, ...throughCi }, noWait)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(calls.gh, await cleanRunGhCalls() + RETRIED_READS)
})

test('a ci read that stays unreachable ends the lane awaiting-head at ci and the pending tester is settled first', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'ci-read-0': { network_error: ghDown, network_fails: 'always' }, ...throughCi }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.match(result.reason, /GitHub is unreachable: view[\s\S]*new run with pr 1 and tip /)
  assert.ok(launchedAgents.includes('e2e-0'))
})

test('an error that is no network error ends the lane failed after one call', async () => {
  const { result, calls } = await runLane(resumeArgs, { 'scope-resume': { brief_error: 'aco: no such item' }, ...throughCi }, noWait)
  assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
  assert.equal(calls.aco, 1)
})

test('an aco brief that fails with a network marker on stderr but without the typed reason ends the lane failed after one call', async () => {
  const { result, calls } = await runLane(resumeArgs, { 'scope-resume': { network_error: acoMarker, network_fails: 'always' }, ...throughCi }, noWait)
  assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
  assert.equal(calls.aco, 1)
})

const rateLimitMessages = [
  'GraphQL: API rate limit already exceeded for user ID 1.',
  'gh: API rate limit exceeded for user ID 1. (HTTP 403)',
  'gh: You have exceeded a secondary rate limit. (HTTP 403)',
  "GitHub's GraphQL rate limit is reached; it resets at 2026-11-19 21:00 UTC",
  "GitHub's REST rate limit is reached; its reset time could not be read",
  "GitHub's secondary rate limit is reached; try again in a minute",
]

for (const message of rateLimitMessages) {
  test(`a ci read that GitHub's rate limit refuses once is retried and the lane goes on (${message.slice(0, 30)})`, async () => {
    const { result, calls } = await runLane(resumeArgs, { 'ci-read-0': { network_error: message, network_fails: 1 }, ...throughCi }, noWait)
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.equal(calls.gh, await cleanRunGhCalls() + RETRIED_READS)
  })

  test(`a ci read refused by the rate limit on every try ends awaiting-head at ci with the REST head action (${message.slice(0, 30)})`, async () => {
    const { result } = await runLane(resumeArgs, { 'ci-read-0': { network_error: message, network_fails: 'always' }, ...throughCi }, noWait)
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
    assert.match(result.reason, /GitHub is unreachable: view[\s\S]*rate limit refused/)
    assert.ok(result.requiredHeadActions.some(action => /check-runs/.test(action) && action.includes(result.tip) && /landing run/.test(action)), result.requiredHeadActions.join('\n'))
  })

  test(`a scope read refused by the rate limit on every try ends awaiting-head at scope (${message.slice(0, 30)})`, async () => {
    const { result } = await runLane(resumeArgs, { 'scope-resume': { network_error: message, network_fails: 'always' } }, noWait)
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
    assert.match(result.reason, /rate limit refused/)
  })
}

test('a rate-limited ci read names no landing in the head action when the tester has not passed', async () => {
  const { result } = await runLane(resumeArgs, { 'ci-read-0': { network_error: rateLimitMessages[0], network_fails: 'always' }, ...throughCi, 'e2e-0': { verdict: 'FAIL', blocking: [{ where: 'x', kind: 'defect', text: 't', rule: 'r', evidence: 'e' }], followups: [] } }, noWait)
  assert.equal(result.status, 'awaiting-head')
  assert.ok(!(result.requiredHeadActions ?? []).some(action => /check-runs/.test(action)))
})

test('a rate-limited ci read names no landing in the head action when a clean merge of main moved the tip past the review and the tester re-ran on it', async () => {
  const testFailure = { where: 'mergeable', kind: 'defect', text: 't', rule: 'r', evidence: 'e' }
  const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': { verdict: 'FAIL', blocking: [testFailure], followups: [] }, 'ci-0': greenCi(resumeTip), 'fix-1': mergeOnlyFix, 'e2e-1': PASS, 'ci-1': greenCi(mergedOnlyTip), 'ci-read-1': { network_error: rateLimitMessages[0], network_fails: 'always' } }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.ok(!(result.requiredHeadActions ?? []).some(action => /check-runs|landing run/.test(action)))
})

test('a pull request read that fails with an error other than the rate limit ends the lane failed after one call', async () => {
  const { result, calls } = await runLane(resumeArgs, { 'ci-read-0': { view_code: 1, view_error: 'gh: HTTP 500' }, ...throughCi }, noWait)
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.equal(calls.gh, BRANCH_READS + 1)
})

// A read refused on each of the printer's three tries, then the probe shows its quota exhausted for the first RATE_EXHAUSTED_CALLS rounds.
const refused = { network_error: rateLimitMessages[0], network_fails: 3 }
const RATE_EXHAUSTED_CALLS = 1
const WAIT_BOUND = await bundleConstant('RATE_LIMIT_WAIT_BOUND_SECONDS')
const WAIT_SKEW = await bundleConstant('RATE_LIMIT_RESET_SKEW_SECONDS')
const MAX_WAIT_CALLS = await bundleConstant('MAX_RATE_LIMIT_WAIT_CALLS')
const FIRST_PAUSE = await bundleConstant('RATE_LIMIT_PAUSE_SECONDS')
const MAX_PAUSES = await bundleConstant('MAX_RATE_LIMIT_PAUSES')
const PAUSES = Array.from({ length: MAX_PAUSES }, (_, index) => FIRST_PAUSE * 2 ** index)
// No farther than the one sleep noWait lets a wait call report.
const WITHIN_THE_BOUND = WAIT_BOUND / 4
const OVER_THE_BOUND = WAIT_BOUND * 2
// The seconds the reset read by the fake may lie behind the printer's clock.
const CLOCK_SECONDS = 10
const waitsOf = (launchedAgents, label) => launchedAgents.filter(agent => agent.startsWith(`${label}-wait`)).length

for (const label of ['scope-resume', 'ci-read-0']) {
  test(`a ${label} read the rate limit refuses waits for the reset the headers name and the lane reaches ready-to-land`, async () => {
    const { result, launchedAgents, rateLimitSleeps } = await runLane(resumeArgs, { [label]: { ...refused, rate_exhausted_calls: RATE_EXHAUSTED_CALLS, rate_reset_in: WITHIN_THE_BOUND }, ...throughCi }, noWait)
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.equal(waitsOf(launchedAgents, label), 1)
    assert.ok(rateLimitSleeps[0] > WITHIN_THE_BOUND - CLOCK_SECONDS && rateLimitSleeps[0] <= WITHIN_THE_BOUND, `slept ${rateLimitSleeps[0]}`)
  })
}

test('the retry-after header of a refused probe wins over the reset it names', async () => {
  const retryAfter = 120
  const { result, rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_exhausted_calls: RATE_EXHAUSTED_CALLS, rate_reset_in: WITHIN_THE_BOUND, rate_retry_after: retryAfter }, ...throughCi }, noWait)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(rateLimitSleeps, [retryAfter])
})

test('a refusal of the GraphQL probe alone, which GitHub answers with HTTP 200, is waited for', async () => {
  const { result, rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_graphql_refused: '1', rate_reset_in: WITHIN_THE_BOUND }, ...throughCi }, noWait)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(rateLimitSleeps[0] > WITHIN_THE_BOUND - CLOCK_SECONDS, `slept ${rateLimitSleeps[0]}`)
})

// Each refused run of the step is three printer tries, so this many failed tries refuse the first run and one rerun per pause.
const refusedThrough = (pauses) => ({ network_error: rateLimitMessages[0], network_fails: 3 * pauses })

test('a refusal that names no time is waited for in doubling pauses until the call goes through', async () => {
  const { result, rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': refusedThrough(3), ...throughCi }, noWait)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(rateLimitSleeps, PAUSES.slice(0, 3))
})

test('a refusal that names no time and outlasts the pauses ends the lane awaiting-head saying how long it waited', async () => {
  const { result, rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': { network_error: rateLimitMessages[0], network_fails: 'always' } }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.deepEqual(rateLimitSleeps.filter(Boolean), PAUSES)
  const waited = PAUSES.reduce((total, pause) => total + pause, 0)
  assert.match(result.reason, new RegExp(`GitHub is unreachable[\\s\\S]*rate limit refused[\\s\\S]*names no reset[\\s\\S]*waited ${waited} seconds`))
})

test('a rate limit reset beyond the wait bound ends the lane awaiting-head at scope after one wait', async () => {
  const { result, launchedAgents, rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_exhausted_calls: RATE_EXHAUSTED_CALLS, rate_reset_in: OVER_THE_BOUND } }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.match(result.reason, /GitHub is unreachable[\s\S]*rate limit refused[\s\S]*core names is more than \d+ seconds away[\s\S]*waited 0 seconds/)
  assert.equal(waitsOf(launchedAgents, 'scope-resume'), 1)
  assert.deepEqual(rateLimitSleeps, [undefined])
})

for (const [name, scenario] of [['fails', { rate_error: 'gh: HTTP 500' }], ['cannot reach GitHub', { rate_error: 'gh: Could not resolve host' }]]) {
  test(`a probe that ${name} ends the lane awaiting-head at scope as without a wait`, async () => {
    const { result, launchedAgents } = await runLane(resumeArgs, { 'scope-resume': { ...refused, ...scenario } }, noWait)
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
    assert.match(result.reason, /GitHub is unreachable[\s\S]*rate limit refused[\s\S]*could not be read/)
    assert.equal(waitsOf(launchedAgents, 'scope-resume'), 1)
  })
}

const defaultBound = withConstants({ NETWORK_WAIT_SECONDS: 0 })

// A clock that never passes the reset: every wait call reports nothing slept.
const stuckClock = withConstants({ ...NO_WAIT, RATE_LIMIT_SLEEP_SECONDS: 0 })

test('a clock that never reaches the reset ends the lane awaiting-head after the hard cap of waits', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_exhausted_calls: 1000, rate_reset_in: WITHIN_THE_BOUND } }, stuckClock)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.equal(waitsOf(launchedAgents, 'scope-resume'), MAX_WAIT_CALLS)
  assert.match(result.reason, /after the most waits/)
})

// The skipped sleep leaves the clock standing, so only the total bound or the cap of waits can end the wait for the reset.
test('pauses before a named reset leave enough wait calls for the total bound to end the wait', async () => {
  const { result } = await runLane(resumeArgs, { 'scope-resume': { ...refused, network_fails: 'always', rate_open_rounds: 2, rate_exhausted_calls: 1000, rate_reset_in: WAIT_BOUND - FIRST_PAUSE * 3 } }, defaultBound)
  assert.match(result.reason, /past the total wait bound/)
})

// A one-second total bound with a skew that keeps the reset within it makes the total reachable; the harness skips the printer's sleep, so the seconds the printer reports as slept are read from the run.
const tinyBound = withConstants({ ...NO_WAIT, RATE_LIMIT_SLEEP_SECONDS: 1, RATE_LIMIT_WAIT_BOUND_SECONDS: 1, RATE_LIMIT_RESET_SKEW_SECONDS: WAIT_BOUND })

test('wait calls toward a known reset ask GitHub nothing more, add up their seconds slept and end the lane awaiting-head past the total bound', async () => {
  const { result, launchedAgents, rateLimitSleeps, rateProbeRounds } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_exhausted_calls: 1, rate_reset_in: WITHIN_THE_BOUND } }, tinyBound)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.match(result.reason, /held[\s\S]*waited 2 seconds/)
  assert.equal(waitsOf(launchedAgents, 'scope-resume'), 2)
  assert.deepEqual(rateLimitSleeps, [1, 1])
  assert.equal(rateProbeRounds, 1)
})

// The printer sleeps toward a time at most the total bound plus the skew ahead and reports nothing slept for a later one.
for (const [name, resetIn, sleeps] of [['at the bound sleeps', WAIT_BOUND, true], ['beyond the bound plus the skew skips the sleep', WAIT_BOUND + 2 * WAIT_SKEW, false]]) {
  test(`a rate limit reset ${name}`, async () => {
    const { rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_exhausted_calls: 1000, rate_reset_in: resetIn } }, defaultBound)
    assert.equal(rateLimitSleeps[0] > 0, sleeps, `slept ${rateLimitSleeps[0]}`)
  })
}

// A wait whose sleep reaches the reset lets the rerun go on even when the slept total passes the bound: the reset is checked first.
test('a sleep that reaches the rate limit reset reruns the step although the total slept passes the bound', async () => {
  const reachesReset = withConstants({ ...NO_WAIT, RATE_LIMIT_SLEEP_SECONDS: 30, RATE_LIMIT_WAIT_BOUND_SECONDS: 0 })
  const { result, rateLimitSleeps } = await runLane(resumeArgs, { 'scope-resume': { ...refused, rate_exhausted_calls: 1, rate_reset_in: 3 }, ...throughCi }, reachesReset)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(rateLimitSleeps[0] > 0)
})
