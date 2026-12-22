// A CI answer that is not green while checks are still pending ends the lane awaiting-head; a failed check with a pending one goes to a fixer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tip, lane, required, check, ciAnswer, driveCi, briefStates, runLane, resumeArgs, resumeTip, APPROVE, PASS, greenCi } from './lane_workflow_harness.mjs'

const stillQueued = [
  ['only pending checks in the listing', [check(required, 'pending'), check('Python: tests', 'pending'), check('lint', 'pass')], undefined, /"Python: tests", "quality \/ verdict"/],
  ['a head run not completed and a required check missing', [check('lint', 'pass')], [{ status: 'queued', name: 'quality' }], /"quality"/],
]
for (const [what, checks, head_runs, named] of stillQueued) {
  test(`ci-pending: a not green answer without failing checks and ${what} ends awaiting-head at ci with no fixer`, async () => {
    const { result, launchedAgents } = await driveCi(ciAnswer(checks, { green: false }), lane, { head_runs })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.match(result.reason, named)
    assert.match(result.reason, new RegExp(`pr ${lane.pr} and tip ${tip}`))
    assert.ok(!launchedAgents.includes('fix-2'))
    assert.deepEqual(result.history.at(-1), { ...result.history.at(-1), by: 'ci-0', verdict: 'PENDING', blocking: [] })
  })
}

const pendingWatcherFinding = { where: 'checks', kind: 'test-gap', text: 'CI is not finished, which is not a failure', rule: 'CI must finish', evidence: 'gh pr checks lists pending checks' }
const manyPending = [...Array.from({ length: 17 }, (_, index) => check(`job ${index}`, 'pending')), check('lint', 'pass')]

const redWhilePending = [
  ['a failed check and a pending check in the listing', ciAnswer([check('b', 'fail'), check(required, 'pending')], { green: false })],
  ['a mergeable finding of the watcher and only pending checks in the listing', ciAnswer([check(required, 'pending')], { green: false, failing: [{ where: 'mergeable', kind: 'defect', text: 'the pull request conflicts with main', rule: 'r', evidence: 'CONFLICTING' }] })],
]
for (const [what, answer] of redWhilePending) {
  test(`ci-pending: a not green answer with ${what} goes to a fixer and is RED`, async () => {
    const { result, launchedAgents } = await driveCi(answer)
    assert.ok(launchedAgents.includes('fix-2'))
    assert.notEqual(result.status, 'awaiting-head')
    assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'RED')
  })
}

const watcherFindingIgnored = [
  ['a watcher failing entry and only pending checks in the listing', ciAnswer([check(required, 'pending')], { green: false, failing: [{ where: 'b', kind: 'defect', text: 'fails', rule: 'CI check b', evidence: 'boom' }] })],
  ['a checks test-gap entry, 17 pending checks and the required verdict missing', ciAnswer(manyPending, { green: false, failing: [pendingWatcherFinding] })],
  ['a watcher failing entry that only restates the missing required check and every listed check passed', ciAnswer([check('lint', 'pass'), check('Python: tests', 'pass')], { green: false, failing: [{ where: required, kind: 'defect', text: `Required status check '${required}' did not run`, rule: 'CI check ' + required, evidence: 'the check is absent from gh pr checks' }] })],
]
for (const [what, answer] of watcherFindingIgnored) {
  test(`ci-pending: a not green answer with ${what} ends awaiting-head at ci with no fixer, PENDING and without blocking`, async () => {
    const { result, launchedAgents } = await driveCi(answer)
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.ok(!launchedAgents.includes('fix-2'))
    assert.deepEqual(result.history.find(entry => entry.by === 'ci-0'), { ...result.history.find(entry => entry.by === 'ci-0'), verdict: 'PENDING', blocking: [] })
  })
}

test('ci-pending: a watcher checks entry with only passed checks, an open head run and the required verdict missing ends awaiting-head at ci, PENDING, naming the run', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check('lint', 'pass')], { green: false, failing: [pendingWatcherFinding] }), lane, { head_runs: [{ status: 'queued', name: 'CI' }] })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.deepEqual(result.history.find(entry => entry.by === 'ci-0'), { ...result.history.find(entry => entry.by === 'ci-0'), verdict: 'PENDING', blocking: [] })
  assert.match(result.reason, /"CI"/)
})

test('ci-pending: a completed head run leaves a not green answer without pending checks to today\'s handling', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pass')], { green: false }), lane, { head_runs: [{ status: 'completed', name: 'quality' }] })
  assert.notEqual(result.status, 'awaiting-head')
  assert.equal(result.history.at(-1).verdict, 'RED')
})

// The verdict check appears only after the checks it waits on: the watcher keeps watching until it has a conclusion, and a bound that ends first is not red.
test('ci-pending: a watcher green answer whose listing lacks a required check ends awaiting-head at ci, PENDING, naming the context and without a fixer', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check('lint', 'pass'), check('Python: tests', 'pass')]))
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /"quality \/ verdict"/)
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'PENDING')
})

test('ci-pending: a watcher green answer with two required contexts, one passed and one missing, ends awaiting-head at ci, PENDING, naming the missing one', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check('Python: tests', 'pass')], { requiredChecks: ['Python: tests', required] }))
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /"quality \/ verdict"/)
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'PENDING')
})

test('ci-pending: the watcher is told to keep watching while a required context is missing, after every run of head completed too', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  const brief = agentCalls['ci-0'].prompt
  await briefStates(brief, 'PENDING_REWATCH_RULE')
  assert.match(brief, /also when every run of head has completed/)
  assert.match(brief, /reports it as not driven and names the context/)
})

test('ci-pending: a head with no check and no open run after the delivery bound ends awaiting-head at ci with the bound\'s reason and no fixer', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([], { green: false }))
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /No CI check registered[\s\S]*delivery bound/)
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'PENDING')
})

test('ci-pending: a head whose gh pr checks exits 1 with no checks reported ends awaiting-head at ci with no fixer', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([], { green: false }), lane, { checks_code: 1, checks_error: "no checks reported on the 'b' branch" })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /No CI check registered[\s\S]*delivery bound/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

const restLanding = (result) => (result.requiredHeadActions ?? []).some(action => /check-runs/.test(action) && /landing run/.test(action))
const noCheckAnswer = ciAnswer([], { green: false, head: resumeTip })
const approvedAndTested = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': noCheckAnswer }
const testerFailed = { ...approvedAndTested, 'e2e-0': { verdict: 'FAIL', blocking: [{ where: 'x', kind: 'defect', text: 't', rule: 'r', evidence: 'e' }], followups: [] } }

test('ci-pending: the pending stop names the REST landing action when review approved and the tester passed on the tip', async () => {
  const { result } = await runLane(resumeArgs, approvedAndTested)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.ok(restLanding(result), JSON.stringify(result.requiredHeadActions))
})

test('ci-pending: the pending stop names no REST landing action when the tester has not passed', async () => {
  const { result } = await runLane(resumeArgs, testerFailed)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.ok(!restLanding(result))
})
