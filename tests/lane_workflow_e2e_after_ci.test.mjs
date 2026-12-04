// With e2eAfterCi the tester starts only after the CI watcher and the CI read found the tip clear, and its brief names the finished CI.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testerLabels, runLane, resumeArgs, resumeTip, roundTip, roundRed, roundFix, roundReviews, heldTester, PASS, APPROVE, greenCi, check, required, ciAnswer, tolerates } from './lane_workflow_harness.mjs'

const afterCi = { ...resumeArgs, e2eAfterCi: true }
const lateFinding = { where: 'flow.py:9', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }

test('e2eAfterCi: a tester starts only after ci-read-0 on a green tip', tolerates, async () => {
  const { result, launchedAgents } = await runLane(afterCi, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  assert.ok(launchedAgents.indexOf('ci-read-0') >= 0 && launchedAgents.indexOf('ci-read-0') < launchedAgents.indexOf('e2e-0'), launchedAgents.join())
})

test('e2eAfterCi: the tester brief names the finished CI and tells it never to poll a check', tolerates, async () => {
  const { agentCalls } = await runLane(afterCi, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  const brief = agentCalls['e2e-0'].prompt
  assert.match(brief, /CI at \S+ has finished/)
  assert.match(brief, /Never watch or poll a check/)
  assert.match(brief, /--json name,bucket,link/)
})

test('without e2eAfterCi the tester brief carries no CI read and the tester starts before ci-read-0', tolerates, async () => {
  const { agentCalls, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.doesNotMatch(agentCalls['e2e-0'].prompt, /Never watch or poll a check/)
  assert.ok(launchedAgents.indexOf('e2e-0') < launchedAgents.indexOf('ci-read-0'), launchedAgents.join())
})

test('e2eAfterCi: a red CI goes to the fixer with no tester call, and the tester runs once on the first green tip', tolerates, async () => {
  const answers = { ...roundReviews, 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': roundRed(0), 'ci-1': greenCi(roundTip(1)), 'fix-1': roundFix(1) }
  const { result, launchedAgents } = await runLane(afterCi, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.indexOf('fix-1') >= 0)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  assert.ok(launchedAgents.indexOf('fix-1') < launchedAgents.indexOf('e2e-0'), launchedAgents.join())
})

test('e2eAfterCi: a watcher that ends pending stops awaiting-head at ci with no tester call', tolerates, async () => {
  const { result, launchedAgents } = await runLane(afterCi, { 'r0-review': APPROVE, 'ci-0': ciAnswer([check(required, 'pending')], { head: resumeTip, green: false }) })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.deepEqual(testerLabels(launchedAgents), [])
})

test('e2eAfterCi: a tester finding after green CI reaches the fix round and a second tester', tolerates, async () => {
  const answers = {
    ...roundReviews, 'r0-review': APPROVE, 'e2e-0': { verdict: 'FAIL', blocking: [lateFinding], followups: [] }, 'e2e-1': PASS,
    'ci-0': greenCi(resumeTip), 'ci-1': greenCi(roundTip(1)), 'fix-1': roundFix(1),
  }
  const { agentCalls, result, launchedAgents } = await runLane(afterCi, answers)
  assert.match(agentCalls['fix-1'].prompt, /flow\.py:9/)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
})

test('e2eAfterCi: a non-boolean value fails at input', async () => {
  const { result } = await runLane({ ...resumeArgs, e2eAfterCi: 'yes' }, {})
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.match(result.reason, /e2eAfterCi must be true or false/)
})
