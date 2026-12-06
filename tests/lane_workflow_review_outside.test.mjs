// Drives the lane's review and gate over claim findings, which aco's scope check decides and the lane drops.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, finding, built, builtLane, resumeTip, defectWithoutDraft } from './lane_workflow_harness.mjs'

const outsidePath = 'src/skat/table/lobby.py'
const otherPath = 'tests/test_board.py'
const endsGreen = { 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
const reviseWith = (...blocking) => ({ verdict: 'REVISE', blocking, followups: [] })
const claimOn = (where) => ({ ...finding(where, 'the path lies outside the claim'), kind: 'claim' })
const defectOn = (where) => ({ ...defectWithoutDraft, where })
const materialBuilt = { ...builtLane, risk: 'material', productionPaths: ['src/'] }

const skatClaim = claimOn('claim of #1066: tests/a.py, tests/b.py')
const gateClaim = (where) => ({ 'r0-review': APPROVE, 'r0-gate': { ...reviseWith(claimOn(where)), codexExit: 0 } })

const decided = [
  ['a path', builtLane, { 'r0-review': reviseWith(claimOn(outsidePath)) }, 'review', [outsidePath]],
  ['a path with a line number', builtLane, { 'r0-review': reviseWith(claimOn(`${outsidePath}:12`)) }, 'review', [`${outsidePath}:12`]],
  ['a path from the gate', materialBuilt, gateClaim(outsidePath), 'gate', [outsidePath]],
  ['a free-text where', builtLane, { 'r0-review': reviseWith(skatClaim) }, 'review', [skatClaim.where]],
  ['a where that names no path', builtLane, { 'r0-review': reviseWith(claimOn('scope check')) }, 'review', ['scope check']],
]

for (const [behaviour, args, answers, label, claimDecided] of decided) {
  test(`a claim finding with ${behaviour} is dropped and no fixer runs`, async () => {
    const { result, launchedAgents } = await runLane(args, { build: built, ...answers, ...endsGreen })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.ok(!launchedAgents.some(name => name.startsWith('fix-')), launchedAgents.join(' '))
    const entry = result.history.find(row => row.by === label)
    assert.equal(entry.verdict, 'APPROVE')
    assert.deepEqual(entry.blocking, [])
    assert.deepEqual(entry.claimDecided, claimDecided)
  })
}

test('a defect finding on a claimed path stays blocking and a fixer runs', async () => {
  const { launchedAgents } = await runLane(builtLane, { build: built, 'r0-review': reviseWith(defectOn(`${outsidePath}:3`)) })
  assert.ok(launchedAgents.includes('fix-1'), launchedAgents.join(' '))
})

test('a claim finding beside a defect keeps the round REVISE with only the defect blocking', async () => {
  const defect = defectOn(`${outsidePath}:3`)
  const { result } = await runLane(builtLane, { build: built, 'r0-review': reviseWith(claimOn(outsidePath), defect) })
  const entry = result.history.find(row => row.by === 'review')
  assert.equal(entry.verdict, 'REVISE')
  assert.deepEqual(entry.blocking, [defect.where])
  assert.deepEqual(entry.claimDecided, [outsidePath])
})

test('the review prompt names kind claim and lane-shared paths as inside and names no rescope', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, 'r0-review': APPROVE, ...endsGreen })
  const prompt = agentCalls['r0-review'].prompt
  assert.match(prompt, /scope check decides the claim/)
  assert.match(prompt, /kind \*\*claim\*\*/)
  assert.match(prompt, /lane-shared/)
  assert.doesNotMatch(prompt, /rescope/)
})

test('the tester prompt does not tell the tester its claim finding is dropped', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, 'r0-review': APPROVE, ...endsGreen })
  assert.doesNotMatch(agentCalls['e2e-0'].prompt, /(?<!gate's claim finding) is dropped/)
})
