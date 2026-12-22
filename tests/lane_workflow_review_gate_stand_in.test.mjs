// A fresh reviewer stands in for a gate whose re-check is limited, and for an Opus gate.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, storedLane, APPROVE, PASS, greenCi, finding, resumeArgs, resumeTip, resumeFixedTip, resumeFix, secondFix, tidy, limitLine, limited, reviewFinding, gateFinding } from './lane_workflow_harness.mjs'

// ---- a limited gate re-check of a test-only delta is stood in for by a fresh reviewer at the review routing
const gateRevise = { verdict: 'REVISE', blocking: [gateFinding], followups: [], codexExit: 0 }
const standInLane = { ...resumeArgs, risk: 'material', productionPaths: ['src/'] }
const testOnlyFix = { 'fix-1': { ...resumeFix, files: ['tests/x.py'] } }
const standInAnswers = { 'r0-review': APPROVE, 'r0-gate': gateRevise, ...testOnlyFix, 'r1-gate': limited(), 'r1-standin': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) }
const standInRun = (args = {}, answers = {}) => runLane({ ...standInLane, ...args }, { ...standInAnswers, ...answers })
const waitsAtReview = (result) => assert.deepEqual([result.status, result.stage], ['awaiting-head', 'review'])

test('gate-stand-in: a limited gate re-check of a test-only fix is re-checked by a fresh reviewer at the review routing, then the lane reaches ready-to-land naming the unseen range', async () => {
  const { result, agentCalls, launchedAgents } = await standInRun()
  assert.equal(result.status, 'ready-to-land')
  const { model, effort } = agentCalls['r1-standin'].options
  assert.deepEqual({ model, effort }, result.routing.review)
  assert.match(agentCalls['r1-standin'].prompt, /gate finding/)
  assert.ok(agentCalls['r1-standin'].prompt.includes(`git diff ${resumeTip}..HEAD`))
  assert.ok(launchedAgents.includes('e2e-0') || launchedAgents.includes('ci-0'))
  assert.deepEqual(result.gateUnseen, { seenTip: resumeTip, tip: resumeFixedTip, findings: [gateFinding], limit: { role: 'gate', model: result.routing.gate.model, line: limitLine, resetsAt: 'Nov 4th, 2026 7:57 AM' } })
  assert.equal(result.requiredHeadActions.filter(line => line.includes(`${resumeTip}..${resumeFixedTip}`)).length, 1)
})

test('gate-stand-in: a lane without productionPaths stands in for a limited gate on a test-only fix', async () => {
  const { result, launchedAgents } = await standInRun({ productionPaths: undefined })
  assert.equal(result.status, 'ready-to-land')
  assert.ok(launchedAgents.includes('r1-standin'))
})

test('gate-stand-in: the record counts a blocking finding of the stand-in reviewer under the gate stage', async () => {
  const standInFinding = finding('src/standin.py:9', 'the stand-in finding')
  const run = await standInRun({}, { 'r1-standin': { verdict: 'REVISE', blocking: [standInFinding], followups: [] } })
  assert.ok(run.result.history.some(entry => entry.by === 'standin' && entry.blocking.length))
  const { blocking } = storedLane(run)
  assert.deepEqual([blocking.gate, blocking.review], [2, 0])  // the gate's own finding and the stand-in's
})

test('gate-stand-in: the record names the model that ran the stand-in for the gate stage, not the routed gate or none', async () => {
  const run = await standInRun()
  const { model, effort } = run.agentCalls['r1-standin'].options
  assert.notEqual(model, run.result.routing.gate.model)
  assert.equal(storedLane(run).stages.gate, `${model}/${effort}`)
})

const standInRefused = [
  ['the fix resolved a lane conflict', { 'fix-1': { ...resumeFix, files: ['tests/x.py'], mergeResolvedLaneConflict: true } }, {}],
  ['the lane routes its review to Codex', { 'r0-review': { ...APPROVE, codexExit: 0 } }, { reviewer: 'codex' }],
]
for (const [name, answers, args] of standInRefused) {
  test(`gate-stand-in: the lane waits when ${name}`, async () => {
    const { result, launchedAgents } = await standInRun(args, answers)
    waitsAtReview(result)
    assert.ok(!launchedAgents.includes('r1-standin'))
  })
}

test('gate-stand-in: the lane waits when the review raises a finding in the round beside the limited gate', async () => {
  const { result, launchedAgents } = await standInRun({}, { 'r0-review': { verdict: 'REVISE', blocking: [reviewFinding], followups: [], codexExit: 0 }, 'r1-review': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] } })
  waitsAtReview(result)
  assert.ok(!launchedAgents.includes('r1-standin'))
})

test('gate-stand-in: a stand-in REVISE answered by a test-only fix and approved leaves the first seen tip and the final tip in gateUnseen', async () => {
  const secondTestFix = { ...secondFix, files: ['tests/y.py'] }
  const { result } = await standInRun({}, {
    'r1-standin': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] }, 'fix-2': secondTestFix, 'r2-standin': APPROVE, 'ci-0': greenCi(secondFix.head),
  })
  assert.equal(result.status, 'ready-to-land')
  assert.deepEqual([result.gateUnseen.seenTip, result.gateUnseen.tip], [resumeTip, secondFix.head])
})

test('gate-stand-in: a production fix after the stand-in with the gate limited again waits and carries gateUnseen', async () => {
  const { result } = await standInRun({}, {
    'r1-standin': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] }, 'fix-2': { ...secondFix, files: ['src/y.py'] }, 'r2-gate': limited(), 'r2-standin': APPROVE,
  })
  waitsAtReview(result)
  assert.deepEqual([result.gateUnseen.seenTip, result.gateUnseen.tip], [resumeTip, secondFix.head])
  assert.ok(!result.requiredHeadActions.some(action => action.includes('landing run')))
})

test('gate-stand-in: a production fix after the stand-in runs the gate, and ready-to-land keeps the first seen tip', async () => {
  const { result, launchedAgents } = await standInRun({}, {
    'r1-standin': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] }, 'fix-2': { ...secondFix, files: ['src/y.py'] }, 'r2-gate': { ...APPROVE, codexExit: 0 }, 'r2-standin': APPROVE,
    'ci-0': greenCi(secondFix.head),
  })
  assert.ok(launchedAgents.includes('r2-gate'))
  assert.equal(result.status, 'ready-to-land')
  assert.equal(result.gateUnseen.seenTip, resumeTip)
})

const thirdFix = { ...secondFix, head: 'f4f4f4f4f4f4f4f4f4f4f4f4f4f4f4f4f4f4f4f4', parents: [secondFix.head] }
const testGapFinding = { ...gateFinding, kind: 'test-gap' }
const removalProof = { finding: 1, test: 'removed_test.py [case]', before: 'passed', after: 'passed', resolution: 'removed' }

test('gate-stand-in: the stand-in is given the removal diff and the fold-ins the limited gate re-check would have judged', async () => {
  const { result, agentCalls } = await standInRun({}, {
    'r0-review': { ...APPROVE, followups: [{ ...tidy, inPlace: true }] }, 'r0-gate': { ...gateRevise, blocking: [testGapFinding] }, 'fix-1': { ...resumeFix, files: ['tests/x.py'], regression: [removalProof], touched_paths: [testGapFinding.where.replace(/:\d+$/, '')] },
  })
  assert.equal(result.status, 'ready-to-land', result.reason)
  const prompt = agentCalls['r1-standin'].prompt
  assert.ok(prompt.includes(` -- ${testGapFinding.where.replace(/:\d+$/, '')} (`))
  assert.match(prompt, /judge whether what was removed was dead or pinned no behaviour/)
  assert.ok(prompt.includes(tidy.text))
})

test('gate-stand-in: a second stand-in re-checks from the tip of the latest gate round, not from the first unseen tip', async () => {
  const { result, agentCalls } = await standInRun({}, {
    'r1-standin': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] }, 'fix-2': { ...secondFix, files: ['src/y.py'] },
    'r2-gate': { ...gateRevise, blocking: [finding('c.py:3', 'second gate finding')] }, 'r2-standin': APPROVE, 'fix-3': { ...thirdFix, files: ['tests/z.py'] }, 'r3-gate': limited(), 'r3-standin': APPROVE, 'ci-0': greenCi(thirdFix.head),
  })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(agentCalls['r3-standin'].prompt.includes(`git diff ${secondFix.head}..HEAD`))
  assert.equal(result.gateUnseen.seenTip, resumeTip)
})

test('gate-stand-in: an architectural verdict from the stand-in escalates the lane', async () => {
  const { result } = await standInRun({}, { 'r1-standin': { ...APPROVE, verdict: 'architectural' } })
  assert.equal(result.status, 'escalated')
})

test('gate-stand-in: a lane whose gate was never limited carries no gateUnseen', async () => {
  const { result } = await standInRun({}, { 'r1-gate': { ...APPROVE, codexExit: 0 } })
  assert.equal(result.status, 'ready-to-land')
  assert.ok(!('gateUnseen' in result))
  assert.ok(!result.requiredHeadActions.some(line => /usage limit/.test(line)))
})

// ---- an Opus gate stand-in runs as a fresh Claude reviewer, retried and repeated like any Claude reviewer
const opusGateLane = { ...resumeArgs, risk: 'material', productionPaths: ['src/'], routing: { gate: { model: 'opus', effort: 'high' } } }
const everyGateRun = (launchedAgents) => launchedAgents.filter(label => label.includes('-gate'))
const productionFix = { 'fix-1': { ...resumeFix, files: ['src/x.py'] } }
const claudeGateRevise = { verdict: 'REVISE', blocking: [gateFinding], followups: [] }
const afterProductionFix = { 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip), ...productionFix, 'r1-gate': APPROVE }

for (const [what, firstRound, gateFirst] of [
  ['raised the findings itself', { 'r0-review': APPROVE, 'r0-gate': claudeGateRevise }, 'REVISE'],
  ['was added after a fix the review asked for touched production', { 'r0-review': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] }, 'r0-gate': APPROVE, 'r1-review': APPROVE }, 'APPROVE'],
]) {
  test(`gate-opus-standin: the stand-in re-checks a production fix on the same routing when it ${what}`, async () => {
    const { result, agentCalls, launchedAgents } = await runLane(opusGateLane, { ...afterProductionFix, ...firstRound })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.deepEqual(everyGateRun(launchedAgents), ['r0-gate', 'r1-gate'])
    const { model, effort, agentType } = agentCalls['r1-gate'].options
    assert.deepEqual({ model, effort, agentType }, { model: 'opus', effort: 'high', agentType: agentCalls['r0-review'].options.agentType })
    assert.doesNotMatch(agentCalls['r1-gate'].prompt, /codex exec/)
    assert.deepEqual(result.history.filter(entry => entry.by === 'gate').map(entry => entry.verdict), [gateFirst, 'APPROVE'])
  })
}

test('gate-opus-standin: a stand-in gate that fails is started once more with the same brief and the round is judged on the retry', async () => {
  const queue = [() => null, () => APPROVE]
  const next = () => queue.shift()()
  const { result, agentCalls, launchedAgents } = await runLane(opusGateLane, { 'r0-review': APPROVE, 'r0-gate': next, 'r0-gate-retry': next, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.deepEqual(everyGateRun(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  assert.equal(agentCalls['r0-gate-retry'].prompt, agentCalls['r0-gate'].prompt)
  assert.equal(result.status, 'ready-to-land', result.reason)
})
