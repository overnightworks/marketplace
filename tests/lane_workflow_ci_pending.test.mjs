// A CI answer that is not green while checks are still pending is watched once more and ends the lane awaiting-head on the second pending read; a failed check with a pending one goes to a fixer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tip, lane, required, check, ciAnswer, driveCi, briefStates, runLane, resumeArgs, resumeTip, APPROVE, PASS, greenCi, heldTester, testerLabels, tolerates, redJob, roundTip, reviewedRoundFix, answeredInTheBody, testerFails } from './lane_workflow_harness.mjs'

const stillQueued = [
  ['only pending checks in the listing', [check(required, 'pending'), check('Python: tests', 'pending'), check('lint', 'pass')], undefined, /"Python: tests", "quality \/ verdict"/],
  ['a head run not completed and a required check missing', [check('lint', 'pass')], [{ status: 'queued', name: 'quality' }], /"quality"/],
  ['every listed check passed and a head run not completed', [check(required, 'pass')], [{ status: 'queued', name: 'quality' }], /"quality"/],
]
for (const [what, checks, head_runs, named] of stillQueued) {
  test(`ci-pending: a not green answer without failing checks and ${what} ends awaiting-head at ci with no fixer`, async () => {
    const stillPending = ciAnswer(checks, { green: false })
    const { result, launchedAgents } = await driveCi(stillPending, lane, { head_runs }, { 'ci-1': stillPending, 'ci-read-1': { head_runs } })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.match(result.reason, named)
    assert.match(result.reason, new RegExp(`pr ${lane.pr} and tip ${tip}`))
    assert.ok(!launchedAgents.includes('fix-2'))
    assert.deepEqual(result.history.at(-1), { ...result.history.at(-1), by: 'ci-1', verdict: 'PENDING', blocking: [] })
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
    const { result, launchedAgents } = await driveCi(answer, lane, undefined, { 'ci-1': answer })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.ok(!launchedAgents.includes('fix-2'))
    assert.deepEqual(result.history.find(entry => entry.by === 'ci-0'), { ...result.history.find(entry => entry.by === 'ci-0'), verdict: 'PENDING', blocking: [] })
  })
}

test('ci-pending: a watcher checks entry with only passed checks, an open head run and the required verdict missing ends awaiting-head at ci, PENDING, naming the run', async () => {
  const answer = ciAnswer([check('lint', 'pass')], { green: false, failing: [pendingWatcherFinding] })
  const queued = { head_runs: [{ status: 'queued', name: 'CI' }] }
  const { result, launchedAgents } = await driveCi(answer, lane, queued, { 'ci-1': answer, 'ci-read-1': queued })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.deepEqual(result.history.find(entry => entry.by === 'ci-0'), { ...result.history.find(entry => entry.by === 'ci-0'), verdict: 'PENDING', blocking: [] })
  assert.match(result.reason, /"CI"/)
})

// A watcher that is not green and names nothing leaves the relay's read to decide, so no fixer starts without a finding.
const unnamedRed = (checks, extra) => ciAnswer(checks, { green: false, ...extra })

test('ci-pending: a not green answer that names no red check over a listing that proves green goes on as green with no fixer', async () => {
  const unnamed = unnamedRed([check(required, 'pass'), check('lint', 'skipping')], { head_runs: [{ status: 'completed', name: 'quality' }] })
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { ...unnamed, head: resumeTip } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(launchedAgents.filter(label => /^fix-/.test(label)), [])
  assert.equal(result.spent.total, 0)
  assert.deepEqual(result.history.filter(entry => entry.by.startsWith('ci-')).map(entry => [entry.verdict, entry.blocking]), [['GREEN', []]])
})

test('ci-pending: a not green answer that names no red check, with a check pending and a reading failed, ends awaiting-head at ci as PENDING', async () => {
  const unnamed = unnamedRed([check(required, 'pending')])
  const read = { changed_code: 1, changed_error: 'HTTP 503' }
  const { result } = await driveCi(unnamed, lane, read, { 'ci-1': unnamed, 'ci-read-1': read })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.equal(result.history.at(-1).verdict, 'PENDING')
})

const unshownReads = [
  ['the required checks cannot be read', [check(required, 'pass')], { rules_code: 1, rules_error: 'HTTP 500' }, /required checks of the base branch could not be read[\s\S]*HTTP 500/],
  ['the runs of the head cannot be listed', [check(required, 'pass')], { runlist_code: 1, runlist_error: 'HTTP 502' }, /workflow runs of the pull request head could not be read[\s\S]*HTTP 502/],
  ['the changed files cannot be listed', [check(required, 'pass')], { changed_code: 1, changed_error: 'HTTP 503' }, /changed files of the pull request could not be listed[\s\S]*HTTP 503/],
  ['the listing cannot be read', [], { checks_code: 1, checks_error: 'HTTP 504' }, /gh pr checks exited 1: HTTP 504/],
  ['a listed check was cancelled', [check(required, 'pass'), check('lint', 'cancel')], {}, /check "lint" is cancel/],
]
for (const [what, checks, read, named] of unshownReads) {
  test(`ci-pending: a not green answer that names no red check, where ${what}, ends awaiting-head at ci with no fixer`, async () => {
    const unnamed = unnamedRed(checks)
    const { result, launchedAgents } = await driveCi(unnamed, lane, read, { 'ci-read-0': { ...unnamed, ...read } })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
    assert.match(result.reason, named)
    assert.match(result.reason, new RegExp(`pr ${lane.pr} and tip ${tip}`))
    assert.ok(!launchedAgents.some(label => /^fix-/.test(label) && label !== 'fix-1'), launchedAgents.join())
  })
}

// The verdict check appears only after the checks it waits on: the watcher keeps watching until it has a conclusion, and a bound that ends first is not red.
test('ci-pending: a watcher green answer whose listing lacks a required check ends awaiting-head at ci, PENDING, naming the context and without a fixer', async () => {
  const unproven = ciAnswer([check('lint', 'pass'), check('Python: tests', 'pass')])
  const { result, launchedAgents } = await driveCi(unproven, lane, undefined, { 'ci-1': unproven })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /"quality \/ verdict"/)
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'PENDING')
})

test('ci-pending: a watcher green answer with two required contexts, one passed and one missing, ends awaiting-head at ci, PENDING, naming the missing one', async () => {
  const oneMissing = ciAnswer([check('Python: tests', 'pass')], { requiredChecks: ['Python: tests', required] })
  const { result, launchedAgents } = await driveCi(oneMissing, lane, undefined, { 'ci-1': oneMissing })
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
  const noCheck = ciAnswer([], { green: false })
  const { result, launchedAgents } = await driveCi(noCheck, lane, undefined, { 'ci-1': noCheck })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /No CI check registered[\s\S]*delivery bound/)
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'PENDING')
})

test('ci-pending: a head whose gh pr checks exits 1 with no checks reported ends awaiting-head at ci with no fixer', async () => {
  const noCheck = ciAnswer([], { green: false })
  const unreported = { checks_code: 1, checks_error: "no checks reported on the 'b' branch" }
  const { result, launchedAgents } = await driveCi(noCheck, lane, unreported, { 'ci-1': noCheck, 'ci-read-1': unreported })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /No CI check registered[\s\S]*delivery bound/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

const restLanding = (result) => (result.requiredHeadActions ?? []).some(action => /check-runs/.test(action) && /landing run/.test(action))
const noCheckAnswer = ciAnswer([], { green: false, head: resumeTip })
const approvedAndTested = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': noCheckAnswer, 'ci-1': noCheckAnswer }
const testerFailed = { ...approvedAndTested, 'e2e-0': testerFails }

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

const pendingAtTip = ciAnswer([check(required, 'pending')], { head: resumeTip, green: false })

test('ci-pending: the pending stop names no REST landing action when the tester failed at the tip and the fix answered in the pull request text only', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, e2eAfterCi: true }, { ...testerFailed, 'ci-0': greenCi(resumeTip), 'fix-1': answeredInTheBody, 'r1-review': APPROVE, 'ci-1': pendingAtTip, 'ci-2': pendingAtTip })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  const judged = ['e2e-0', 'review'].map(by => result.history.findLast(entry => entry.by === by))
  assert.deepEqual(judged.map(entry => [entry.verdict, entry.tip]), [['FAIL', resumeTip], ['APPROVE', resumeTip]])
  assert.ok(!restLanding(result), JSON.stringify(result.requiredHeadActions))
})
const firstWatchPends = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': pendingAtTip }

test('ci-pending: CI that finishes green in the second watch reaches ready-to-land with one review and names that watch', tolerates, async () => {
  const { result, launchedAgents, agentCalls } = await runLane(resumeArgs, { ...firstWatchPends, 'ci-1': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(launchedAgents.filter(label => /^r\d-review$/.test(label)), ['r0-review'])
  assert.equal(result.spent.total, 0)
  assert.match(result.ciSecondWatch, /second watch, ci-1/)
  assert.ok(agentCalls['ci-1'].prompt.includes(`#${resumeArgs.pr}`))
  assert.deepEqual(result.history.filter(entry => entry.by.startsWith('ci-')).map(entry => [entry.by, entry.verdict]), [['ci-0', 'PENDING'], ['ci-1', 'GREEN']])
})

test('ci-pending: a lane whose first CI read finishes says nothing about a second watch', tolerates, async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(!('ciSecondWatch' in result))
  assert.ok(!launchedAgents.includes('ci-1'))
})

test('ci-pending: CI that turns red in the second watch starts the fixer', async () => {
  const red = ciAnswer([check('b', 'fail'), check(required, 'pass')], { green: false })
  const { launchedAgents } = await driveCi(pendingAtTip, lane, undefined, { 'ci-1': red })
  assert.ok(launchedAgents.includes('fix-2'), launchedAgents.join())
})

test('ci-pending: a second pending read ends awaiting-head at ci, saying CI was still pending at two watches and naming both', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...firstWatchPends, 'ci-1': pendingAtTip })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /pending at two watches[\s\S]*ci-0[\s\S]*ci-1/)
  assert.ok(!launchedAgents.includes('ci-2'))
})

test('ci-pending: a tester still running at the first pending read is awaited once and not started again', tolerates, async () => {
  const tester = heldTester()
  const finishesInSecondWatch = () => { tester.resolve(PASS); return greenCi(resumeTip) }
  const { result, launchedAgents } = await runLane(resumeArgs, { ...firstWatchPends, 'e2e-0': tester.answer, 'ci-1': finishesInSecondWatch, 'ci-read-1': { checks: [check(required, 'pass')] } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  assert.equal(result.history.filter(entry => entry.by.startsWith('e2e')).length, 1)
})

test('ci-pending: a pending read after a setup-step re-run ends the run without a second re-run of the job', async () => {
  const job = redJob('Node: tests', 'Set up job')
  const red = ciAnswer([check(required, 'pass'), check('Node: tests', 'fail')], { green: false, failing: job.findings, red: [job] })
  const stillRunning = { link: job.link, bucket: 'pending', findings: [] }
  const listing = { checks: [check(required, 'pass'), check('Node: tests', 'pending')] }
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': red, 'ci-0-rerun-1': stillRunning, 'ci-read-0': listing, 'ci-1': red, 'ci-1-rerun-1': stillRunning, 'ci-read-1': listing })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.deepEqual(launchedAgents.filter(label => /-rerun-/.test(label)), ['ci-0-rerun-1'])
})

test('ci-pending: the second watch starts no second tester when the first tester settled on an earlier tip', tolerates, async () => {
  const tester = heldTester()
  const pendingAfterFix = ciAnswer([check(required, 'pending')], { head: roundTip(1), green: false })
  const { launchedAgents } = await runLane(resumeArgs, {
    'r0-review': APPROVE, 'e2e-0': tester.answer, 'ci-0': ciAnswer([check('b', 'fail'), check(required, 'pass')], { head: resumeTip, green: false }),
    'fix-1': { ...reviewedRoundFix(1), files: ['src/x.py'] }, 'r1-review': APPROVE,
    'ci-1': () => { tester.resolve({ ...PASS, testedTip: resumeTip }); return pendingAfterFix }, 'ci-2': pendingAfterFix,
  })
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
})

const lostSecondWatches = [
  ['a watcher that returned no result', { 'ci-1': null }, /the CI watcher returned no result/],
  ['a watcher that ends with a problem', { 'ci-1': { ...pendingAtTip, problem: 'ran out of turns' } }, /the CI watcher ran out of turns/],
  ['a CI read that cannot read the pull request', { 'ci-1': pendingAtTip, 'ci-read-1': { view_code: 1, view_error: 'gh: HTTP 500' } }, /could not read the pull request[\s\S]*HTTP 500/],
]
for (const [what, secondWatch, cause] of lostSecondWatches) {
  test(`ci-pending: a second watch lost to ${what} ends awaiting-head at ci as a pending stop that names the first watch`, async () => {
    const { result } = await runLane(resumeArgs, { ...firstWatchPends, ...secondWatch })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
    assert.match(result.reason, new RegExp(`pending at the first watch, ci-0 at ${resumeTip}`))
    assert.match(result.reason, cause)
    assert.match(result.reason, new RegExp(`pr ${resumeArgs.pr} and tip ${resumeTip}`))
    assert.ok(result.resume)
    assert.ok(restLanding(result), JSON.stringify(result.requiredHeadActions))
  })
}

const limitReached = () => { throw new Error("You've hit your weekly limit · resets Nov 20") }
const limitedSecondWatches = [
  ['watcher', { 'ci-1': limitReached }],
  ['CI read', { 'ci-1': pendingAtTip, 'ci-read-1': limitReached }],
]
for (const [what, secondWatch] of limitedSecondWatches) {
  test(`ci-pending: a second watch whose ${what} hits the Claude usage limit ends as a usage-limit stop that names the first watch`, async () => {
    const { result } = await runLane(resumeArgs, { ...firstWatchPends, ...secondWatch })
    assert.deepEqual([result.status, result.stage, result.claudeLimit?.resetsAt], ['awaiting-head', 'ci', 'Nov 20'], result.reason)
    assert.match(result.reason, /usage limit[\s\S]*resets Nov 20/)
    assert.match(result.reason, new RegExp(`pending at the first watch, ci-0 at ${resumeTip}`))
    assert.ok(result.resume)
  })
}

const redInSecondWatch = ciAnswer([check('b', 'fail'), check(required, 'pass')], { head: resumeTip, green: false })
const otherLostWatches = [
  ['the first watch', { 'ci-0': null }],
  ['a watch after the second', { 'ci-0': pendingAtTip, 'ci-1': redInSecondWatch, 'fix-1': reviewedRoundFix(1), 'r1-review': APPROVE, 'ci-2': null }],
]
for (const [what, watches] of otherLostWatches) {
  test(`ci-pending: ${what} lost ends the lane failed at ci`, async () => {
    const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, ...watches })
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'], result.reason)
  })
}

const failedTester = { verdict: 'FAIL', blocking: [{ where: 'x.py:9', kind: 'defect', text: 'the save button does nothing', rule: 'r', evidence: 'e' }], followups: [], testedTip: resumeTip }
const stopsAfterSecondWatch = [
  ['a second pending read', pendingAtTip],
  ['an unreachable second watch', { ...pendingAtTip, unreachable: 'GitHub is unreachable.' }],
]
for (const [what, secondAnswer] of stopsAfterSecondWatch) {
  test(`ci-pending: ${what} carries the findings of a tester that failed during the second watch`, tolerates, async () => {
    const tester = heldTester()
    const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': tester.answer, 'ci-0': pendingAtTip, 'ci-1': () => { tester.resolve(failedTester); return secondAnswer } })
    assert.equal(result.status, 'awaiting-head', result.reason)
    assert.deepEqual([result.testerAtStop?.verdict, result.testerAtStop?.blocking[0].text], ['FAIL', 'the save button does nothing'])
  })
}

test('ci-pending: a stop for a read that shows neither green nor pending carries the findings of a tester that had already failed', async () => {
  const unshown = ciAnswer([check(required, 'pass'), check('lint', 'cancel')], { head: resumeTip, green: false })
  const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': failedTester, 'ci-0': unshown })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.deepEqual([result.testerAtStop?.verdict, result.testerAtStop?.blocking[0].text], ['FAIL', 'the save button does nothing'])
})

test('ci-pending: the one second watch stays spent on a later tip', async () => {
  const pendingAfterFix = ciAnswer([check(required, 'pending')], { head: roundTip(1), green: false })
  const { result, launchedAgents } = await runLane(resumeArgs, {
    'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': pendingAtTip, 'ci-1': ciAnswer([check('b', 'fail'), check(required, 'pass')], { head: resumeTip, green: false }),
    'fix-1': reviewedRoundFix(1), 'r1-review': APPROVE, 'ci-2': pendingAfterFix, 'ci-3': pendingAfterFix,
  })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.ok(launchedAgents.includes('ci-2') && !launchedAgents.includes('ci-3'), launchedAgents.join())
  assert.match(result.reason, /pending at two watches[\s\S]*ci-0[\s\S]*ci-2/)
})
