// A red job that failed in its setup, or that the fixer disputes as a flake, is re-run once before the head hears of it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, run, defectWithoutDraft, redOnHead, redJob, advisoryFinding, tip, lane, required, check, ciAnswer, driveCi, heldTester, tolerates } from './lane_workflow_harness.mjs'

const redWatch = (jobs, checks = jobs.map(job => check(job.name, 'fail'))) => ciAnswer([check(required, 'pass'), ...checks], { green: false, failing: jobs.flatMap(job => job.findings), red: jobs })
const rerunLabels = (launchedAgents) => launchedAgents.filter(label => label.startsWith('ci-0-rerun'))

test('ci-setup-failure: two red checks are both handed to the fixer and nothing is re-run', async () => {
  const { agentCalls, launchedAgents } = await driveCi(redWatch([redJob('Node: tests', 'Run the node tests'), redJob('Python: tests', 'Run the python tests', ['11', '23'])]))
  assert.match(agentCalls['fix-2'].prompt, /Node: tests/)
  assert.match(agentCalls['fix-2'].prompt, /Python: tests/)
  assert.deepEqual(rerunLabels(launchedAgents), [])
})

const setupFailure = redJob('Node: tests', 'Set up job')

for (const [what, step] of [['a test step', 'Run the node tests'], ['an unreadable step', null], ['a step whose name only contains a setup step name', 'Set up job and run tests']]) {
  test(`ci-setup-failure: a job that failed in ${what} is reported at once without a second agent call`, async () => {
    const { agentCalls, launchedAgents } = await driveCi(redWatch([redJob('Node: tests', step)]))
    assert.match(agentCalls['fix-2'].prompt, /Node: tests fails/)
    assert.deepEqual(rerunLabels(launchedAgents), [])
  })
}

test('ci-setup-failure: a setup failure next to a test failure is reported at once without a re-run', async () => {
  const { launchedAgents } = await driveCi(redWatch([setupFailure, redJob('Python: tests', 'Run the python tests', ['11', '23'])]))
  assert.deepEqual(rerunLabels(launchedAgents), [])
})

test('ci-setup-failure: a setup failure is re-run once with --job and a changed link takes the second finding', async () => {
  const second = { ...redOnHead('Node: tests'), text: 'Node: tests fails again after the re-run' }
  const rerun = { link: 'https://github.com/o/n/actions/runs/11/job/99', bucket: 'fail', findings: [second] }
  const { agentCalls, launchedAgents } = await driveCi(redWatch([setupFailure]), lane, undefined, { 'ci-0-rerun-1': rerun })
  assert.deepEqual(rerunLabels(launchedAgents), ['ci-0-rerun-1'])
  assert.match(agentCalls['ci-0-rerun-1'].prompt, /gh run rerun 11 --job 22/)
  assert.match(agentCalls['fix-2'].prompt, /fails again after the re-run/)
  assert.doesNotMatch(agentCalls['fix-2'].prompt, /Node: tests fails\b(?! again)/)
})

const keepsTheFirstFinding = {
  'a re-run that fails under a changed link with no finding': { link: 'https://github.com/o/n/actions/runs/11/job/99', bucket: 'fail', findings: [] },
  'a re-run whose link is unchanged': { link: setupFailure.link, bucket: 'pass', findings: [] },
  'a re-run agent that ends without a result': undefined,
}
for (const [name, rerun] of Object.entries(keepsTheFirstFinding)) {
  test(`ci-setup-failure: a setup failure with ${name} keeps the first finding`, async () => {
    const { agentCalls } = await driveCi(redWatch([setupFailure]), lane, undefined, rerun && { 'ci-0-rerun-1': rerun })
    assert.match(agentCalls['fix-2'].prompt, /Node: tests fails/)
  })
}

test('ci-setup-failure: with repo set the re-run targets that repository and does not enter the worktree', async () => {
  const { agentCalls } = await driveCi(redWatch([setupFailure]), { ...lane, repo: 'o/n' })
  const brief = agentCalls['ci-0-rerun-1'].prompt
  assert.match(brief, /gh run rerun 11 -R o\/n --job 22/)
  assert.doesNotMatch(brief, /cd '\/w'/)
})

test('ci-setup-failure: the re-run brief calls a check that only misses an artifact of a failed run derived', async () => {
  const { agentCalls } = await driveCi(redWatch([setupFailure]))
  assert.match(agentCalls['ci-0-rerun-1'].prompt, /is derived too when another check of the same run failed on its own/)
})

test('ci-setup-failure: a setup failure whose re-run passes under a changed link reaches ready-to-land', async () => {
  const rerun = { link: 'https://github.com/o/n/actions/runs/11/job/99', bucket: 'pass', findings: [] }
  const { result } = await driveCi(redWatch([setupFailure], [check('Node: tests', 'pass')]), lane, undefined, { 'ci-0-rerun-1': rerun })
  assert.equal(result.status, 'ready-to-land', result.reason)
})

const flakeFix = (...wheres) => ({ head: tip, mergeResolvedLaneConflict: false, files: [], regression: [], blocked: false, disputed: wheres.map((where, index) => ({ finding: index + 1, where, text: `${where} fails`, counterEvidence: 'the same job passes on main; the failing test is not in the diff' })) })
const reranPass = { link: 'https://github.com/o/n/actions/runs/11/job/99', bucket: 'pass', findings: [] }

test('ci-flake-rerun: every CI finding disputed with nothing committed re-runs the job, goes on when it passes and keeps the flake in the follow-ups', async () => {
  const { result, agentCalls, launchedAgents } = await driveCi(redWatch([redJob('Node: tests', 'Run the node tests')]), lane, undefined, { 'fix-2': flakeFix('Node: tests'), 'ci-1-rerun-1': reranPass, 'ci-read-1': { checks: [check(required, 'pass'), check('Node: tests', 'pass')] } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.match(agentCalls['ci-1-rerun-1'].prompt, /gh run rerun 11 --job 22/)
  assert.ok(!launchedAgents.includes('ci-1'))
  assert.deepEqual(result.disputed, [])
  assert.match(result.followups.map(f => f.text).join('\n'), /Node: tests fails[\s\S]*the same job passes on main/)
})

test('ci-flake-rerun: a dispute names its finding by number, so a where worded differently still re-runs the job', async () => {
  const sonar = redJob('quality / sonar', 'Run sonar')
  sonar.findings[0].where = 'scripts/card_drive.py (line not printed in the sonar listing)'
  const dispute = flakeFix('scripts/card_drive.py (python:S7492, Unpack this comprehension expression)')
  const { result, agentCalls } = await driveCi(redWatch([sonar]), lane, undefined, { 'fix-2': dispute, 'ci-1-rerun-1': reranPass, 'ci-read-1': { checks: [check(required, 'pass'), check('quality / sonar', 'pass')] } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.match(agentCalls['ci-1-rerun-1'].prompt, /gh run rerun 11 --job 22/)
})

const rerunRed = { link: 'https://github.com/o/n/actions/runs/11/job/99', bucket: 'fail', findings: [redOnHead('Node: tests')] }

test('ci-flake-rerun: a setup failure whose re-run stays red and whose findings the fixer then disputes goes to the head', async () => {
  const { result, launchedAgents } = await driveCi(redWatch([setupFailure]), lane, undefined, { 'ci-0-rerun-1': rerunRed, 'fix-2': flakeFix('Node: tests') })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.deepEqual(rerunLabels(launchedAgents), ['ci-0-rerun-1'])
})

test('ci-flake-rerun: a pending read after the re-run ends awaiting-head at ci without a second watch', async () => {
  const ownJob = redJob('Node: tests', 'Run the node tests')
  const stillRunning = { checks: [check(required, 'pass'), check('Node: tests', 'pending')] }
  const stillGoing = { ...reranPass, bucket: 'pending' }
  const { result, launchedAgents } = await driveCi(redWatch([ownJob]), lane, undefined, { 'fix-2': flakeFix('Node: tests'), 'ci-1-rerun-1': stillGoing, 'ci-read-1': stillRunning })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.doesNotMatch(result.reason, /two watches/)
  assert.ok(!launchedAgents.includes('ci-2'), launchedAgents.join())
})

test('ci-flake-rerun: a red after the re-run goes to the head', async () => {
  const { result, launchedAgents } = await driveCi(redWatch([redJob('Node: tests', 'Run the node tests')]), lane, undefined, { 'fix-2': flakeFix('Node: tests'), 'ci-1-rerun-1': rerunRed })
  assert.equal(result.status, 'awaiting-head', result.reason)
  assert.equal(result.stage, 'fix')
  assert.equal(result.disputed.length, 1)
  assert.deepEqual(launchedAgents.filter(label => label.startsWith('ci-1-rerun')), ['ci-1-rerun-1'])
})

const failedTester = { verdict: 'FAIL', blocking: [{ ...defectWithoutDraft, where: 'x.py:9', text: 'the save button does nothing' }], followups: [], testedTip: tip }
for (const [what, rerunAnswer, read, stage] of [
  ['a pending read after the re-run, with no earlier pending watch,', { ...reranPass, bucket: 'pending' }, { checks: [check(required, 'pass'), check('Node: tests', 'pending')] }, 'ci'],
  ['a red after the re-run', rerunRed, undefined, 'fix'],
]) {
  test(`ci-flake-rerun: ${what} carries the findings of a tester that failed during the re-run`, tolerates, async () => {
    const tester = heldTester()
    const ownJob = redJob('Node: tests', 'Run the node tests')
    const { result } = await driveCi(redWatch([ownJob]), lane, undefined, {
      'e2e-0': tester.answer, 'fix-2': flakeFix('Node: tests'),
      'ci-1-rerun-1': () => { tester.resolve(failedTester); return rerunAnswer },
      ...(read && { 'ci-read-1': read }),
    })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', stage], result.reason)
    assert.deepEqual([result.testerAtStop?.verdict, result.testerAtStop?.blocking[0].text], ['FAIL', 'the save button does nothing'])
  })
}

test('ci-flake-rerun: a disputed own flake next to a shared red re-runs only the own job and, once it passes, ends at ci with the shared reason', async () => {
  const sharedJob = redJob('quality / hygiene', 'Run hygiene', ['11', '23'])
  const ownJob = redJob('Node: tests', 'Run the node tests')
  const baseChecks = [run('quality / hygiene', 'failure'), run('Node: tests', 'success')]
  const stillShared = { checks: [check(required, 'pass'), check('quality / hygiene', 'fail'), check('Node: tests', 'pass')], base_runs: baseChecks }
  const { result, agentCalls } = await driveCi(ciAnswer([check(required, 'pass'), check('quality / hygiene', 'fail'), check('Node: tests', 'fail')], { green: false, failing: [...sharedJob.findings, ...ownJob.findings], red: [sharedJob, ownJob], baseChecks }), lane, undefined, { 'fix-2': flakeFix('Node: tests'), 'ci-1-rerun-1': reranPass, 'ci-read-1': stillShared })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /quality \/ hygiene/)
  assert.match(agentCalls['ci-1-rerun-1'].prompt, /gh run rerun 11 --job 22/)
  assert.doesNotMatch(agentCalls['ci-1-rerun-1'].prompt, /--job 23/)
})

test('ci-flake-rerun: a red job holding only a withheld advisory is not re-run beside a disputed own flake', async () => {
  const advisoryJob = { ...redJob('quality / check', 'Run check', ['11', '23']), findings: [advisoryFinding()] }
  const ownJob = redJob('Node: tests', 'Run the node tests')
  const stillAdvisory = { checks: [check(required, 'pass'), check('quality / check', 'fail'), check('Node: tests', 'pass')] }
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass'), check('quality / check', 'fail'), check('Node: tests', 'fail')], { green: false, failing: [...advisoryJob.findings, ...ownJob.findings], red: [advisoryJob, ownJob], changedFiles: ['src/a.py'] }), lane, undefined, { 'fix-2': flakeFix('Node: tests'), 'ci-1-rerun-1': reranPass, 'ci-read-1': stillAdvisory })
  assert.match(agentCalls['ci-1-rerun-1'].prompt, /gh run rerun 11 --job 22/)
  assert.doesNotMatch(agentCalls['ci-1-rerun-1'].prompt, /--job 23/)
})

test('ci-flake-rerun: a dispute of only some CI findings goes to the head without a re-run', async () => {
  const { result, launchedAgents } = await driveCi(redWatch([redJob('Node: tests', 'Run the node tests'), redJob('Python: tests', 'Run the python tests', ['11', '23'])]), lane, undefined, { 'fix-2': flakeFix('Node: tests') })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.deepEqual(launchedAgents.filter(label => label.includes('rerun')), [])
})

test('ci-flake-rerun: a dispute numbered for one of two CI findings that share a where goes to the head without a re-run', async () => {
  const job = redJob('Node: tests', 'Run the node tests')
  job.findings.push({ ...job.findings[0], text: 'Node: tests fails a second way' })
  const { result, launchedAgents } = await driveCi(redWatch([job]), lane, undefined, { 'fix-2': flakeFix('Node: tests') })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.deepEqual(launchedAgents.filter(label => label.includes('rerun')), [])
})

test('ci-flake-rerun: a disputed non-CI finding goes to the head without a re-run', async () => {
  const dispute = flakeFix('x.py:1')
  const { result, launchedAgents } = await runLane({ ...lane, fixFirst: [{ ...defectWithoutDraft, where: 'x.py:1' }] }, { 'fix-1': dispute })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.equal(result.resume, undefined)
  assert.match(result.noResume, /committed nothing/)
  assert.deepEqual(launchedAgents.filter(label => label.includes('rerun')), [])
})

test('ci-flake-rerun: a disputed CI finding of a check the watcher listed no red job for goes to the head without a re-run', async () => {
  const unlisted = ciAnswer([check(required, 'pass'), check('Node: tests', 'fail')], { green: false, failing: [redOnHead('Node: tests')] })
  const { result, launchedAgents } = await driveCi(unlisted, lane, undefined, { 'fix-2': flakeFix('Node: tests') })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.deepEqual(launchedAgents.filter(label => label.includes('rerun')), [])
})

test('ci-flake-rerun: an add of the final record that aco refuses after a re-run ends awaiting-head at record naming ready-to-land', async () => {
  const refusal = 'only the holder may add a run to #1'
  const { result } = await driveCi(redWatch([redJob('Node: tests', 'Run the node tests')]), lane, undefined, { 'fix-2': flakeFix('Node: tests'), 'ci-1-rerun-1': reranPass, 'ci-read-1': { checks: [check(required, 'pass'), check('Node: tests', 'pass')] }, add: { add_error: refusal, adds_before_add_refusal: 2 } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, new RegExp(`${refusal}[\\s\\S]*would have ended ready-to-land`))
})

test('ci-flake-rerun: a CI-only dispute with nothing committed names the REST landing action when review approved and the tester passed on the tip', async () => {
  const unlisted = ciAnswer([check(required, 'pass'), check('Node: tests', 'fail')], { green: false, failing: [redOnHead('Node: tests')] })
  const { result } = await driveCi(unlisted, lane, undefined, { 'fix-2': flakeFix('Node: tests') })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.ok(result.requiredHeadActions.some(action => /check-runs/.test(action) && /landing run/.test(action)), JSON.stringify(result.requiredHeadActions))
  assert.doesNotMatch(result.noResume, /no run form/)
})

test('ci-flake-rerun: a dispute of a non-CI finding names no REST landing action', async () => {
  const { result } = await runLane({ ...lane, fixFirst: [{ ...defectWithoutDraft, where: 'x.py:1' }] }, { 'fix-1': flakeFix('x.py:1') })
  assert.ok(!(result.requiredHeadActions ?? []).some(action => /check-runs/.test(action)))
})
