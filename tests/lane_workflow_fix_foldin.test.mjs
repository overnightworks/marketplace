// Drives the atelier lane workflow script through the fold-in rules of a fixer: what a fold-in asks, when it counts as satisfied and what the delta re-check reads, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, followup, webauthTips, webauthReplay, agentProvidersReplay, replays, answersWith, outOfRange, mainMovedTip, mergedOnlyTip, resumeTip, olderTip, resumeFixedTip, tidy, defectWithoutDraft, resumeFix, resumeArgs, unchangedFix, satisfied, reachesTheEnd, testGap, built, secondFix, docsFinding, gateRaises, briefStates, proofOf } from './lane_workflow_harness.mjs'

const proofsByKind = [
  ['a resumed run whose findings carry no kind stops at the fix as before', { kind: undefined, testDraft: true, mutation: true }, false],
  ['a defect with a test draft whose test did not fail before stops at the fix', { kind: 'defect', testDraft: true, mutation: true }, false],
  ['a test-gap whose only proof is numbered for a neighbouring finding stops at the fix', { kind: 'test-gap', mutation: true, proofNumber: 2 }, false],
  ['a test-gap whose test failed on the pre-fix code needs no named mutation and moves past the fix', { kind: 'test-gap', mutation: false, before: 'failed' }, true],
  ['a test-gap with no mutation field and no test text stops at the fix', { kind: 'test-gap', mutation: false, emptyTest: true }, false],
  ['a test-gap with no mutation field but test text moves past the fix to the raiser', { kind: 'test-gap', mutation: false }, true],
  ['a test-gap whose test does not pass after the fix stops at the fix', { kind: 'test-gap', mutation: true, after: 'failed' }, false],
  ['a test-gap without any proof stops at the fix', { kind: 'test-gap', proof: 'omitted' }, false],
  ['a test-gap whose proof is numbered one past the list stops at the fix', { kind: 'test-gap', mutation: true, proofNumber: outOfRange }, false],
  ['a test-gap proven by a named mutation moves past the fix', { kind: 'test-gap', mutation: true }, true],
  ['a failing proof numbered past the blocking list is ignored and the run moves past the fix', { kind: 'test-gap', mutation: true, strayProof: true }, true],
  ['a hygiene defect proven by the diff needs no mutation and moves past the fix', { kind: 'defect', mutation: false, proof: 'omitted' }, true],
  ['a docs finding needs no test and moves past the fix', { kind: 'docs', mutation: false }, true],
  ['a docs finding with a test draft needs no test either and moves past the fix', { kind: 'docs', testDraft: true, proof: 'omitted' }, true],
]

for (const [behaviour, labels, movesOn] of proofsByKind) {
  test(behaviour, async () => {
    const replay = webauthReplay
    const { result, launchedAgents } = await runLane(replay.args, answersWith(replay, labels))
    if (movesOn) {
      assert.equal(result.status, 'ready-to-land')
      assert.ok(launchedAgents.includes(replay.nextReview))
    } else {
      assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
      assert.deepEqual(result.lastBlocking.map(f => f.where), [replay.testGap.where])
    }
  })
}

const fixOutcomes = [
  ['accepted', { kind: 'test-gap', mutation: true }],
  ['stopped', { kind: undefined, testDraft: true, mutation: false }],
]

for (const replay of replays) {
  for (const [outcome, labels] of fixOutcomes) {
    test(`a fold-in counts as folded, with its tip, only once its fix is accepted (${outcome} fix, ${replay.nextReview} next)`, async () => {
      const { result } = await runLane(replay.args, answersWith(replay, labels))
      const expected = replay.foldIns[outcome]
      const openWheres = result.followups.map(f => f.where)
      assert.deepEqual(result.folded.map(f => [f.where, f.tip]), expected.folded)
      for (const [where] of expected.folded) assert.ok(!openWheres.includes(where), `${where} is still open`)
      for (const where of expected.open) assert.ok(openWheres.includes(where), `${where} is not open`)
    })
  }

  test(`a ready lane (${replay.nextReview} next) asks the head to route only the follow-ups still open`, async () => {
    const { result } = await runLane(replay.args, answersWith(replay, { kind: 'test-gap', mutation: true }))
    assert.equal(result.followups.length, replay.followupsToRoute)
    assert.ok(result.requiredHeadActions.includes(`route ${replay.followupsToRoute} follow-up(s) to their owning items before landing: a pullable one of a container as an uncut [[slice]] row, else a body line`))
  })
}

test('a fix that only merged main with a fold-in ends awaiting-head, folds nothing in and leaves the fold-in open', async () => {
  const built = 'b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0'
  const merged = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1'
  const foldIn = followup('x.py:1', 'tidy', 'distributor', true)
  const conflicting = { where: 'mergeable', kind: 'defect', text: 'the pull request conflicts with main', rule: 'r', evidence: 'CONFLICTING' }
  const { result } = await runLane({ ...webauthReplay.args, build: 'b' }, {
    build: { tip: built, body: 'proof', blocked: false },
    'r0-review': APPROVE,
    'r0-gate': { ...APPROVE, codexExit: 0 },
    'e2e-0': { ...PASS, followups: [foldIn] },
    'ci-0': { head: built, green: false, failing: [conflicting] },
    'fix-1': { head: merged, parents: [built, 'e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4'], mergeResolvedLaneConflict: false, files: [], disputed: [], blocked: false },
    'ci-1': greenCi(merged),
  })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.deepEqual(result.folded, [])
  assert.deepEqual(result.followups, [{ ...foldIn, stage: 'test', tip: built }])
})

test('a stopped fix reports the fold-ins its fixer found already done, and leaves them open', async () => {
  const replay = agentProvidersReplay
  const answers = answersWith(replay, { kind: undefined, testDraft: true, mutation: false })
  const resolved = [{ where: replay.foldIns.stopped.open[0], text: 'done by an earlier fixer' }]
  answers[replay.testGap.fixedBy].resolved = resolved
  const { result } = await runLane(replay.args, answers)
  assert.deepEqual(result.resolved, resolved)
  assert.ok(result.followups.some(f => f.where === resolved[0].where))
})

const fixBatchRouting = [
  ['only docs findings', { fixFirst: [docsFinding] }, 'haiku', 'low'],
  ['docs findings plus a defect', { fixFirst: [docsFinding, defectWithoutDraft] }, 'sonnet', 'medium'],
  ['docs findings plus a fold-in', { fixFirst: [docsFinding], foldIn: [tidy] }, 'sonnet', 'medium'],
]

for (const [batch, handedOver, model, effort] of fixBatchRouting) {
  test(`a fix batch with ${batch} runs on ${model} at ${effort} effort`, async () => {
    const { agentCalls } = await runLane({ ...resumeArgs, ...handedOver }, { 'fix-1': resumeFix })
    assert.deepEqual([agentCalls['fix-1'].options.model, agentCalls['fix-1'].options.effort], [model, effort])
  })
}

const resumesByHandedOver = [
  ['foldIn alone', { foldIn: [tidy] }, ['sync', 'fix-1', 'scope-1', 'r1-review']],
  ['foldIn alone with deltaFrom', { foldIn: [tidy], deltaFrom: olderTip }, ['sync', 'fix-1', 'scope-1', 'r1-review']],
  ['neither foldIn nor fixFirst', {}, ['sync', 'scope-resume', 'r0-review']],
]

for (const [handedOver, args, expectedAgents] of resumesByHandedOver) {
  test(`a resume with ${handedOver} runs ${expectedAgents.slice(1).join(' then ')}`, async () => {
    const { launchedAgents, agentCalls } = await runLane({ ...resumeArgs, ...args }, { 'fix-1': resumeFix })
    assert.deepEqual(launchedAgents.slice(0, expectedAgents.length), expectedAgents)
    if (args.foldIn) assert.match(agentCalls['fix-1'].prompt, /tidy the import order/)
  })
}

test('a resume gives the fixer every foldIn the head names, whatever its owner or wording', async () => {
  const named = followup('x.py:1', 'tidy the import order', '#57')
  const { agentCalls } = await runLane({ ...resumeArgs, foldIn: [named] }, { 'fix-1': resumeFix })
  assert.match(agentCalls['fix-1'].prompt, /tidy the import order/)
})

test('a fixer given only fold-ins is told there are no blocking findings', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { 'fix-1': resumeFix })
  await briefStates(agentCalls['fix-1'].prompt, 'FOLLOWUPS_ONLY_TASK')
  assert.doesNotMatch(agentCalls['fix-1'].prompt, /and nothing else/)
})

const alsoTidy = followup('y.py:2', 'rename the helper', 'distributor')

const satisfiedFoldIns = [
  ['one fold-in', [tidy], [satisfied(tidy)]],
  ['two fold-ins', [tidy, alsoTidy], [satisfied(tidy), satisfied(alsoTidy, 'probe cell 4 proves it', undefined, 2)]],
  ['one fold-in the fixer answers under a labelled where', [tidy], [{ ...satisfied(tidy), where: `${tidy.where} (style)` }]],
]

for (const [what, foldIn, resolved] of satisfiedFoldIns) {
  test(`${what} the fixer proves already satisfied at an unchanged tip are folded with its evidence and the lane goes on`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, foldIn }, { 'fix-1': { ...unchangedFix, resolved }, ...reachesTheEnd })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.deepEqual(result.folded, foldIn.map((f, i) => ({ ...f, resolved: true, tip: resumeTip, evidence: resolved[i].evidence })))
    assert.deepEqual(result.followups, [])
    assert.ok(launchedAgents.includes('r1-review') && launchedAgents.includes('e2e-0'))
  })
}

// A round without blocking findings asks for no merge of main, so main moving neither fails a satisfied fold-in nor excuses a merge.
const satisfiedAcrossMovedMain = [
  ['a merge of main and no change of its own', { head: mainMovedTip, parents: [resumeTip, mergedOnlyTip] }, false],
  ['main moved and the tip left where it was', { head: resumeTip, main_code: 1 }, true],
]

for (const [what, shape, goesOn] of satisfiedAcrossMovedMain) {
  test(`every fold-in satisfied with ${what} ${goesOn ? 'goes on with the tip unchanged' : 'is rejected as unasked work'}`, async () => {
    const answers = { 'fix-1': { ...unchangedFix, ...shape, resolved: [satisfied(tidy)] }, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(shape.head) }
    const { result, launchedAgents } = await runLane({ ...resumeArgs, foldIn: [tidy] }, answers)
    assert.deepEqual([result.status, result.stage], goesOn ? ['ready-to-land', undefined] : ['awaiting-head', 'fix'])
    assert.equal(launchedAgents.includes('r1-review'), goesOn)
    if (goesOn) assert.deepEqual(result.folded.map(f => f.tip), [resumeTip])
  })
}

test('a fixer that changes nothing and shows every carried finding resolved with evidence reaches the review of the earlier commits', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...unchangedFix, resolved: [satisfied(defectWithoutDraft, undefined, 1)] }, ...reachesTheEnd })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.includes('r1-review'))
})

test('an unchanged tip with every finding resolved and deltaFrom at the tip reviews the whole lane, never an empty range', async () => {
  const { result, agentCalls } = await runLane({ ...resumeArgs, deltaFrom: resumeTip, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...unchangedFix, resolved: [satisfied(defectWithoutDraft, undefined, 1)] }, ...reachesTheEnd })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.match(agentCalls['r1-review'].prompt, /git diff origin\/main\.\.\.HEAD/)
  assert.doesNotMatch(agentCalls['r1-review'].prompt, new RegExp(`git (diff|log -p --first-parent --remerge-diff) ${resumeTip}\\.\\.HEAD`))
})

for (const [what, evidence] of [['without evidence', ''], ['with blank evidence', '  ']]) {
  test(`a blocking finding claimed resolved ${what} at an unchanged tip still stops with the fixer changed nothing`, async () => {
    const { result } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...unchangedFix, resolved: [satisfied(defectWithoutDraft, evidence, 1)] } })
    assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
    assert.match(result.reason, /the fixer changed nothing/)
  })
}

const carriedDraft = { ...defectWithoutDraft, testDraft: '/s/draft_test.py' }
for (const [what, item, regression, reason] of [
  ['a defect with a test draft and no test entry', carriedDraft, [], /got no regression test/],
  ['a test-gap and no test entry', { ...defectWithoutDraft, kind: 'test-gap' }, [], /got no regression test/],
  ['a defect with a test draft and a test that passed before and after', carriedDraft, [proofOf(1)], /did not fail before its fix/],
]) {
  test(`a carried finding claimed met at an unchanged tip still needs its proof: ${what}`, async () => {
    const { result } = await runLane({ ...resumeArgs, fixFirst: [item] }, { 'fix-1': { ...unchangedFix, regression, resolved: [satisfied(item, undefined, 1)] } })
    assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
    assert.match(result.reason, reason)
  })
}

const alsoDefect = { ...finding('u.py:2', 'the code breaks another rule'), kind: 'defect' }
const dispute = (item, finding) => ({ finding, where: item.where, text: item.text, counterEvidence: 'the rule is not broken' })

const sharedWhere = { ...alsoDefect, where: defectWithoutDraft.where }
const twoCarriedFindings = [
  ['one finding resolved and the other left out of resolved', [satisfied(defectWithoutDraft, undefined, 1)], [], 'failed', /the fixer changed nothing/],
  ['one finding resolved and the other resolved without evidence', [satisfied(defectWithoutDraft, undefined, 1), satisfied(alsoDefect, '', 2)], [], 'failed', /the fixer changed nothing/],
  ['both resolved with evidence and one also disputed', [satisfied(defectWithoutDraft, undefined, 1), satisfied(alsoDefect, undefined, 2)], [dispute(alsoDefect, 2)], 'awaiting-head', /./],
  ['one entry answering only the first of two findings that share a where', [satisfied(defectWithoutDraft, undefined, 1)], [], 'failed', /the fixer changed nothing/, [defectWithoutDraft, sharedWhere]],
]

for (const [what, resolved, disputed, status, reason, findings = [defectWithoutDraft, alsoDefect]] of twoCarriedFindings) {
  test(`two carried findings with ${what} are not accepted as a fix at an unchanged tip`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: findings }, { 'fix-1': { ...unchangedFix, resolved, disputed } })
    assert.equal(result.status, status)
    assert.match(result.reason, reason)
    assert.ok(!launchedAgents.includes('r1-review'))
  })
}

test('a fixer that changes nothing and shows a review finding resolved with evidence stops with the fixer changed nothing', async () => {
  const answers = { 'r0-review': gateRaises, 'fix-1': { ...unchangedFix, resolved: [satisfied(defectWithoutDraft, undefined, 1)] } }
  const { result } = await runLane(resumeArgs, answers)
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /the fixer changed nothing/)
  assert.deepEqual(result.resolved, [satisfied(defectWithoutDraft, undefined, 1)])
})

test('a fixer that changes nothing and shows a CI finding resolved with evidence stops with the fixer changed nothing', async () => {
  const ci = finding('ci: lint', 'ruff fails')
  const answers = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { ...greenCi(resumeTip), green: false, failing: [ci] }, 'fix-1': { ...unchangedFix, resolved: [satisfied(ci, undefined, 1)] } }
  const { result, launchedAgents } = await runLane(resumeArgs, answers)
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /the fixer changed nothing/)
  assert.ok(!launchedAgents.includes('r1-review'))
})

const stopsDespiteResolved = [
  ['a fold-in the fixer leaves out of resolved', { foldIn: [tidy, alsoTidy] }, [satisfied(tidy)]],
  ['nothing listed in resolved', { foldIn: [tidy] }, []],
  ['a fold-in listed without evidence', { foldIn: [tidy] }, [satisfied(tidy, '')]],
  ['a fold-in listed with blank evidence', { foldIn: [tidy] }, [satisfied(tidy, '  ')]],
  ['blocking findings, however much the fixer lists', { foldIn: [tidy], fixFirst: [defectWithoutDraft] }, [satisfied(tidy)]],
]

for (const [what, args, resolved] of stopsDespiteResolved) {
  test(`a fixer that changes nothing with ${what} still stops at fix`, async () => {
    const { result } = await runLane({ ...resumeArgs, ...args }, { 'fix-1': { ...unchangedFix, resolved } })
    assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
    assert.match(result.reason, /the fixer changed nothing/)
    assert.deepEqual(result.folded, [])
    assert.ok(result.followups.some(f => f.where === tidy.where))
  })
}

test('a batch with one fold-in committed and one already satisfied folds both, the satisfied one with its evidence', async () => {
  const resolved = [satisfied(alsoTidy, undefined, undefined, 2)]
  const { result } = await runLane({ ...resumeArgs, foldIn: [tidy, alsoTidy] }, { 'fix-1': { ...resumeFix, resolved }, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  assert.equal(result.status, 'ready-to-land')
  assert.deepEqual(result.folded, [{ ...tidy, resolved: true, tip: resumeFixedTip }, { ...alsoTidy, resolved: true, tip: resumeFixedTip, evidence: resolved[0].evidence }])
})

test('the fixer is told to list every fold-in already done with its evidence, and the schema requires it', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { 'fix-1': resumeFix })
  const { prompt, options } = agentCalls['fix-1']
  assert.match(prompt, /already satisfied[^]*resolved[^]*evidence/)
  assert.ok(options.schema.properties.resolved.items.required.includes('evidence'))
})

const reviewReviseAnswers = (followups) => ({
  'r0-review': { verdict: 'REVISE', blocking: [{ ...finding('y.py:2', 'a defect'), kind: 'docs' }], followups },
  'fix-1': { ...resumeFix, regression: [] },
  'r1-review': APPROVE,
})

const deltaRangesByFoldIns = [
  ['names the fold-in the fixer was given', [{ ...tidy, inPlace: true }], true],
  ['has no fold-in section when the fixer was given none', [], false],
]

for (const [behaviour, followups, namesFoldIn] of deltaRangesByFoldIns) {
  test(`the re-checking reviewer's delta range ${behaviour}`, async () => {
    const { agentCalls } = await runLane(resumeArgs, reviewReviseAnswers(followups))
    const recheckPrompt = agentCalls['r1-review'].prompt
    await briefStates(recheckPrompt, 'FIX_DELTA_LEAD')
    assert.equal(/tidy the import order/.test(recheckPrompt), namesFoldIn)
    assert.equal(/these follow-ups to fold in/.test(recheckPrompt), namesFoldIn)
  })
}

test('a follow-up carries the tip it was raised at, and the result lists those raised before the returned tip separately', async () => {
  const replay = webauthReplay
  const raisedAtReturnedTip = followup('late.py:1', 'raised by the review of the returned tip', '#57')
  const answers = answersWith(replay, { kind: 'test-gap', mutation: true })
  answers['r2-review'] = { ...APPROVE, followups: [raisedAtReturnedTip] }
  const { result } = await runLane(replay.args, answers)
  assert.equal(result.tip, webauthTips.secondFix)
  const raisedAt = Object.fromEntries(result.followups.map(f => [f.where, f.tip]))
  assert.equal(raisedAt[raisedAtReturnedTip.where], webauthTips.secondFix)
  assert.equal(raisedAt['AGENTS.md:35-38 / .importlinter'], webauthTips.built)
  assert.equal(result.followups.length, replay.followupsToRoute + 1)
  const earlier = result.raisedBeforeTip.map(f => f.where)
  assert.ok(earlier.includes('AGENTS.md:35-38 / .importlinter'))
  assert.ok(!earlier.includes(raisedAtReturnedTip.where))
})
