// Drives the lane's review and gate over a lane whose scope stage recorded paths outside the claim.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, built, builtLane, resumeTip, defectWithoutDraft } from './lane_workflow_harness.mjs'

const outsidePath = 'src/skat/table/lobby.py'
const otherPath = 'tests/test_board.py'
const recorded = { 'scope-0': { outside_claim: [outsidePath] } }
const endsGreen = { 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
const reviseWith = (...blocking) => ({ verdict: 'REVISE', blocking, followups: [] })
const claimOn = (where) => ({ ...finding(where, 'the path lies outside the claim'), kind: 'claim' })
const defectOn = (where) => ({ ...defectWithoutDraft, where })
const materialBuilt = { ...builtLane, risk: 'material', productionPaths: ['src/'] }

const decided = [
  ['review', builtLane, { 'r0-review': reviseWith(claimOn(outsidePath)) }, 'review'],
  ['review with a line number', builtLane, { 'r0-review': reviseWith(claimOn(`${outsidePath}:12`)) }, 'review'],
  ['gate', materialBuilt, { 'r0-review': APPROVE, 'r0-gate': { ...reviseWith(claimOn(outsidePath)), codexExit: 0 } }, 'gate'],
]

for (const [by, args, answers, label] of decided) {
  test(`a claim finding on a recorded outside path from the ${by} does not stop the lane and is listed as decided`, async () => {
    const { result, launchedAgents } = await runLane(args, { build: built, ...recorded, ...answers, ...endsGreen })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.ok(!launchedAgents.some(name => name.startsWith('fix-')), launchedAgents.join(' '))
    assert.deepEqual(result.pathsOutsideClaim, [outsidePath])
    assert.equal(result.requiredHeadActions.filter(action => action.includes('aco rescope')).length, 1)
    const entry = result.history.find(row => row.by === label)
    assert.equal(entry.verdict, 'APPROVE')
    assert.deepEqual(entry.blocking, [])
    assert.equal(entry.claimDecided.length, 1)
    assert.ok(entry.claimDecided[0].startsWith(outsidePath))
  })
}

const stillBlocking = [
  ['a defect finding on a recorded path', { 'scope-0': recorded['scope-0'] }, reviseWith(defectOn(`${outsidePath}:3`))],
  ['a claim finding on a path the scope check did not record', recorded, reviseWith(claimOn(otherPath))],
  ['a claim finding that names no path', recorded, reviseWith(claimOn('scope check'))],
]

for (const [behaviour, scope, review] of stillBlocking) {
  test(`${behaviour} stays blocking and a fixer runs`, async () => {
    const { launchedAgents } = await runLane(builtLane, { build: built, ...scope, 'r0-review': review })
    assert.ok(launchedAgents.includes('fix-1'), launchedAgents.join(' '))
  })
}

test('a claim finding beside a defect keeps the round REVISE with only the defect blocking', async () => {
  const defect = defectOn(`${outsidePath}:3`)
  const { result } = await runLane(builtLane, { build: built, ...recorded, 'r0-review': reviseWith(claimOn(outsidePath), defect) })
  const entry = result.history.find(row => row.by === 'review')
  assert.equal(entry.verdict, 'REVISE')
  assert.deepEqual(entry.blocking, [defect.where])
  assert.equal(entry.claimDecided.length, 1)
})

test('the review prompt lists the recorded paths and names kind claim', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, ...recorded, 'r0-review': APPROVE, ...endsGreen })
  const prompt = agentCalls['r0-review'].prompt
  assert.ok(prompt.includes(outsidePath), prompt)
  assert.match(prompt, /aco rescope/)
  assert.match(prompt, /kind \*\*claim\*\*/)
})

test('the review prompt holds no outside-path paragraph when no path is recorded', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, 'r0-review': APPROVE, ...endsGreen })
  assert.doesNotMatch(agentCalls['r0-review'].prompt, /aco rescope/)
})
