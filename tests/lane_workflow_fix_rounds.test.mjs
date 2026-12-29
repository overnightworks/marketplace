// Drives the atelier lane workflow script through the fix loop: how many consecutive gate REVISEs stop it and which round runs on rework, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, resumeTip, olderTip, resumeFix, resumeArgs, ranOn, effortRank } from './lane_workflow_harness.mjs'

// The contract stops the fix loop at the final gate's third consecutive REVISE; the ordinary reviewer is bound by the budgets only.
const tipAfter = (n) => String(n).repeat(40)
const reviseWith = (where, extra = {}) => ({ verdict: 'REVISE', blocking: [finding(where, `defect at ${where}`)], followups: [], codexExit: 0, ...extra })
const fixFrom = (from, to) => ({ ...resumeFix, head: to, parents: [from], regression: [], files: ['src/x.py'] })
const materialResume = { ...resumeArgs, risk: 'material' }

test('three consecutive gate REVISEs stop at review before the third fixer, handing the head the three findings', async () => {
  const { result, launchedAgents } = await runLane(materialResume, {
    'r0-review': APPROVE,
    'r0-gate': reviseWith('a.py:1'),
    'fix-1': fixFrom(resumeTip, tipAfter(1)),
    'r1-gate': reviseWith('b.py:2'),
    'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
    'r2-gate': reviseWith('c.py:3'),
  })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'review'])
  assert.ok(!launchedAgents.includes('fix-3'))
  assert.equal(result.spent.review, 2)
  assert.equal(result.tip, tipAfter(2))
  assert.deepEqual(result.gateRevisions.map(round => round.blocking.map(f => f.where)), [['a.py:1'], ['b.py:2'], ['c.py:3']])
  assert.match(result.reason, /gate returned REVISE three times in a row/)
})

test('a gate that answers APPROVE with a blocking finding counts as REVISE toward the three-in-a-row stop', async () => {
  const approveWith = (where) => reviseWith(where, { verdict: 'APPROVE' })
  const { result, launchedAgents } = await runLane(materialResume, {
    'r0-review': APPROVE,
    'r0-gate': approveWith('a.py:1'),
    'fix-1': fixFrom(resumeTip, tipAfter(1)),
    'r1-gate': approveWith('b.py:2'),
    'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
    'r2-gate': approveWith('c.py:3'),
  })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'review'])
  assert.ok(!launchedAgents.includes('fix-3'))
  assert.deepEqual(result.gateRevisions.map(round => round.verdict), ['REVISE', 'REVISE', 'REVISE'])
})

test('a gate APPROVE between REVISEs breaks the streak, so a later gate REVISE is fixed as before', async () => {
  const { result, launchedAgents } = await runLane(materialResume, {
    'r0-review': APPROVE,
    'r0-gate': reviseWith('a.py:1'),
    'fix-1': fixFrom(resumeTip, tipAfter(1)),
    'r1-gate': reviseWith('b.py:2'),
    'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
    'r2-gate': { ...APPROVE, codexExit: 0 },
  })
  assert.equal(result.gateRevisions, undefined)
  assert.ok(launchedAgents.includes('fix-2'))
  const gateApproved = { ...APPROVE, codexExit: 0 }
  const afterApprove = await runLane(materialResume, {
    'r0-review': reviseWith('r.py:1', { codexExit: undefined }),
    'r0-gate': reviseWith('a.py:1'),
    'fix-1': fixFrom(resumeTip, tipAfter(1)),
    'r1-review': reviseWith('r.py:2', { codexExit: undefined }),
    'r1-gate': reviseWith('b.py:2'),
    'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
    'r2-review': reviseWith('r.py:3', { codexExit: undefined }),
    'r2-gate': gateApproved,
    'fix-3': fixFrom(tipAfter(2), tipAfter(3)),
    'r3-review': APPROVE,
    'r3-gate': reviseWith('c.py:3'),
    'fix-4': fixFrom(tipAfter(3), tipAfter(4)),
    'r4-gate': gateApproved,
  })
  assert.equal(afterApprove.result.gateRevisions, undefined)
  assert.ok(afterApprove.launchedAgents.includes('fix-4'))
})

test('a gate round of only a claim finding after two REVISEs is dropped, so no stop and no third fixer', async () => {
  const claimOnly = { verdict: 'REVISE', blocking: [{ ...finding('claim of #1066: tests/a.py', 'the path lies outside the claim'), kind: 'claim' }], followups: [], codexExit: 0 }
  const { result, launchedAgents } = await runLane(materialResume, {
    'r0-review': APPROVE,
    'r0-gate': reviseWith('a.py:1'),
    'fix-1': fixFrom(resumeTip, tipAfter(1)),
    'r1-gate': reviseWith('b.py:2'),
    'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
    'r2-gate': claimOnly,
    'e2e-0': PASS, 'ci-0': greenCi(tipAfter(2)),
  })
  assert.ok(!launchedAgents.includes('fix-3'), launchedAgents.join(' '))
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('three consecutive reviewer REVISEs with different findings do not stop at three', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, {
    'r0-review': reviseWith('a.py:1', { codexExit: undefined }),
    'fix-1': fixFrom(resumeTip, tipAfter(1)),
    'r1-review': reviseWith('b.py:2', { codexExit: undefined }),
    'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
    'r2-review': reviseWith('c.py:3', { codexExit: undefined }),
    'fix-3': fixFrom(tipAfter(2), tipAfter(3)),
    'r3-review': APPROVE,
  })
  assert.ok(launchedAgents.includes('fix-3'))
  assert.equal(result.gateRevisions, undefined)
})

// The fixer runs on `rework` from the third fix round of a run on, whichever phase the round belongs to.
const docsReviewFinding = { ...finding('README.md:1', 'a wrong word'), kind: 'docs' }
const twoFixRounds = {
  'r0-review': reviseWith('a.py:1', { codexExit: undefined }),
  'fix-1': fixFrom(resumeTip, tipAfter(1)),
  'r1-review': reviseWith('b.py:2', { codexExit: undefined }),
  'fix-2': fixFrom(tipAfter(1), tipAfter(2)),
}
const reworkOverride = { model: 'opus', effort: 'medium' }
const thirdRound = [
  ['a review finding', { 'r2-review': reviseWith('c.py:3', { codexExit: undefined }), 'fix-3': fixFrom(tipAfter(2), tipAfter(3)), 'r3-review': APPROVE }, {}, 'the rework cell', routing => routing.rework],
  ['a docs-only review finding', { 'r2-review': { ...reviseWith('c.py:3', { codexExit: undefined }), blocking: [docsReviewFinding] }, 'fix-3': fixFrom(tipAfter(2), tipAfter(3)), 'r3-review': APPROVE }, {}, 'the mechanical cell', routing => routing.mechanical],
  ['a red CI after two review rounds', { 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': { ...greenCi(tipAfter(2)), green: false, failing: [finding('ci: lint', 'ruff fails')] }, 'fix-3': fixFrom(tipAfter(2), tipAfter(3)) }, {}, 'the rework cell', routing => routing.rework],
  ['a review finding with a rework override', { 'r2-review': reviseWith('c.py:3', { codexExit: undefined }), 'fix-3': fixFrom(tipAfter(2), tipAfter(3)), 'r3-review': APPROVE }, { routing: { rework: reworkOverride } }, 'the overriding cell', () => reworkOverride],
]

for (const [what, answers, extraArgs, cell, cellOf] of thirdRound) {
  test(`the third fix round for ${what} runs on ${cell} after two rounds on the fix role`, async () => {
    const { agentCalls, result } = await runLane({ ...resumeArgs, ...extraArgs }, { ...twoFixRounds, ...answers })
    for (const label of ['fix-1', 'fix-2']) assert.deepEqual(ranOn(agentCalls[label]), result.routing.fix, label)
    assert.ok(effortRank(result.routing.rework) >= effortRank(result.routing.fix))
    assert.notDeepEqual(cellOf(result.routing), result.routing.fix)
    assert.deepEqual(ranOn(agentCalls['fix-3']), cellOf(result.routing))
  })
}

// A fixer that disputes with commits hands the head the fixer's tip and the delta the same run would have reviewed next, with the batch's findings in answers; its finding is not carried, since the same fixer would dispute it again.
const dispute = { finding: 1, where: 'a.py:1', text: 'defect at a.py:1', counterEvidence: 'the code is right' }
const batch = [finding('a.py:1', 'defect at a.py:1')]
const disputedWithCommits = { 'fix-1': { ...fixFrom(resumeTip, tipAfter(1)), disputed: [dispute] } }

test('a fixer that disputes a finding and also commits hands the head the unreviewed tip it returned', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: batch }, disputedWithCommits)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.equal(result.tip, tipAfter(1))
  assert.ok(!launchedAgents.includes('r1-review'))
})

for (const [name, args, answers, deltaFrom, answered] of [
  ['a carried batch without the head\'s deltaFrom', { ...resumeArgs, fixFirst: batch }, disputedWithCommits, undefined, ['defect at a.py:1']],
  ['a carried batch with the head\'s deltaFrom and answers, never the tip before the fix', { ...resumeArgs, fixFirst: batch, deltaFrom: olderTip, answers: 'earlier findings' }, disputedWithCommits, olderTip, ['earlier findings', 'defect at a.py:1']],
  ['a review round\'s own findings', resumeArgs, { 'r0-review': reviseWith('a.py:1', { codexExit: undefined }), 'fix-1': { ...fixFrom(resumeTip, tipAfter(1)), disputed: [dispute] } }, resumeTip, ['defect at a.py:1']],
]) {
  test(`a fixer's dispute with commits on ${name} resumes at the fixer's tip with the batch's findings in answers and no fixFirst`, async () => {
    const { result } = await runLane(args, answers)
    const { answers: resumeAnswers, ...rest } = result.resume
    assert.deepEqual(rest, { pr: resumeArgs.pr, tip: tipAfter(1), ...(deltaFrom && { deltaFrom }) })
    answered.forEach((part, index) => assert.ok(resumeAnswers.includes(part) && (index === 0 || resumeAnswers.indexOf(part) > resumeAnswers.indexOf(answered[0])), `${part}: ${resumeAnswers}`))
    assert.match(result.requiredHeadActions[0], /settle the dispute.*answers.*fixFirst/)
  })
}

test('the gate\'s third REVISE names no resume and the head\'s first decision', async () => {
  const { result } = await runLane(materialResume, { 'r0-review': APPROVE, 'r0-gate': reviseWith('a.py:1'), 'fix-1': fixFrom(resumeTip, tipAfter(1)), 'r1-gate': reviseWith('b.py:2'), 'fix-2': fixFrom(tipAfter(1), tipAfter(2)), 'r2-gate': reviseWith('c.py:3') })
  assert.equal(result.resume, undefined)
  assert.match(result.noResume, /pull question/)
})
