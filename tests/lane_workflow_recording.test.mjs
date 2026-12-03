// Drives the recording of a surface lane: the tester's brief names the file, the lane's relay step stores it with aco, and the tester's history entry keeps the printed digest or the gap.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumeArgs, APPROVE, PASS, greenCi, defectWithoutDraft, STORED_DIGEST } from './lane_workflow_harness.mjs'

const surfaceLane = { touched_surfaces: ['frontend/src/app.tsx'] }
const recorded = { recorded: true }
const driven = (extra = {}, scope = surfaceLane) => ({ 'scope-resume': scope, 'r0-review': APPROVE, 'e2e-0': { ...PASS, recording: recorded }, 'ci-0': greenCi(resumeArgs.tip), ...extra })
const entryOf = (result) => result.history.find(entry => entry.by === 'e2e-0')

test('a surface lane tester is told to record its drive into the lane scratch, and a lane without a surface is not', async () => {
  const surface = await runLane(resumeArgs, driven())
  assert.match(surface.agentCalls['e2e-0'].prompt, new RegExp(`${resumeArgs.scratch}/[^ ]*-e2e-0\\.webm`))
  assert.match(surface.agentCalls['e2e-0'].prompt, /besides the recording file and the environment/)
  const plain = await runLane(resumeArgs, driven({}, { touched_surfaces: [] }))
  assert.doesNotMatch(plain.agentCalls['e2e-0'].prompt, /\.webm/)
  assert.doesNotMatch(plain.agentCalls['e2e-0'].prompt, /the recording file/)
})

test('a surface PASS stores the recording the tester reported and keeps the printed digest and the tested tip in its history entry', async () => {
  const { result, recordingCalls } = await runLane(resumeArgs, driven())
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(entryOf(result).recording, { digest: STORED_DIGEST, tip: resumeArgs.tip })
  assert.equal(recordingCalls.length, 1)
  assert.match(recordingCalls[0], new RegExp(`^recording add '?${resumeArgs.scratch}/[^ ]*-e2e-0\\.webm'?$`))
})

for (const [gap, answers, reason, storeCalls] of [
  ['the tester reports no recording', driven({ 'e2e-0': PASS }), /the tester reported no recording/, 0],
  ['the tester reports no capture and says why', driven({ 'e2e-0': { ...PASS, recording: { recorded: false, note: 'no browser here' } } }), /no browser here/, 0],
  ['aco refuses the file', driven({ 'recording-0': { recording_error: 'ERROR: x.webm is empty' } }), /exited 2: ERROR: x\.webm is empty/, 1],
  ['the relay step ends without a result', driven({ 'recording-0': null }), /ended without a result/, 0],
  ['the relay line is unreadable', driven({ 'recording-0': { printed: 'not a relay line' } }), /is not a relay line/, 0],
  ['aco prints a digest that is not sha256 and 64 hex digits', driven({ 'recording-0': { recording_output: 'sha256:abc' } }), /no sha256 digest/, 1],
]) {
  test(`a surface PASS goes on and records the gap when ${gap}`, async () => {
    const { result, recordingCalls } = await runLane(resumeArgs, answers)
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.match(entryOf(result).recording.gap, reason)
    assert.equal('digest' in entryOf(result).recording, false)
    assert.equal(recordingCalls.length, storeCalls)
  })
}

test('a round that does not pass, and a lane without a surface, write no recording key', async () => {
  const failed = await runLane(resumeArgs, driven({ 'e2e-0': { ...PASS, verdict: 'FAIL', blocking: [defectWithoutDraft], recording: recorded } }))
  assert.equal('recording' in entryOf(failed.result), false)
  const plain = await runLane(resumeArgs, driven({}, { touched_surfaces: [] }))
  assert.equal('recording' in entryOf(plain.result), false)
})
