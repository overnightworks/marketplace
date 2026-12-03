// Drives the atelier lane workflow script through the merge shape of a fixer's report, with a stub agent runner.
import fs from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, conflictsWithMain, mergedOnlyTip, resumeArgs, mergeOnlyFix, defectWithoutDraft, resumeTip, reachesTheEnd, bundleConstant, finding, mainMovedTip, resumeFixedTip, resumeFix, built } from './lane_workflow_harness.mjs'

// The relay reads the merge commit's tree and the tree git itself produces for its parents; only equal trees are a clean merge.
const mergeShapes = [
  ['a merge commit whose tree differs from git\'s own merge', { tree: 'b2b2b2b2', merge_tree: 'a1a1a1a1' }, true],
  ['a merge git cannot merge cleanly', { merge_tree_code: 1 }, true],
  ['a merge commit whose tree equals git\'s own merge', {}, false],
]

for (const [what, shape, changed] of mergeShapes) {
  test(`${what} ${changed ? 'counts as the fixer\'s change and reaches the delta review' : 'still reads as merge-only'}`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...mergeOnlyFix, ...shape, files: ['tests/x.test.mjs'] }, ...reachesTheEnd, 'ci-0': greenCi(mergedOnlyTip) })
    assert.equal(launchedAgents.includes('r1-review'), changed)
    if (!changed) assert.deepEqual([result.status, result.stage, result.tip], ['awaiting-head', 'fix', mergedOnlyTip])
  })
}

const rejectedMerge = (result) => {
  assert.deepEqual([result.status, result.stage, result.tip], ['awaiting-head', 'fix', mergedOnlyTip])
  assert.match(result.reason, /the fixer only merged main and fixed nothing/)
  assert.ok(result.reason.includes(`tip ${mergedOnlyTip}`), result.reason)
  assert.deepEqual(result.resume, { pr: resumeArgs.pr, tip: mergedOnlyTip })
}

test('a fixer that only merged main fixes nothing when a review finding, not the merge, was the finding, and the merged tip goes to the head', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': mergeOnlyFix })
  rejectedMerge(result)
  assert.ok(!launchedAgents.includes('r1-review'))
})

test('a CI finding that is not the merge answered by a clean merge of main ends awaiting-head at fix with the merged tip adopted', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { head: resumeTip, green: false, failing: [defectWithoutDraft] }, 'fix-1': mergeOnlyFix })
  rejectedMerge(result)
  assert.ok(!launchedAgents.includes('ci-1') && !launchedAgents.includes('r1-review'))
  assert.equal(result.history.at(-1).tip, mergedOnlyTip)
})

test('a mergeable CI finding answered by a clean merge of main is accepted and runs CI again', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { head: resumeTip, green: false, failing: [conflictsWithMain] }, 'fix-1': mergeOnlyFix, 'ci-1': greenCi(mergedOnlyTip) })
  assert.ok(launchedAgents.includes('ci-1'))
  assert.notEqual(result.stage, 'fix')
  assert.ok(!launchedAgents.includes('r1-review'))
})

test('the CI round fixer brief merges main only for a mergeable finding and disputes a red outside the diff, a review round keeps the plain merge', async () => {
  const ci = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { head: resumeTip, green: false, failing: [defectWithoutDraft] }, 'fix-1': mergeOnlyFix })
  assert.match(ci.agentCalls['fix-1'].prompt, /Merge origin\/main only for a finding whose where is "mergeable"/)
  assert.match(ci.agentCalls['fix-1'].prompt, /commit nothing and never answer it with a merge of main/)
  assert.doesNotMatch(ci.agentCalls['fix-1'].prompt, /Merge origin\/main if it moved/)
  const review = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': mergeOnlyFix })
  assert.match(review.agentCalls['fix-1'].prompt, /Merge origin\/main if it moved/)
  const [mergeRules, resolveConflicts] = [await bundleConstant('MERGE_RULES'), await bundleConstant('RESOLVE_CONFLICTS')]
  for (const prompt of [ci.agentCalls['fix-1'].prompt, review.agentCalls['fix-1'].prompt]) {
    assert.ok(prompt.includes(mergeRules))
    assert.ok(prompt.includes(resolveConflicts))
  }
})


// The fix step's tip and merge shape come only from the printer line the fixer runs last: HEAD and its parents.
const fixerShapes = [
  ['a fix commit followed by a merge of main', { head: mergedOnlyTip, parents: [resumeFixedTip, mainMovedTip] }],
  ['a merge of main followed by a fix commit', { head: resumeFixedTip, parents: [mergedOnlyTip] }],
  ['a fix commit with no merge of main', { head: resumeFixedTip }],
]

for (const [what, shape] of fixerShapes) {
  test(`${what} reaches the delta review over the fixer's own commits from the held tip`, async () => {
    const { result, agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, ...shape, regression: [] }, ...reachesTheEnd, 'ci-0': greenCi(shape.head) })
    assert.equal(result.status, 'ready-to-land')
    assert.ok(agentCalls['r1-review'].prompt.includes(`git log -p --first-parent --remerge-diff ${resumeTip}..${shape.head}`), agentCalls['r1-review'].prompt)
  })
}

test('a CI finding that stays red after a fixer commit stops the lane', async () => {
  const red = { green: false, failing: [defectWithoutDraft] }
  const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { head: resumeTip, ...red }, 'fix-1': resumeFix, 'r1-review': APPROVE, 'ci-1': { head: resumeFixedTip, ...red } })
  assert.notEqual(result.status, 'ready-to-land')
  assert.equal(result.stage, 'ci')
})

test('the fixer is handed the relay line to run last and returns its report with it', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  const { prompt, options } = agentCalls['fix-1']
  assert.match(prompt, /Last, whatever happened, run this one command line exactly as written[^]*' fix 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0' '[^']*' '[^']+' 'fix-1-c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0'$/)
  assert.deepEqual(options.schema.required.slice(0, 1), ['printed'])
  assert.equal(options.agentType, 'atelier:code-fixer')
  for (const gone of ['oldTip', 'mergedBase', 'tip']) assert.ok(!(gone in options.schema.properties), gone)
})

const fixRelayFailures = [
  ['a CRC edit', { edit: (line) => line.replace(resumeFixedTip, resumeTip) }, /fails its CRC check/],
  ['a foreign nonce', { nonce: 'fix-1-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5' }, /carries the nonce fix-1-e5e5/],
  ['no line', { printed: 'fatal: not a git repository' }, /is not a relay line/],
  ['a failed rev-parse', { head_code: 128 }, /reports a failed git command/],
  ['a failed merge-base', { main_code: 128 }, /reports a failed git command/],
]

for (const [what, shape, problem] of fixRelayFailures) {
  test(`a fix relay line with ${what} stops at fix quoting the printed line, and no review starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, ...shape, regression: [] } })
    assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
    assert.match(result.reason, problem)
    assert.match(result.reason, /the printed line: /)
    assert.ok(!launchedAgents.some(label => label.includes('review')))
  })
}

test('a blocked fixer that ran out of turns before the relay line stays escalated with its reason', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, printed: '', blocked: true, blockedReason: 'out of turns' } })
  assert.deepEqual([result.status, result.stage], ['escalated', 'fix'])
  assert.ok(result.reason.startsWith('out of turns'))
})

test('a blocked fixer that gave no reason stays escalated with the standard reason', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, printed: '', blocked: true } })
  assert.deepEqual([result.status, result.stage], ['escalated', 'fix'])
  assert.match(result.reason, /the agent reported blocked without a reason/)
})

test('the builder and the fixer are told to run the targeted tests and fast static checks and to use their turn budget, the reviewer is not', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  const { agentCalls: buildCalls } = await runLane({ item: 358, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', build: 'recorded' }, { build: built })
  const localChecks = /After your last merge of the default branch, run the targeted tests of your change and the fast static checks the repository names, and fix what they report; the quality gate and the end-to-end tests run in CI/
  const turnsOf = (agent) => Number(fs.readFileSync(new URL(`../plugins/atelier/agents/${agent}.md`, import.meta.url), 'utf8').match(/^maxTurns: (\d+)$/m)[1])
  assert.match(buildCalls.build.prompt, localChecks)
  assert.match(buildCalls.build.prompt, new RegExp(`You have ${turnsOf('code-worker')} turns`))
  assert.match(agentCalls['fix-1'].prompt, localChecks)
  assert.match(agentCalls['fix-1'].prompt, new RegExp(`You have ${turnsOf('code-fixer')} turns`))
  assert.match(agentCalls['fix-1'].prompt, /resolve conflicts so both sides' behaviour holds, and set mergeResolvedLaneConflict true/)
  assert.doesNotMatch(agentCalls['r1-review'].prompt, localChecks)
})

test('the fixer prompt says a finding whose message covers the whole file is fixed at every occurrence in that file', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  assert.match(agentCalls['fix-1'].prompt, /message covers the whole file[^.]*every occurrence in that file, not only at the reported line/)
})

test('a mergeable review finding answered by a clean merge of main fails the lane at review without a delta to re-check', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': { verdict: 'REVISE', blocking: [conflictsWithMain], followups: [] }, 'fix-1': mergeOnlyFix })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /answered by a merge alone/)
  assert.ok(!launchedAgents.includes('r1-review'))
})
