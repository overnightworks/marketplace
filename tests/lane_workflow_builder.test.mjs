// The builder runs as laneBuild inside the lane script; a crash fails the lane at build naming it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, built, partReplaced, resumeArgs, resumeFixedTip, resumeTip, olderTip, defectWithoutDraft, unchangedFix, reachesTheEnd, greenCi, APPROVE, builtLane, briefStates } from './lane_workflow_harness.mjs'

test('a builder part that throws fails the lane at build naming the error', async () => {
  const { result } = await runLane(builtLane, { build: built }, { transform: partReplaced('laneBuild', "throw new Error('the builder part exploded')") })
  assert.deepEqual([result.status, result.stage], ['failed', 'build'])
  assert.match(result.reason, /lane-build.*the builder part exploded/)
})

test('the builder schema requires no check report and its prompt asks for no quality check', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  assert.deepEqual(agentCalls.build.options.schema.required, ['tip', 'body', 'reuse', 'blocked'])
  assert.doesNotMatch(agentCalls.build.prompt, /quality check|noQualityGate/)
})

test('the builder prompt asks for the owner extended or the search that found none', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  await briefStates(agentCalls.build.prompt, 'BUILD_REUSE_FIELD')
})

test('the builder and the fixer are told the proof is public and names only repository-relative paths', async () => {
  const { agentCalls: builderCalls } = await runLane(builtLane, { build: built })
  const { agentCalls: fixerCalls } = await runLane({ ...resumeArgs, fixFirst: [blocking] }, { 'fix-1': unchangedFix, ...reachesTheEnd })
  await briefStates(builderCalls.build.prompt, 'PROOF_PUBLIC')
  await briefStates(fixerCalls['fix-1'].prompt, 'PROOF_PUBLIC')
})

test('neither the builder prompt nor the checkpoint prompt lets an agent open a pull request', async () => {
  const { agentCalls } = await runLane(builtLane, { build: null, 'checkpoint-build': { work: true, head: checkpointTip } })
  for (const label of ['build', 'checkpoint-build']) {
    assert.match(agentCalls[label].prompt, /(never run|open no pull request)/i, label)
    assert.doesNotMatch(agentCalls[label].prompt, /--draft/, label)
  }
  assert.match(agentCalls.build.prompt, /Never run `gh pr create`/)
})

// A builder or fixer without a result: the lane's checkpoint step saves what the worktree holds.
const checkpointTip = 'c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1'
const blocking = defectWithoutDraft
const weeklyLimit = "You've hit your weekly limit · resets Nov 20"
const limitedBuilder = () => { throw new Error(weeklyLimit) }
const cutBuild = { build: null, 'checkpoint-build': { work: true, head: checkpointTip } }
const limitedBuild = { build: limitedBuilder, 'checkpoint-build': { work: true, head: checkpointTip } }
const finisherMeetsBrief = { 'fix-1': { ...unchangedFix, head: checkpointTip, briefMet: true }, ...reachesTheEnd, 'ci-0': greenCi(checkpointTip) }

test('a cut builder whose work is saved is finished by a fresh fixer in the same run and reaches the review of the whole lane', async () => {
  const { result, launchedAgents, agentCalls } = await runLane(builtLane, { ...cutBuild, ...finisherMeetsBrief })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.tip, checkpointTip)
  assert.ok(launchedAgents.indexOf('fix-1') < launchedAgents.indexOf('r1-review'))
  assert.match(agentCalls['fix-1'].prompt, /complete the build brief against it/)
  assert.match(agentCalls['r1-review'].prompt, /the whole lane/)
})

test('a finisher that is cut too ends awaiting-head at fix with its checkpoint', async () => {
  const { result } = await runLane(builtLane, { ...cutBuild, 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeFixedTip } })
  assert.deepEqual([result.status, result.stage, result.tip], ['awaiting-head', 'fix', resumeFixedTip])
  assert.equal(result.resume.fixFirst[0].where, (await checkpointFinding()).where)
})

test('a builder stopped by the usage limit with work in the worktree returns awaiting-head with the checkpoint tip and a resume with a tip and no pull request, and no finisher', async () => {
  const { result, launchedAgents } = await runLane(builtLane, limitedBuild)
  assert.deepEqual([result.status, result.stage, result.pr, result.tip], ['awaiting-head', 'build', null, checkpointTip])
  assert.deepEqual([result.resume.pr, result.resume.tip], [undefined, checkpointTip])
  assert.ok(result.resume.fixFirst[0].evidence.endsWith('\nb'))
  assert.ok(!launchedAgents.includes('fix-1'))
})

test('a builder answer without a tip is checkpointed and finished by a fixer before any review or test', async () => {
  const { launchedAgents } = await runLane(builtLane, { build: { body: built.body, reuse: built.reuse, blocked: false }, 'checkpoint-build': { work: true, head: checkpointTip }, 'fix-1': null, 'checkpoint-fix': { work: false } })
  assert.equal(launchedAgents.indexOf('fix-1') > launchedAgents.indexOf('checkpoint-build'), true)
  assert.deepEqual(launchedAgents.filter(label => /review|gate|test/.test(label)), [])
})

test('a blocked builder answer without a pull request ends escalated at build with its reason', async () => {
  const { result } = await runLane(builtLane, { build: { blocked: true, blockedReason: 'the brief is contradictory' } })
  assert.deepEqual([result.status, result.stage, result.reason], ['escalated', 'build', 'the brief is contradictory'])
})

test('a blocked builder answer without a reason and a refused add names no undefined in the record stage reason', async () => {
  const { result } = await runLane(builtLane, { build: { blocked: true }, add: { add_error: 'the stored runs were written since this command read them' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.doesNotMatch(result.reason, /undefined/)
})

test('a builder without a result and with a clean worktree keeps the failed result', async () => {
  const { result } = await runLane(builtLane, { build: null, 'checkpoint-build': { work: false } })
  assert.deepEqual([result.status, result.stage], ['failed', 'build'])
  assert.match(result.reason, /the builder returned no result/)
})

test('a fixer without a result and with work in the worktree returns awaiting-head with the remaining findings as fixFirst', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: [blocking] }, { 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeFixedTip } })
  assert.deepEqual([result.status, result.stage, result.pr, result.tip], ['awaiting-head', 'fix', 1, resumeFixedTip])
  assert.deepEqual(result.resume, { pr: 1, tip: resumeFixedTip, fixFirst: [blocking] })
})

test('a fixer without a result and with a clean worktree keeps the failed result', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: [blocking] }, { 'fix-1': null, 'checkpoint-fix': { work: false } })
  assert.deepEqual([result.status, result.stage, result.tip], ['failed', 'fix', resumeTip])
  assert.match(result.reason, /the fixer returned no result/)
})

const failedCheckpoints = [
  ['a failed git command', builtLane, { build: null, 'checkpoint-build': { work: true, head: checkpointTip, head_code: 1 } }, 'build'],
  ['a fix checkpoint at the old tip', { ...resumeArgs, fixFirst: [blocking] }, { 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeTip } }, 'fix'],
]

for (const [what, args, answers, stage] of failedCheckpoints) {
  test(`a checkpoint with ${what} keeps the failed result`, async () => {
    const { result } = await runLane(args, answers)
    assert.deepEqual([result.status, result.stage], ['failed', stage])
  })
}

// The resume the lane hands out after a build checkpoint carries the lane's own finding.
const checkpointFinding = async () => (await runLane(builtLane, limitedBuild)).result.resume.fixFirst[0]

const unchangedCheckpointRuns = [
  ['the checkpoint finding alone and the brief reported met', (own) => [own], true, true],
  ['the checkpoint finding alone and the brief not reported met', (own) => [own], false, false],
  ['another finding alone and the brief reported met', () => [blocking], true, false],
  ['the checkpoint finding beside another finding and the brief reported met', (own) => [own, blocking], true, false],
]

for (const [what, findings, briefMet, goesOn] of unchangedCheckpointRuns) {
  test(`a fixer that changes nothing with ${what} ${goesOn ? 'reaches the review of the whole lane' : 'still ends the lane failed at fix'}`, async () => {
    const fixFirst = findings(await checkpointFinding())
    const { result, launchedAgents, agentCalls } = await runLane({ ...resumeArgs, deltaFrom: olderTip, fixFirst }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, briefMet } })
    assert.deepEqual([result.status, result.stage], goesOn ? ['ready-to-land', undefined] : ['failed', 'fix'])
    assert.equal(launchedAgents.includes('r1-review'), goesOn)
    if (goesOn) {
      assert.match(agentCalls['r1-review'].prompt, /the whole lane/)
      assert.doesNotMatch(agentCalls['r1-review'].prompt, /only this delta/)
    }
  })
}

// A builder may report an abbreviated sha; the lane expands it once, so the verdicts that name the full sha count for it.
test('a build reported with a short tip whose review approves ends ready-to-land at the full sha', async () => {
  const { result } = await runLane(builtLane, { build: { ...built, tip: resumeTip.slice(0, 7) }, ...reachesTheEnd, 'scope-0': { remote_tip: resumeTip, head: resumeTip }, 'r0-review': APPROVE })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.tip, resumeTip)
})
