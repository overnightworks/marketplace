// A check red on the base tip is shared only while the branch fails it for the same cause: a failing test the base did not fail is the lane's own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run, redJob, required, check, ciAnswer, driveCi } from './lane_workflow_harness.mjs'

const testCheck = 'Sync check and tests'

const baseLogs = {
  'pytest summary': { log: 'FAILED tests/test_probe.py::test_process_group - boom\n1 failed, 40 passed', main: 'tests/test_probe.py::test_process_group', own: 'tests/test_rate.py::test_retry' },
  'node test tap': { log: 'not ok 7 - process group case\n# fail 1', main: 'process group case', own: 'AC-rate-limit-retry' },
  'node test spec': { log: '✖ process group case (3.1ms)\nℹ fail 1', main: 'process group case', own: 'AC-rate-limit-retry' },
  'pytest summary as gh prints it, with a space in the id': { log: 'Sync\tRun tests\t2026-12-15T10:00:00.0000000Z \u001b[31mFAILED tests/a.py::t[a b] - boom\u001b[0m\n1 failed', main: 'tests/a.py::t[a b]', own: 'tests/b.py::u' },
}

const redWith = (failedTests, baseLog) => {
  const job = { ...redJob(testCheck, 'Run workflow tests'), failedTests }
  return ciAnswer([check(required, 'pass'), check(testCheck, 'fail')], { green: false, failing: job.findings, red: [job], baseChecks: [run(testCheck, 'failure')], base_log: baseLog })
}

for (const [reporter, { log, main, own }] of Object.entries(baseLogs)) {
  test(`ci-own-cause: a test only the branch fails reaches the fixer although main fails the check too (${reporter})`, async () => {
    const { result, launchedAgents } = await driveCi(redWith([main, own], log))
    assert.notEqual(result.status, 'awaiting-head')
    assert.ok(launchedAgents.includes('fix-2'))
  })

  test(`ci-own-cause: the same failing test on the branch and on main stays withheld (${reporter})`, async () => {
    const { result, launchedAgents } = await driveCi(redWith([main], log))
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.match(result.reason, new RegExp(testCheck))
    assert.ok(!launchedAgents.includes('fix-2'))
  })
}

test('ci-own-cause: a branch test that no base log line names reaches the fixer when the base log cannot be read', async () => {
  const { launchedAgents } = await driveCi(redWith(['tests/test_rate.py::test_retry'], undefined))
  assert.ok(launchedAgents.includes('fix-2'))
})

test('ci-own-cause: a red job that names no failing test stays shared by its check name', async () => {
  const { result } = await driveCi(redWith([], 'FAILED tests/test_probe.py::test_process_group - boom'))
  assert.equal(result.status, 'awaiting-head')
})
