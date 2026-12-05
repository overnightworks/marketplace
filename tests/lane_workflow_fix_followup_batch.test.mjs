// Drives the atelier lane workflow script through the follow-up batch of a passing review, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, followup, mergedOnlyTip, resumeTip, olderTip, resumeFixedTip, tidy, defectWithoutDraft, resumeFix, mergeOnlyFix, resumeArgs, unchangedFix, satisfied, secondFix, gateRaises } from './lane_workflow_harness.mjs'

// A passing review that leaves in-place follow-ups open starts one follow-up batch, re-checked before the tester and CI.
const polish = { ...followup('x.py:1', 'tidy the import order', 'distributor'), inPlace: true }
const alsoPolish = { ...followup('y.py:2', 'rename the helper', 'distributor'), inPlace: true }
const elsewhere = { ...followup('z.py:3', 'a rule declared twice', '#57'), inPlace: false }
const approvedWith = (...followups) => ({ 'r0-review': { ...APPROVE, followups } })
const batchReachesTheEnd = { 'fix-1': resumeFix, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) }

test('a review that passes with an in-place follow-up runs the fixer and a re-check before the tester, and folds it in', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(launchedAgents.filter(label => /^(r\d-review|fix-\d|e2e-\d)$/.test(label)), ['r0-review', 'fix-1', 'r1-review', 'e2e-0'])
  assert.deepEqual(result.folded.map(f => [f.where, f.tip]), [[polish.where, resumeFixedTip]])
  assert.deepEqual(result.followups, [])
})

test('every folded entry of the result is marked resolved, so a head cannot read it as an open follow-up', async () => {
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd })
  assert.deepEqual(result.folded.map(f => f.resolved), [true])
  assert.ok(result.followups.every(f => f.resolved === undefined))
})

test('the follow-up batch counts one round under the review budget and no other key', async () => {
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.spent.review, 1)
  assert.deepEqual(Object.keys(result.spent).sort(), ['ci', 'review', 'test', 'total'])
})

test('a follow-up whose in-place flag is false starts no batch and goes to the head', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(elsewhere), 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(!launchedAgents.includes('fix-1'))
  assert.deepEqual(result.followups.map(f => f.where), [elsewhere.where])
})

test('the batch re-check reads the range as follow-ups, not findings, and the fixer is asked for no merge of main', async () => {
  const { agentCalls } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd })
  assert.match(agentCalls['r1-review'].prompt, /It answers these follow-ups:\n- x\.py:1 — tidy the import order/)
  assert.doesNotMatch(agentCalls['r1-review'].prompt, /It answers these findings/)
  assert.doesNotMatch(agentCalls['fix-1'].prompt, /Merge origin\/main if it moved/)
})

test('the batch fixer that only merged main is rejected as unasked work, with every fold-in satisfied or not', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': { ...mergeOnlyFix, resolved: [satisfied(polish)] } })
  assert.deepEqual([result.status, result.stage, result.tip], ['awaiting-head', 'fix', mergedOnlyTip])
  assert.ok(!launchedAgents.includes('r1-review'))
})

test('a gate follow-up on a material lane is re-checked by the gate as well', async () => {
  const gateApprovesWithPolish = { ...APPROVE, followups: [polish], codexExit: 0 }
  const { result, launchedAgents } = await runLane({ ...resumeArgs, risk: 'material' }, { 'r0-review': APPROVE, 'r0-gate': gateApprovesWithPolish, 'fix-1': resumeFix, 'r1-review': APPROVE, 'r1-gate': { ...APPROVE, codexExit: 0 }, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.includes('r1-review') && launchedAgents.includes('r1-gate'))
})

const fixAfterGateApproval = [['touches src', ['src/app.py'], true], ['touches a script in a layout without src', ['scripts/x.sh'], true], ['touches only a test', ['tests/test_x.py'], false], ['touches a skill in Markdown', ['plugins/x/skills/y/SKILL.md'], true], ['touches an agent prompt in Markdown', ['plugins/x/agents/a.md'], true], ['touches a spec in Markdown', ['docs/specs/x.spec.md'], true], ['touches a contract under docs', ['docs/contract/CONTRACT.md'], true], ['touches only a README', ['notes/README.md'], false], ['touches only a docs file', ['docs/guide.md'], false], ['touches only a docs reStructuredText file', ['docs/guide.rst'], false], ['touches only a CHANGELOG without extension', ['CHANGELOG'], false], ['touches a script under docs', ['docs/gen.py'], true], ['touches a script named README', ['README.sh'], true], ['touches a script named CHANGELOG', ['tools/CHANGELOG.py'], true], ['touches a script outside an explicit productionPaths', ['scripts/x.sh'], false, ['src/']]]

for (const [what, files, gateRuns, productionPaths] of fixAfterGateApproval) {
  test(`a reviewer follow-up's fix that ${what} on a material lane ${gateRuns ? 'is' : 'is not'} re-checked by the gate and ${gateRuns ? 'leaves no range' : 'names the range'} the gate did not see`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, risk: 'material', productionPaths }, { 'r0-review': { ...APPROVE, followups: [polish] }, 'r0-gate': { ...APPROVE, codexExit: 0 }, 'fix-1': { ...resumeFix, files }, 'r1-review': APPROVE, 'r1-gate': { ...APPROVE, codexExit: 0 }, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.equal(launchedAgents.includes('r1-gate'), gateRuns)
    assert.equal(result.requiredHeadActions.some(action => action.includes(`${resumeTip}..${resumeFixedTip}`)), !gateRuns)
  })
}

test('a follow-up the batch re-check raises starts no second batch and stays for the head', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd, 'r1-review': { ...APPROVE, followups: [alsoPolish] } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(!launchedAgents.includes('fix-2'))
  assert.deepEqual(result.followups.map(f => f.where), [alsoPolish.where])
})

test('a follow-up a later review raises after the batch has run starts no second batch', async () => {
  const red = { head: resumeFixedTip, green: false, failing: [defectWithoutDraft] }
  const third = { ...followup('w.py:4', 'drop the unused alias', 'distributor'), inPlace: true }
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd, 'r1-review': { ...APPROVE, followups: [alsoPolish] }, 'ci-0': red, 'fix-2': secondFix, 'r2-review': { ...APPROVE, followups: [third] }, 'fix-3': secondFix, 'r3-review': APPROVE, 'ci-1': greenCi(secondFix.head) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.includes('r2-review'))
  assert.ok(!launchedAgents.includes('fix-3'))
  assert.deepEqual(result.followups.map(f => f.where), [third.where])
})

const spentBudgets = [['review', { review: 0 }], ['total', { total: 0 }]]

for (const [which, budgets] of spentBudgets) {
  test(`with the ${which} budget spent no batch runs and the lane is ready with the follow-up open`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, budgets }, { ...approvedWith(polish), 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.ok(!launchedAgents.includes('fix-1'))
    assert.deepEqual(result.followups.map(f => f.where), [polish.where])
  })
}

const reason = 'the fix would change behaviour outside the diff'
const decline = (item, foldIn) => ({ foldIn, where: item.where, reason })

test('a batch fixer that declines every fold-in at an unchanged tip lets the lane go on and the follow-ups stay with their reason', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(polish, alsoPolish), 'fix-1': { ...unchangedFix, declined: [decline(polish, 1), decline(alsoPolish, 2)] }, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(!launchedAgents.includes('r1-review'))
  assert.deepEqual(result.folded, [])
  assert.deepEqual(result.followups.map(f => [f.where, f.declined]), [[polish.where, reason], [alsoPolish.where, reason]])
})

test('a batch fixer that declines its fold-in under a where with an appended label still lets the lane go on', async () => {
  const labelled = { ...decline(polish, 1), where: `${polish.where} (style)` }
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': { ...unchangedFix, declined: [labelled] }, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(result.followups.map(f => [f.where, f.declined]), [[polish.where, reason]])
})

test('a batch fixer that declines its fold-in without a where lets the lane go on', async () => {
  const { foldIn } = decline(polish, 1)
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': { ...unchangedFix, declined: [{ foldIn, reason }] }, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('a batch that fixes one fold-in and declines the other folds only the fixed one', async () => {
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish, alsoPolish), ...batchReachesTheEnd, 'fix-1': { ...resumeFix, declined: [decline(alsoPolish, 2)] } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(result.folded.map(f => f.where), [polish.where])
  assert.deepEqual(result.followups.map(f => [f.where, f.declined]), [[alsoPolish.where, reason]])
})

test('a declined follow-up is not offered to a later fix round', async () => {
  const red = { head: resumeTip, green: false, failing: [defectWithoutDraft] }
  const { agentCalls } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': { ...unchangedFix, declined: [decline(polish, 1)] }, 'e2e-0': PASS, 'ci-0': red, 'fix-2': secondFix, 'r2-review': APPROVE, 'ci-1': greenCi(secondFix.head) })
  assert.doesNotMatch(agentCalls['fix-2'].prompt, /tidy the import order/)
})

test('a batch re-check that revises enters the normal fix loop', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...approvedWith(polish), ...batchReachesTheEnd, 'r1-review': gateRaises, 'fix-2': secondFix, 'r2-review': APPROVE, 'ci-0': greenCi(secondFix.head) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.includes('fix-2') && launchedAgents.includes('r2-review'))
})

test('a batch fixer that returns no result ends awaiting-head with the fold-ins and the tip before it in resume', async () => {
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': null, 'checkpoint-fix': { work: false } })
  assert.equal(result.status, 'failed')
  const { result: saved } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeFixedTip } })
  assert.equal(saved.status, 'awaiting-head')
  assert.deepEqual([saved.resume.foldIn.map(f => f.where), saved.resume.deltaFrom], [[polish.where], resumeTip])
})

test('a carried fold-in batch whose fixer returns no result keeps the head deltaFrom and answers in the checkpoint resume', async () => {
  const { result } = await runLane({ ...resumeArgs, foldIn: [tidy], deltaFrom: olderTip, answers: 'earlier findings' }, { 'fix-1': null, 'checkpoint-fix': { work: true, head: resumeFixedTip } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.deepEqual(result.resume, { pr: result.pr, tip: resumeFixedTip, foldIn: [tidy], deltaFrom: olderTip, answers: 'earlier findings' })
})

test('a blocked batch fixer ends escalated with the fold-ins and the tip before it in resume', async () => {
  const { result } = await runLane(resumeArgs, { ...approvedWith(polish), 'fix-1': { ...resumeFix, printed: '', blocked: true, blockedReason: 'out of turns' } })
  assert.deepEqual([result.status, result.stage], ['escalated', 'fix'])
  assert.deepEqual([result.resume.foldIn.map(f => f.where), result.resume.deltaFrom], [[polish.where], resumeTip])
})
