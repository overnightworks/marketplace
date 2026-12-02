// Drives the lane's review and gate over a lane whose scope stage recorded paths outside the claim.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, built, builtLane, resumeTip, defectWithoutDraft, resumeFix, resumeArgs } from './lane_workflow_harness.mjs'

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

const skatClaim = claimOn('claim of #1066: tests/a.py, tests/b.py')
const noOutside = { 'scope-0': { outside_claim: [] } }

const decidedWithoutRecordedPath = [
  ['a free-text where with no recorded path', noOutside, reviseWith(skatClaim)],
  ['a path the scope check did not record', recorded, reviseWith(claimOn(otherPath))],
  ['a where that names no path', recorded, reviseWith(claimOn('scope check'))],
]

for (const [behaviour, scope, review] of decidedWithoutRecordedPath) {
  test(`a claim finding with ${behaviour} is dropped and no fixer runs`, async () => {
    const { result, launchedAgents } = await runLane(builtLane, { build: built, ...scope, 'r0-review': review, ...endsGreen })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.ok(!launchedAgents.some(name => name.startsWith('fix-')), launchedAgents.join(' '))
    const entry = result.history.find(row => row.by === 'review')
    assert.equal(entry.verdict, 'APPROVE')
    assert.equal(entry.claimDecided.length, 1)
  })
}

test('a defect finding on a recorded path stays blocking and a fixer runs', async () => {
  const { launchedAgents } = await runLane(builtLane, { build: built, ...recorded, 'r0-review': reviseWith(defectOn(`${outsidePath}:3`)) })
  assert.ok(launchedAgents.includes('fix-1'), launchedAgents.join(' '))
})

test('gate rounds REVISE, REVISE and claim-only do not end the run at the third-REVISE stop', async () => {
  const gateRevise = (where) => ({ ...reviseWith(defectOn(where)), codexExit: 0 })
  const fixFrom = (from, to) => ({ ...resumeFix, head: to, parents: [from], regression: [], files: ['src/x.py'] })
  const { result, launchedAgents } = await runLane({ ...resumeArgs, risk: 'material' }, {
    ...noOutside,
    'r0-review': APPROVE,
    'r0-gate': gateRevise('a.py:1'),
    'fix-1': fixFrom(resumeTip, '1'.repeat(40)),
    'r1-gate': gateRevise('b.py:2'),
    'fix-2': fixFrom('1'.repeat(40), '2'.repeat(40)),
    'r2-gate': { ...reviseWith(skatClaim), codexExit: 0 },
    'e2e-0': PASS, 'ci-0': greenCi('2'.repeat(40)),
  })
  assert.ok(!launchedAgents.includes('fix-3'), launchedAgents.join(' '))
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('a claim finding beside a defect keeps the round REVISE with only the defect blocking', async () => {
  const defect = defectOn(`${outsidePath}:3`)
  const { result } = await runLane(builtLane, { build: built, ...recorded, 'r0-review': reviseWith(claimOn(outsidePath), defect) })
  const entry = result.history.find(row => row.by === 'review')
  assert.equal(entry.verdict, 'REVISE')
  assert.deepEqual(entry.blocking, [defect.where])
  assert.equal(entry.claimDecided.length, 1)
})

test('the review prompt lists the recorded paths, names kind claim and lane-shared paths as inside', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, ...recorded, 'r0-review': APPROVE, ...endsGreen })
  const prompt = agentCalls['r0-review'].prompt
  assert.ok(prompt.includes(outsidePath), prompt)
  assert.match(prompt, /aco rescope/)
  assert.match(prompt, /kind \*\*claim\*\*/)
  assert.match(prompt, /lane-shared/)
})

test('the review prompt states that aco lists no path outside the claim when none is recorded', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, ...noOutside, 'r0-review': APPROVE, ...endsGreen })
  const prompt = agentCalls['r0-review'].prompt
  assert.match(prompt, /lists none outside the claim/)
  assert.match(prompt, /lane-shared/)
  assert.doesNotMatch(prompt, /aco rescope/)
})
