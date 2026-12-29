// The explorative tester runs as laneTest inside the lane script; a crash or a malformed answer fails the lane at test naming it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumedLane, resumeArgs, resumeFix, APPROVE, PASS, greenCi, partReplaced, briefStates, laneExport } from './lane_workflow_harness.mjs'

const driveTester = (options) => runLane(resumedLane, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumedLane.tip) }, options)

test('a tester part that throws fails the lane at test naming the error', async () => {
  const { result } = await driveTester({ transform: partReplaced('laneTest', "throw new Error('the child exploded')") })
  assert.deepEqual([result.status, result.stage], ['failed', 'test'])
  assert.match(result.reason, /the child exploded/)
})

test('every follow-up the lane reports names the stage that raised it', async () => {
  const note = (where, owner = '#9') => ({ where, text: `note on ${where}`, owner })
  const args = { ...resumedLane, risk: 'material', productionPaths: ['src/'], routing: { gate: { model: 'opus', effort: 'high' } } }
  const { result } = await runLane(args, {
    'r0-review': { ...APPROVE, followups: [note('a.py:1')] }, 'r0-gate': { ...APPROVE, followups: [note('b.py:1')] },
    'e2e-0': { ...PASS, followups: [note('c.py:1')] }, 'ci-0': greenCi(resumedLane.tip),
  })
  assert.deepEqual(Object.fromEntries(result.followups.map(f => [f.where, f.stage])), { 'a.py:1': 'review', 'b.py:1': 'gate', 'c.py:1': 'test' })
})

const isolatedRetest = (await laneExport('testerIsolatedRetestRule'))(resumeArgs.tip)
const fullRetest = await laneExport('TESTER_FULL_RETEST_RULE')

const testFailed = { verdict: 'FAIL', blocking: [{ where: 'flow.py:9', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }], followups: [] }
const retestedAfterFix = {
  'r0-review': APPROVE, 'e2e-0': testFailed, 'e2e-1': PASS, 'ci-0': greenCi(resumeArgs.tip),
  'fix-1': resumeFix, 'r1-review': APPROVE, 'ci-1': greenCi(resumeFix.head),
}
const materialLane = { ...resumeArgs, risk: 'material', productionPaths: ['src/'], routing: { gate: { model: 'opus', effort: 'high' } } }

for (const [lane, args, answers, sentence, absent] of [
  ['without material risk is told to drive the findings, the changed cases and the main flow', resumeArgs, retestedAfterFix, isolatedRetest, fullRetest],
  ['with material risk is told to drive the real flow in full', materialLane, { ...retestedAfterFix, 'r0-gate': APPROVE }, fullRetest, isolatedRetest],
]) {
  test(`a re-test after a fix on a lane ${lane}`, async () => {
    const { result, agentCalls } = await runLane(args, answers)
    assert.equal(result.status, 'ready-to-land', result.reason)
    const { prompt } = agentCalls['e2e-1']
    assert.ok(prompt.includes(sentence), prompt)
    assert.ok(!prompt.includes(absent), prompt)
    await briefStates(prompt, 'TESTER_DRIVE_BOUND_RULE')
  })
}

test('a first round and its lock retry are told to keep to the brief and get no re-test sentence', async () => {
  const lockBusy = { verdict: 'failed', lockBusy: true, blocking: [], followups: [] }
  const { agentCalls } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': lockBusy, 'e2e-1': PASS, 'ci-0': greenCi(resumeArgs.tip), 'ci-1': greenCi(resumeArgs.tip) })
  for (const label of ['e2e-0', 'e2e-1']) {
    const { prompt } = agentCalls[label]
    await briefStates(prompt, 'TESTER_DRIVE_BOUND_RULE')
    assert.doesNotMatch(prompt, /Judge whether the repair holds/)
  }
})
