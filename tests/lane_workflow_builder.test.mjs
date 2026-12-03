// The builder runs as laneBuild inside the lane script; a crash fails the lane at build naming it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, copiedWith, resumedLane, built, partReplaced, resumeArgs, resumeFixedTip, resumeTip, olderTip, defectWithoutDraft, unchangedFix, reachesTheEnd, APPROVE, builtLane, unjudgeableOutside, briefStates, driveCi, ciAnswer, check, required } from './lane_workflow_harness.mjs'

test('a builder part that throws fails the lane at build naming the error', async () => {
  const { result } = await runLane(builtLane, { build: built }, { transform: partReplaced('laneBuild', "throw new Error('the builder part exploded')") })
  assert.deepEqual([result.status, result.stage], ['failed', 'build'])
  assert.match(result.reason, /lane-build.*the builder part exploded/)
})

test('the builder schema requires no check report and its prompt asks for no quality check', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  assert.deepEqual(agentCalls.build.options.schema.required, ['pr', 'tip', 'reuse', 'blocked'])
  assert.doesNotMatch(agentCalls.build.prompt, /quality check|noQualityGate/)
})

test('the builder prompt asks for the owner extended or the search that found none', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  await briefStates(agentCalls.build.prompt, 'BUILD_REUSE_FIELD')
})

// A builder or fixer without a result: the lane's checkpoint step saves what the worktree holds.
const checkpointTip = 'c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1'
const blocking = defectWithoutDraft

test('a builder without a result and with work in the worktree returns awaiting-head with the checkpoint tip and the resume arguments', async () => {
  const { result } = await runLane(builtLane, { build: null, 'checkpoint-build': { work: true, pr: 7, head: checkpointTip } })
  assert.deepEqual([result.status, result.stage, result.pr, result.tip], ['awaiting-head', 'build', 7, checkpointTip])
  assert.deepEqual([result.resume.pr, result.resume.tip], [7, checkpointTip])
  assert.ok(result.resume.fixFirst[0].evidence.endsWith('\nb'))
})

for (const [name, answer] of [['pr 0', { ...built, pr: 0 }], ['no pr', { tip: built.tip, reuse: built.reuse, blocked: false }]]) {
  test(`a builder answer with ${name} ends awaiting-head at build with the draft pull request before any review or test`, async () => {
    const { result, launchedAgents } = await runLane(builtLane, { build: answer, 'checkpoint-build': { work: true, pr: 7, head: checkpointTip } })
    assert.deepEqual([result.status, result.stage, result.pr, result.tip], ['awaiting-head', 'build', 7, checkpointTip])
    assert.deepEqual([result.resume.pr, result.resume.tip], [7, checkpointTip])
    assert.deepEqual(launchedAgents.filter(label => /review|gate|test/.test(label)), [])
  })
}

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
  ['a failed git command', builtLane, { build: null, 'checkpoint-build': { work: true, pr: 7, head: checkpointTip, head_code: 1 } }, 'build'],
  ['a pull request number that is missing after a build', builtLane, { build: null, 'checkpoint-build': { work: true, head: checkpointTip } }, 'build'],
  ['a pull request number that is not valid after a build', builtLane, { build: null, 'checkpoint-build': { work: true, pr: 0, head: checkpointTip } }, 'build'],
  ['a fix checkpoint at the old tip', { ...resumeArgs, fixFirst: [blocking] }, { 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeTip } }, 'fix'],
]

for (const [what, args, answers, stage] of failedCheckpoints) {
  test(`a checkpoint with ${what} keeps the failed result`, async () => {
    const { result } = await runLane(args, answers)
    assert.deepEqual([result.status, result.stage], ['failed', stage])
  })
}

test('a checkpoint outside the claim after a build stops at scope and still hands the head the unfinished build brief', async () => {
  const { result } = await runLane(builtLane, { build: null, 'checkpoint-build': { work: true, pr: 7, head: checkpointTip }, 'scope-checkpoint-build-0': { outside_claim: unjudgeableOutside } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.deepEqual([result.resume.pr, result.resume.tip], [7, checkpointTip])
  assert.ok(result.resume.fixFirst[0].evidence.endsWith('\nb'))
})

test('a carried fixer without a result whose checkpoint is outside the claim names the deltaFrom its resume holds, which is none', async () => {
  const { result } = await runLane({ ...resumeArgs, deltaFrom: olderTip, fixFirst: [blocking] }, { 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeFixedTip }, 'scope-checkpoint-fix-1': { outside_claim: unjudgeableOutside } })
  assert.equal(result.stage, 'scope')
  assert.doesNotMatch(result.reason, /deltaFrom/)
  assert.deepEqual(result.resume.fixFirst, [blocking])
  assert.ok(!('deltaFrom' in result.resume))
})

// The resume the lane hands out after a build checkpoint carries the lane's own finding.
const checkpointFinding = async () => (await runLane(builtLane, { build: null, 'checkpoint-build': { work: true, pr: 7, head: checkpointTip } })).result.resume.fixFirst[0]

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

const LONG_TITLE = 'Lanes that change a surface work from the design skill and report design advice for every reader of the pull request'
// Before ready-to-land a pull request still titled as the checkpoint gets the item's title.
const titledRuns = [
  ['the checkpoint title', { pr_title: `Unfinished checkpoint of #${resumedLane.item}` }, true],
  ['a title of its own', { pr_title: 'Add the feature' }, false],
  ['a title longer than the relay cap', { pr_title: LONG_TITLE }, false],
]

for (const [what, scenario, renamed] of titledRuns) {
  test(`a pull request with ${what} ${renamed ? 'is renamed to the item title' : 'keeps its title'} before ready-to-land`, async () => {
    const { result, patchedTitles } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, retitle: { ...scenario, item_title: 'The item title' } })
    assert.equal(result.status, 'ready-to-land')
    assert.deepEqual(patchedTitles, renamed ? ['title=The item title'] : [])
    assert.ok(!result.requiredHeadActions.some(action => /rename pull request/.test(action)))
  })
}

test('the relayed line of the retitle step carries the pull read title and draft flag, no exit code 0 and no stdout of it', async () => {
  let relayed
  const edit = (printed) => { relayed = JSON.parse(printed).v; return printed }
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, retitle: { pr_title: 'Add the feature', draft: true, item_title: 'The item title', edit } })
  assert.equal(result.status, 'ready-to-land')
  assert.deepEqual([relayed.pull.code, relayed.pull.title, relayed.pull.draft], [undefined, 'Add the feature', true])
  assert.equal('out' in relayed.pull, false)
})

const unwrittenTitleRuns = [
  ['a failed title write', { pr_title: `Unfinished checkpoint of #${resumedLane.item}`, patch_code: 1 }],
  ['a title that cannot be read', { pr_title: null }],
  ['an item title that cannot be read', { pr_title: `Unfinished checkpoint of #${resumedLane.item}`, item_code: 1, item_error: 'HTTP 404: Not Found' }],
  ['a pull read that prints malformed JSON', { pull_output: '{"title":' }],
]

for (const [what, scenario] of unwrittenTitleRuns) {
  test(`${what} names the rename among the head actions`, async () => {
    const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, retitle: scenario })
    assert.equal(result.status, 'ready-to-land')
    assert.ok(result.requiredHeadActions.some(action => /rename pull request #1 to the title of item #1/.test(action)))
  })
}

// A checkpointed lane opens a draft pull request, and aco land refuses a draft, so the lane marks it ready before ready-to-land.
const draftRuns = [
  ['a draft is marked ready and no head action names it', { draft: true }, ['1'], false],
  ['a pull request that is not a draft gets no ready write', { draft: false }, [], false],
  ['a draft whose ready write fails names gh pr ready among the head actions', { draft: true, ready_code: 1 }, [], true],
  ['a draft with a title longer than the relay cap is marked ready', { draft: true, pr_title: LONG_TITLE }, ['1'], false],
  ['a pull request that is not a draft, with a title longer than the relay cap, gets no ready write and no head action', { draft: false, pr_title: LONG_TITLE }, [], false],
  ['a draft flag that cannot be read names gh pr ready among the head actions', { draft: null }, [], true],
  ['a pull read that prints malformed JSON names gh pr ready among the head actions', { pull_output: '{"title":' }, [], true],
  ['a pull read that exited non-zero names gh pr ready among the head actions', { pull_code: 1, pull_error: 'HTTP 502' }, [], true],
  ['a draft line copied without its draft flag by both reads names gh pr ready among the head actions', { draft: true, edit: copiedWith(({ pull: { draft: _draft, ...pull }, ...values }) => ({ ...values, pull })) }, ['1', '1'], true],
]

for (const [behaviour, scenario, readied, named] of draftRuns) {
  test(`before ready-to-land ${behaviour}`, async () => {
    const { result, readiedPulls } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, retitle: { ...scenario, item_title: 'The item title' } })
    assert.equal(result.status, 'ready-to-land')
    assert.deepEqual(readiedPulls, readied)
    assert.equal(result.requiredHeadActions.some(action => /gh pr ready 1/.test(action)), named)
  })
}

// One failed write of the retitle step names only its own head action.
const unreachableWrites = [
  ['an unreachable ready write names gh pr ready and no rename', { draft: true, ready_code: 1, ready_error: 'Could not resolve host: api.github.com' }, /gh pr ready 1/, /rename pull request/],
  ['an unreachable title write names the rename and no gh pr ready', { draft: true, pr_title: 'Unfinished checkpoint of #1', patch_code: 1, patch_error: 'Could not resolve host: api.github.com' }, /rename pull request #1/, /gh pr ready 1/],
]

for (const [behaviour, scenario, named, unnamed] of unreachableWrites) {
  test(`before ready-to-land ${behaviour}`, async () => {
    const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, retitle: { ...scenario, item_title: 'The item title' } })
    assert.equal(result.status, 'ready-to-land')
    assert.ok(result.requiredHeadActions.some(action => named.test(action)))
    assert.ok(!result.requiredHeadActions.some(action => unnamed.test(action)))
  })
}

// A retitle line that fails its CRC check leaves both writes unknown, and each head action still names the line the printer printed.
test('before ready-to-land a retitle line that fails its CRC names the printed line in both head actions', async () => {
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, retitle: { printed: 'not a relay line' } })
  assert.equal(result.status, 'ready-to-land')
  for (const action of [/rename pull request #1/, /gh pr ready 1/]) assert.ok(result.requiredHeadActions.some(entry => action.test(entry) && entry.includes('the printed line: not a relay line')), result.requiredHeadActions.join('\n'))
})

// A builder may report an abbreviated sha; the lane expands it once, so the verdicts that name the full sha count for it.
test('a build reported with a short tip whose review approves ends ready-to-land at the full sha', async () => {
  const { result } = await runLane(builtLane, { build: { ...built, tip: resumeTip.slice(0, 7) }, ...reachesTheEnd, 'scope-0': { remote_tip: resumeTip, head: resumeTip }, 'r0-review': APPROVE })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.tip, resumeTip)
})

// A lane that ends awaiting-head while its stored runs approve the pull request's head leaves the head a landable pull request.
const checkpointPull = { pr_title: `Unfinished checkpoint of #${resumedLane.item}`, draft: true, item_title: 'The item title' }
for (const [what, scenario, titles, readied] of [
  ['a checkpoint title and a draft is renamed and marked ready', checkpointPull, ['title=The item title'], ['1']],
  ['a title of its own that is no draft gets no write', { ...checkpointPull, pr_title: 'Add the feature', draft: false }, [], []],
]) {
  test(`an awaiting-head end at ci with every verdict approving: a pull request with ${what}`, async () => {
    const { result, patchedTitles, readiedPulls } = await driveCi(ciAnswer([check(required, 'pending')], { green: false }), resumeArgs, undefined, { retitle: scenario })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.deepEqual([patchedTitles, readiedPulls], [titles, readied])
  })
}

test('an awaiting-head end whose retitle write failed names the rename among the head actions', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pending')], { green: false }), resumeArgs, undefined, { retitle: { ...checkpointPull, patch_code: 1 } })
  assert.equal(result.status, 'awaiting-head')
  assert.ok(result.requiredHeadActions.some(action => /rename pull request #1 to the title of item #1/.test(action)))
})
