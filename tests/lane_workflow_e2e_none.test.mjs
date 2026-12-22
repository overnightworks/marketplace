// With e2eNone the head declares that no entry point is driven: no tester starts, CI and the review are the proof.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testerLabels, runLane, resumeArgs, resumeTip, roundTip, roundRed, roundFix, roundReviews, APPROVE, greenCi, ciAnswer, tolerates } from './lane_workflow_harness.mjs'

const reason = 'only tests change'
const { e2e: _drives, ...withoutE2e } = resumeArgs
const none = { ...withoutE2e, e2eNone: reason }
const surfaceScope = { touched_surfaces: ['frontend/src/app.tsx'] }
const finishes = { 'r0-review': APPROVE, 'ci-0': greenCi(resumeTip) }

test('e2eNone: a green CI is ready-to-land and no tester is launched', tolerates, async () => {
  const { result, launchedAgents } = await runLane(none, finishes)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), [])
})

test('e2eNone: the first review brief quotes the reason, names no tester and makes a changed entry point blocking', tolerates, async () => {
  const { agentCalls } = await runLane(none, finishes)
  const brief = agentCalls['r0-review'].prompt
  assert.match(brief, new RegExp(`because: ${reason}`))
  assert.match(brief, /No tester drives this lane/)
  assert.match(brief, /changed command or entry point.*is blocking/)
  assert.doesNotMatch(brief, /a tester drives the change/)
})

test('e2eNone: a red CI goes to the fixer, and the production fix starts no tester', tolerates, async () => {
  const answers = { ...roundReviews, 'r0-review': APPROVE, 'ci-0': roundRed(0), 'ci-1': greenCi(roundTip(1)), 'fix-1': { ...roundFix(1), files: ['src/x.py'] } }
  const { result, launchedAgents } = await runLane(none, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.indexOf('fix-1') >= 0)
  assert.deepEqual(testerLabels(launchedAgents), [])
})

for (const [name, extra] of [
  ['beside e2e', { e2e: 'drive it' }],
  ['beside e2eAfterCi', { e2eAfterCi: true }],
  ['empty', { e2eNone: '' }],
  ['blank', { e2eNone: '  ' }],
]) {
  test(`e2eNone ${name} fails at input`, async () => {
    const { result } = await runLane({ ...none, ...extra }, {})
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, /e2eNone/)
  })
}

test('e2eNone: touched surfaces stop the lane awaiting-head asking for a run with e2e', tolerates, async () => {
  const { result, launchedAgents } = await runLane(none, { ...finishes, 'scope-resume': surfaceScope })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.match(result.reason, /new run with pr \S+ and tip \S+ and e2e/)
  assert.ok(result.resume.pr && result.resume.tip, 'the stop carries a resume with pr and tip')
  assert.equal(result.noResume, undefined)
  assert.deepEqual(testerLabels(launchedAgents), [])
})

test('e2eNone: an unknown surface count runs on', tolerates, async () => {
  const { result } = await runLane(none, { ...finishes, 'scope-resume': { touched_surfaces: undefined } })
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('e2eNone: a pending CI stop on the approved tip names the REST landing action', async () => {
  const noCheck = ciAnswer([], { green: false, head: resumeTip })
  const { result } = await runLane(none, { 'r0-review': APPROVE, 'ci-0': noCheck, 'ci-1': noCheck })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.ok((result.requiredHeadActions ?? []).some(action => /check-runs/.test(action) && /landing run/.test(action)), JSON.stringify(result.requiredHeadActions))
})
