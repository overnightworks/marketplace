// Drives the atelier lane workflow script through the proofs and removals a fixer records for the findings handed over, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, resumeTip, olderTip, resumeFixedTip, tidy, defectWithoutDraft, resumeFix, resumeArgs, testGap, docsFinding, proofOf, briefStates } from './lane_workflow_harness.mjs'

// A resumed run whose fixer answers findings handed over by the head: what each proof must show for its own finding.

const defectWithDraft = { ...finding('t.py:1', 'the code breaks the rule'), kind: 'defect', testDraft: '/s/draft_test.py' }

const rejectedForNoProof = /test-gap finding or a defect with a test draft got no regression test/

const proofsByNumber = [
  ['a defect and a test-gap at one where, each with its own number, are each accepted', [defectWithDraft, testGap], [proofOf(1, { before: 'failed' }), proofOf(2, { mutation: 'drop the guard' })], null],
  ['a proof numbered for the neighbouring finding does not prove this one', [defectWithDraft, testGap], [proofOf(1, { before: 'failed' })], rejectedForNoProof],
  ['a test-gap test that failed before the fix needs no mutation', [testGap], [proofOf(1, { before: 'failed' })], null],
  ['a test-gap test without any text and without a mutation is rejected naming its where and the mutation', [testGap], [proofOf(1, { test: ' ' })], /t\.py:1.*no mutation/],
  ['a test-gap test whose text carries the mutation and whose mutation field is empty is not rejected', [testGap], [proofOf(1, { test: 't.py [case]; mutation made and reverted: drop the guard' })], null],
  ['a test-gap test with a mutation that does not pass after is rejected as not passing', [testGap], [proofOf(1, { mutation: 'drop the guard', after: 'failed' })], /t\.py:1.*did not pass/],
  ['a defect without a test draft needs no failing-before test', [defectWithoutDraft], [proofOf(1)], null],
  ['a defect with a test draft still needs its test to fail before', [defectWithDraft], [proofOf(1)], /did not fail before/],
  ['a removal without a copied diff whose commits touch its path answers a test-gap', [testGap], [proofOf(1, { resolution: 'removed' })], null],
  ['a removal whose commits touch its path answers a defect with a test draft without a failing-first test', [defectWithDraft], [proofOf(1, { resolution: 'removed', after: 'failed' })], null],
  ['a removal in a range that carries no diff is rejected, with a copied diff too', [testGap], [proofOf(1, { resolution: 'removed', diff: '-copied' })], /t\.py:1.*no diff/, []],
  ['a removal in a range that carries no diff does not answer a defect with a test draft', [defectWithDraft], [proofOf(1, { resolution: 'removed' })], /t\.py:1.*no diff/, []],
  ['a removal whose path is untouched but whose range carries a diff answers a test-gap', [testGap], [proofOf(1, { resolution: 'removed' })], null, ['pyproject.toml']],
  ['a removal whose path is untouched but whose range carries a diff answers a defect with a test draft', [defectWithDraft], [proofOf(1, { resolution: 'removed', after: 'failed' })], null, ['pyproject.toml']],
  ['a behaviour-changing defect fix without its test is still rejected', [defectWithDraft], [], rejectedForNoProof],
  ['a number pointing at a docs finding adds no pass for the test-gap behind it', [docsFinding, testGap], [proofOf(1)], rejectedForNoProof],
  ['two proofs for one number, one of them bad, are still rejected', [testGap], [proofOf(1, { mutation: 'drop the guard' }), proofOf(1, { mutation: 'drop the guard', after: 'failed' })], /did not pass/],
  ['a defect with a test draft whose red entry is followed by a valid proof is accepted', [defectWithDraft], [proofOf(1, { before: 'failed', after: 'failed' }), proofOf(1, { before: 'failed' })], null],
  ['a defect with a test draft whose valid proof is followed by a red entry is rejected', [defectWithDraft], [proofOf(1, { before: 'failed' }), proofOf(1, { before: 'failed', after: 'failed' })], /did not pass after its fix$/],
  ['a test-gap whose red entry is followed by a valid proof is accepted', [testGap], [proofOf(1, { mutation: 'drop the guard', after: 'failed' }), proofOf(1, { mutation: 'drop the guard' })], null],
  ['a test-gap whose valid proof is followed by a red entry is rejected', [testGap], [proofOf(1, { mutation: 'drop the guard' }), proofOf(1, { mutation: 'drop the guard', after: 'failed' })], /t\.py:1.*did not pass/],
  ['a not-run proof is no gap for a defect without a test draft', [defectWithoutDraft], [proofOf(1, { after: 'not run', notRun: 'the probe stack was held by another lane' })], null],
  ['a not-run proof for a defect with a test draft goes on to the delta re-check', [defectWithDraft], [proofOf(1, { after: 'not run', notRun: 'the probe stack was held by another lane' })], null],
  ['a not-run proof for a test-gap goes on to the delta re-check', [testGap], [proofOf(1, { after: 'not run', notRun: 'permission refused' })], null],
  ['a test run red after the fix is refused as not passing, not as not failing before', [defectWithoutDraft], [proofOf(1, { after: 'failed' })], /did not pass after its fix$/],
  ['a test reported failed with a not-run reason is still refused as not passing', [defectWithoutDraft], [proofOf(1, { after: 'failed', notRun: 'the probe stack was held by another lane' })], /did not pass after its fix$/],
  ['a test not run before its fix and failed after it is refused as not passing', [defectWithoutDraft], [proofOf(1, { before: 'not run', after: 'failed', notRun: 'the probe stack was held by another lane' })], /did not pass after its fix$/],
  ['a test failed before its fix and not run after it goes on to the delta re-check', [defectWithoutDraft], [proofOf(1, { before: 'failed', after: 'not run', notRun: 'the probe stack was held by another lane' })], null],
  ['a defect with a test draft not run before its fix and passed after it goes on to the delta re-check', [defectWithDraft], [proofOf(1, { before: 'not run', notRun: 'the pre-fix code was not checked out' })], null],
  ['a test-gap not run before its fix and passed after it goes on to the delta re-check', [testGap], [proofOf(1, { before: 'not run', notRun: 'the pre-fix code was not checked out', mutation: 'drop the guard' })], null],
  ['a test not run before its fix and passed after it is no gap for a defect without a test draft', [defectWithoutDraft], [proofOf(1, { before: 'not run', notRun: 'the pre-fix code was not checked out' })], null],
  ['a not-run proof without its reason is refused', [defectWithoutDraft], [proofOf(1, { after: 'not run' })], /names no reason in notRun$/],
  ['a test not run before its fix and passed after it, without its reason, is no gap for a defect without a test draft', [defectWithoutDraft], [proofOf(1, { before: 'not run' })], null],
  ['a test not run before its fix and passed after it, without its reason, is refused for a defect with a test draft', [defectWithDraft], [proofOf(1, { before: 'not run' })], /names no reason in notRun$/],
  ['a test not run before its fix and passed after it, with a mutation and without its reason, is still refused for a defect with a test draft', [defectWithDraft], [proofOf(1, { before: 'not run', mutation: 'drop the guard' })], /names no reason in notRun$/],
  ['a test not run before its fix and passed after it, with a mutation and without a reason, goes on to the delta re-check for a test-gap', [testGap], [proofOf(1, { before: 'not run', mutation: 'drop the guard' })], null],
  ['a test not run before its fix and passed after it, without a mutation or a reason, is refused for a test-gap', [testGap], [proofOf(1, { before: 'not run' })], /names no reason in notRun$/],
  ['a not-run proof without its reason is refused for a defect with a test draft', [defectWithDraft], [proofOf(1, { after: 'not run' })], /names no reason in notRun$/],
  ['a not-run proof without its reason is refused for a test-gap', [testGap], [proofOf(1, { after: 'not run', mutation: 'drop the guard' })], /names no reason in notRun$/],
  ['a defect with a test draft that passed after but did not fail before is refused for the missing half only', [defectWithDraft], [proofOf(1)], /did not fail before its fix$/],
  ...[0, 1.5, '1', 2].map(number => [`a proof numbered ${JSON.stringify(number)} is ignored and the test-gap stays unproven`, [testGap], [proofOf(number, { mutation: 'drop the guard' })], rejectedForNoProof]),
]

for (const [behaviour, fixFirst, regression, rejectedFor, touched = ['t.py']] of proofsByNumber) {
  test(`proof guard: ${behaviour}`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst }, { 'fix-1': { ...resumeFix, regression, touched_paths: touched } })
    if (rejectedFor) {
      assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
      assert.match(result.reason, rejectedFor)
    } else {
      assert.ok(launchedAgents.includes('r1-review'))
    }
  })
}

test('a proof numbered 1 is judged as blocking finding 1 whatever it covers, and the fixer sees the fold-ins numbered apart from the findings', async () => {
  const { result, agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap], foldIn: [tidy] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { test: 'the fold-in test', after: 'failed' })] } })
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.deepEqual(result.lastBlocking.map(f => f.where), [testGap.where])
  const { prompt } = agentCalls['fix-1']
  assert.match(prompt, /^1\. t\.py:1 — a behaviour has no test$/m)
  assert.match(prompt, /^- fold-in 1: x\.py:1 — tidy the import order$/m)
  assert.doesNotMatch(prompt, /^\d+\. x\.py:1/m)
  assert.match(prompt, /a follow-up needs no regression entry/)
  await briefStates(prompt, 'PROBE_REPORT_RULE')
})

test('the numbers in the fixer prompt are the ones a proof is judged by, on a CI fix as on the first fix', async () => {
  const { agentCalls: first } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft, testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(2, { mutation: 'drop the guard' })] } })
  assert.match(first['fix-1'].prompt, /^2\. t\.py:1 — a behaviour has no test$/m)
  const ci = { head: resumeTip, green: false, failing: [defectWithoutDraft, testGap] }
  const { agentCalls: viaCi, result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': ci, 'r1-review': APPROVE, 'fix-1': { ...resumeFix, regression: [proofOf(2, { mutation: 'drop the guard' })] }, 'ci-1': greenCi(resumeFixedTip) })
  assert.match(viaCi['fix-1'].prompt, /^2\. t\.py:1 — a behaviour has no test$/m)
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('the fixer schema takes the finding as an integer from 1 and carries no kind', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { mutation: 'm' })] } })
  const proofItem = agentCalls['fix-1'].options.schema.properties.regression.items
  assert.deepEqual([proofItem.properties.finding.type, proofItem.properties.finding.minimum], ['integer', 1])
  assert.equal(proofItem.properties.kind, undefined)
  assert.ok(!proofItem.required.includes('kind'))
})

test('the fixer schema requires before and after on each proof, each one of the same three states', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { mutation: 'm' })] } })
  const { required, properties } = agentCalls['fix-1'].options.schema.properties.regression.items
  assert.ok(required.includes('before') && required.includes('after'))
  assert.deepEqual([...properties.before.enum].sort(), ['failed', 'not run', 'passed'])
  assert.deepEqual(properties.after.enum, properties.before.enum)
})

test('the fixer schema requires regression, so a report that leaves it out is refused by the schema', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { mutation: 'm' })] } })
  assert.ok(agentCalls['fix-1'].options.schema.required.includes('regression'))
})

const supportingProofNotes = [
  ['a test-gap with one proof naming a mutation and a supporting proof naming none', testGap, [proofOf(1, { mutation: 'drop the guard' }), proofOf(1, { test: 'supporting_test.py [image]' })], /named no mutation/],
  ['a defect with a test draft, a red entry the fixer acted on and the proof that follows it', defectWithDraft, [proofOf(1, { test: 'supporting_test.py [image]', before: 'failed', after: 'failed' }), proofOf(1, { before: 'failed' })], /did not pass after/],
  ['a defect with a test draft, one proof failed before and a supporting proof did not', defectWithDraft, [proofOf(1, { before: 'failed' }), proofOf(1, { test: 'supporting_test.py [image]' })], /did not fail before/],
]

for (const [behaviour, answered, regression, gap] of supportingProofNotes) {
  test(`${behaviour} reaches the re-check, whose prompt names the supporting proof and its gap`, async () => {
    const { result, agentCalls } = await runLane({ ...resumeArgs, fixFirst: [answered] }, { 'fix-1': { ...resumeFix, regression } })
    assert.notEqual(result.stage, 'fix', result.reason)
    const prompt = agentCalls['r1-review'].prompt
    assert.ok(prompt.includes(answered.where))
    assert.ok(prompt.includes('supporting_test.py [image]'))
    assert.match(prompt, gap)
  })
}

test('a test-gap proof with its mutation inside test reaches the delta re-check with a note quoting the test', async () => {
  const test = 't.py [case]; mutation made and reverted: drop the guard, the test fails'
  const { result, agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { test })] } })
  assert.notEqual(result.stage, 'fix', result.reason)
  assert.match(agentCalls['r1-review'].prompt, /mutation made and reverted: drop the guard/)
  assert.match(agentCalls['r1-review'].prompt, /named no mutation in the mutation field/)
})

test('the fixer is told that before and after are runs of the committed tree and a mutation run goes only in mutation', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { mutation: 'm' })] } })
  assert.match(agentCalls['fix-1'].prompt, /never before or after and goes only in mutation/)
})

test('the fixer is told never to add or widen a quality loosening and to block for the head instead', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { mutation: 'm' })] } })
  assert.match(agentCalls['fix-1'].prompt, /never add or widen a quality loosening.*goes in blockedReason for the head/)
})

for (const [kindName, findings] of [['a defect', [defectWithDraft]], ['a test-gap', [testGap]]]) {
  test(`${kindName} proof failed after its fix with a named mutation is stopped as a mutated run reported as after`, async () => {
    const { result } = await runLane({ ...resumeArgs, fixFirst: findings }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { before: 'failed', after: 'failed', mutation: 'drop the guard' })] } })
    assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
    assert.match(result.reason, /mutated run was probably reported as after/)
  })
}

test('the fixer is told to name the mutation in its own field', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { mutation: 'm' })] } })
  const { prompt, options } = agentCalls['fix-1']
  assert.match(prompt, /in the mutation field \(not inside test\)/)
  assert.match(options.schema.properties.regression.items.properties.mutation.description, /not inside test/)
})

test('the delta re-check names each not-run test, its reason and the half that was not run', async () => {
  const notRun = (finding, overrides) => proofOf(finding, { notRun: `lock held for ${finding}`, test: `test_${finding}.py`, ...overrides })
  const regression = [notRun(1, { before: 'not run' }), notRun(2, { before: 'not run', mutation: 'drop the guard' }), notRun(3, { before: 'failed', after: 'not run' })]
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithDraft, testGap, { ...defectWithDraft, where: 'u.py:1' }] }, { 'fix-1': { ...resumeFix, regression } })
  const prompt = agentCalls['r1-review'].prompt
  assert.match(prompt, /test_1\.py.*lock held for 1.*it fails on the pre-fix code\./)
  assert.match(prompt, /test_2\.py.*lock held for 2.*under the mutation "drop the guard"\./)
  assert.match(prompt, /test_3\.py.*lock held for 3.*it passes after the fix\./)
})

test('a carried batch whose fixer gave a supporting proof without evidence hands it to the delta re-check', async () => {
  const regression = [proofOf(1, { mutation: 'drop the guard' }), proofOf(1, { test: 'supporting_test.py [image]' })]
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap], deltaFrom: olderTip, answers: 'fixed' }, { 'fix-1': { ...resumeFix, regression } })
  assert.match(agentCalls['r1-review'].prompt, /supporting_test\.py \[image\].*named no mutation/s)
})

const diffLessRemovalBesideValidProof = [proofOf(1, { mutation: 'drop the guard' }), proofOf(1, { test: 'removed_test.py [image]', resolution: 'removed' })]

const diffLessRemovalRanges = [
  ['first fix', { fixFirst: [testGap] }],
  ['carried batch', { fixFirst: [testGap], deltaFrom: olderTip, answers: 'fixed' }],
]

for (const [range, rangeArgs] of diffLessRemovalRanges) {
  test(`${range}: a removal without a diff beside a valid proof reaches the re-check once as a gap note, not as an evidenced removal`, async () => {
    const { agentCalls } = await runLane({ ...resumeArgs, ...rangeArgs }, { 'fix-1': { ...resumeFix, regression: diffLessRemovalBesideValidProof, touched_paths: [] } })
    const prompt = agentCalls['r1-review'].prompt
    assert.equal(prompt.split('removed_test.py [image]').length - 1, 1)
    assert.match(prompt, /removed_test\.py \[image\].*t\.py:1.*no diff/s)
    assert.doesNotMatch(prompt, /by removing code or a test/)
  })
}

const removalsByFindingKind = [
  ['the review after a removal answering a test-gap asks the reviewer to judge what was removed', testGap, true],
  ['the review after a removal answering a defect with a test draft gets the removal diff to judge', defectWithDraft, true],
  ['the review after a removal answering a defect without a draft gets the removal diff to judge', defectWithoutDraft, true],
]

for (const [behaviour, answered, shownAsRemoval] of removalsByFindingKind) {
  test(behaviour, async () => {
    const regression = [proofOf(1, { resolution: 'removed', before: 'failed' })]
    const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [answered] }, { 'fix-1': { ...resumeFix, regression, touched_paths: ['t.py'] } })
    const prompt = agentCalls['r1-review'].prompt
    assert.equal(/judge whether what was removed was dead or pinned/.test(prompt), shownAsRemoval)
    assert.equal(prompt.includes(` -- t.py (`), shownAsRemoval)
    assert.equal(prompt.includes(`answered ${answered.where} by removing`), shownAsRemoval)
  })
}

test('a removal whose path is untouched is handed to the raiser over the whole range, saying the finding path carries no diff', async () => {
  const regression = [proofOf(1, { resolution: 'removed' })]
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression, touched_paths: ['pyproject.toml'] } })
  const prompt = agentCalls['r1-review'].prompt
  assert.match(prompt, /--remerge-diff [0-9a-f]+\.\.[0-9a-f]+ \(\d+ characters/)
  assert.doesNotMatch(prompt, / -- t\.py/)
  assert.match(prompt, /t\.py carries no diff/)
})

test('a docs finding answered as removed reaches the re-check with the command that reads the diff of its path', async () => {
  const regression = [proofOf(1, { resolution: 'removed' })]
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [docsFinding] }, { 'fix-1': { ...resumeFix, regression, touched_paths: ['README.md'] } })
  const prompt = agentCalls['r1-review'].prompt
  assert.match(prompt, /[0-9a-f]+\.\.[0-9a-f]+ -- README\.md \(\d+ characters\)/)
  assert.ok(!prompt.includes('-removed in'))
  assert.ok(prompt.includes(`answered ${docsFinding.where} by removing`))
})

test('with two findings on different paths, the removal names the path of its own finding and not the first finding', async () => {
  const first = { ...testGap, where: 'a.py:1' }
  const second = { ...testGap, where: 'b.py:1' }
  const regression = [proofOf(1, { mutation: 'drop the guard' }), proofOf(2, { resolution: 'removed' })]
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [first, second] }, { 'fix-1': { ...resumeFix, regression, touched_paths: ['a.py', 'b.py'] } })
  const prompt = agentCalls['r1-review'].prompt
  assert.match(prompt, / -- b\.py \(/)
  assert.ok(!prompt.includes(' -- a.py'))
})

test('a removal naming a finding number beyond the blocking list does not stop the lane', async () => {
  const regression = [proofOf(1, { mutation: 'drop the guard' }), proofOf(2, { resolution: 'removed' })]
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [testGap] }, { 'fix-1': { ...resumeFix, regression, touched_paths: ['t.py'] } })
  assert.ok(agentCalls['r1-review'])
})

test('the delta re-check lists a finding with its repro and test draft', async () => {
  const reproduced = { ...defectWithDraft, repro: 'run the job twice' }
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [reproduced] }, { 'fix-1': { ...resumeFix, regression: [proofOf(1, { before: 'failed' })], touched_paths: ['t.py'] } })
  assert.match(agentCalls['r1-review'].prompt, /repro: run the job twice\n {3}test draft: \/s\/draft_test\.py/)
})
