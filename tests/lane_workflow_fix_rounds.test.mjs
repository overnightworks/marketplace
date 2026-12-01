// Drives the atelier lane workflow script through the fix loop: how many consecutive gate REVISEs stop it and which round runs on rework, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, resumeTip, resumeFix, resumeArgs } from './lane_workflow_harness.mjs'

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
const thirdRound = [
  ['a review finding', { 'r2-review': reviseWith('c.py:3', { codexExit: undefined }), 'fix-3': fixFrom(tipAfter(2), tipAfter(3)), 'r3-review': APPROVE }, {}, 'sonnet', 'high'],
  ['a docs-only review finding', { 'r2-review': { ...reviseWith('c.py:3', { codexExit: undefined }), blocking: [docsReviewFinding] }, 'fix-3': fixFrom(tipAfter(2), tipAfter(3)), 'r3-review': APPROVE }, {}, 'haiku', 'low'],
  ['a red CI after two review rounds', { 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': { ...greenCi(tipAfter(2)), green: false, failing: [finding('ci: lint', 'ruff fails')] }, 'fix-3': fixFrom(tipAfter(2), tipAfter(3)) }, {}, 'sonnet', 'high'],
  ['a review finding with a rework override', { 'r2-review': reviseWith('c.py:3', { codexExit: undefined }), 'fix-3': fixFrom(tipAfter(2), tipAfter(3)), 'r3-review': APPROVE }, { routing: { rework: { model: 'opus', effort: 'medium' } } }, 'opus', 'medium'],
]

for (const [what, answers, extraArgs, model, effort] of thirdRound) {
  test(`the third fix round for ${what} runs on ${model} at ${effort} after two rounds on the fix role`, async () => {
    const { agentCalls } = await runLane({ ...resumeArgs, ...extraArgs }, { ...twoFixRounds, ...answers })
    for (const label of ['fix-1', 'fix-2']) {
      assert.deepEqual([agentCalls[label].options.model, agentCalls[label].options.effort], ['sonnet', 'medium'], label)
    }
    assert.deepEqual([agentCalls['fix-3'].options.model, agentCalls['fix-3'].options.effort], [model, effort])
  })
}

test('a fixer that disputes a finding and also commits hands the head the unreviewed tip it returned', async () => {
  const dispute = { finding: 1, where: 'a.py:1', text: 'defect at a.py:1', counterEvidence: 'the code is right' }
  const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [finding('a.py:1', 'defect at a.py:1')] }, { 'fix-1': { ...fixFrom(resumeTip, tipAfter(1)), disputed: [dispute] } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.equal(result.tip, tipAfter(1))
  assert.ok(!launchedAgents.includes('r1-review'))
})
