// Drives the lane record the lane writes for aco: the stages it ran, the misses it counts and the refusals of the record step.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { reachesToCi, runLane, storedLane, APPROVE, PASS, resumeFixedTip, greenCi, finding, webauthReplay, answersWith, resumeTip, tidy, defectWithoutDraft, resumeFix, resumeArgs, reachesTheEnd, secondFix, noWait, gateRaises, renamedBriefMarkers } from './lane_workflow_harness.mjs'

// The lane record is the file `aco lane-record add` stores on the claim for the landing and the release; aco's docs/specs/lane-record.spec.md owns its schema.
const recordFile = `${resumeArgs.scratch}/lane-record.json`
const writtenRecord = storedLane
const modelAndEffort = (routing, role) => `${routing[role].model}/${routing[role].effort}`
const refusedRecord = { record_error: `lane record ${recordFile} is invalid: version 2 is unknown; this aco reads version 1` }

test('lane-record: a lane that is ready to land writes the stages it ran, no findings and its approving verdict, and the landing command lands the stored run', async () => {
  const run = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE })
  const { result } = run
  assert.equal(result.status, 'ready-to-land')
  assert.equal(result.record, recordFile)
  assert.deepEqual(writtenRecord(run), {
    version: 1,
    stages: { build: modelAndEffort(result.routing, 'build'), fix: 'none', review: modelAndEffort(result.routing, 'review'), test: modelAndEffort(result.routing, 'test'), gate: 'none', land: modelAndEffort(result.routing, 'mechanical') },
    fix_rounds: { review: 0, gate: 0, ci: 0, test: 0 },
    blocking: { review: 0, gate: 0, ci: 0, test: 0 },
    misses: { review: 0, gate: 0, ci: 0, test: 0 },
    verdicts: [{ stage: 'review', verdict: 'approve', sha: resumeTip }],
    risk: 'normal',
    sample: 'none',
    recut: false,
  })
  assert.ok(result.requiredHeadActions.some(action => action.includes(`land true, pr 1 and tip ${resumeTip}`) && action.includes(`aco land 1 --head ${resumeTip}`)))
})

// The tag makes the record's CRC32 end in "cd", which the harness once cut out of the courier command together with the file argument after it.
test('lane-record: a record whose CRC32 ends in cd still reaches the file through the courier command', async () => {
  const run = await runLane({ ...resumeArgs, experiment: 'trial-454' }, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.equal(writtenRecord(run).experiment, 'trial-454')
  const checksums = Object.entries(run.agentCalls).filter(([label]) => label.startsWith('record-')).map(([, call]) => call.prompt.match(/^BRIEF-START \S+-([0-9a-f]{8})$/m)[1])
  assert.ok(checksums.some(checksum => checksum.endsWith('cd')), `no record courier carries a checksum ending in cd: ${checksums}`)
})

test('lane-record: marker words changed where they are declared still let the record reach the file through the courier command', async () => {
  const run = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE }, renamedBriefMarkers)
  assert.match(run.agentCalls['record-1'].prompt, /^MARKS-START \S+$/m)
  assert.equal(writtenRecord(run).version, 1)
})

test('lane-record: the experiment tag of the run is written to the record', async () => {
  const run = await runLane({ ...resumeArgs, experiment: 'trial-1' }, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.equal(writtenRecord(run).experiment, 'trial-1')
})

for (const recut of [true, false]) {
  test(`lane-record: a run passed recut ${recut} writes recut ${recut} to its record`, async () => {
    const run = await runLane({ ...resumeArgs, recut }, { ...reachesTheEnd, 'r0-review': APPROVE })
    assert.equal(run.result.status, 'ready-to-land', run.result.reason)
    assert.equal(writtenRecord(run).recut, recut)
  })
}

for (const recut of ['yes', 1, null]) {
  test(`lane-record: refuses the recut ${JSON.stringify(recut)} at input before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, recut })
    assert.deepEqual([result.status, result.stage, launchedAgents], ['failed', 'input', []])
    assert.match(result.reason, /recut must be true or false/)
  })
}

test('lane-record: a material lane states sample none', async () => {
  const run = await runLane({ ...resumeArgs, risk: 'material', item: 10 }, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.equal(writtenRecord(run).sample, 'none')
})

test('lane-record: a material lane with fix rounds counts them and the findings by the stage that raised them, ends on an approving verdict and holds no whitespace', async () => {
  const replay = webauthReplay
  const answers = answersWith(replay, { kind: 'test-gap', mutation: true })
  answers['e2e-0'] = { verdict: 'FAIL', blocking: [finding('probe: login redirect', 'the redirect loses the state')], followups: [] }
  const run = await runLane(replay.args, answers)
  const record = writtenRecord(run)
  assert.equal(Object.values(record.fix_rounds).reduce((sum, count) => sum + count, 0), run.result.spent.total)
  const { routing } = run.result
  assert.deepEqual(record.stages, { build: modelAndEffort(routing, 'build'), fix: modelAndEffort(routing, 'fix'), review: modelAndEffort(routing, 'review'), test: modelAndEffort(routing, 'test'), gate: modelAndEffort(routing, 'gate'), land: modelAndEffort(routing, 'mechanical') })
  assert.ok(record.blocking.gate > 0)
  assert.equal(record.blocking.test, 1)
  assert.equal(record.risk, 'material')
  assert.equal(record.verdicts.at(-1).verdict, 'approve')
  assert.ok(record.verdicts.some(verdict => verdict.verdict === 'revise'))
  assert.ok(record.verdicts.every(verdict => /^[0-9a-f]{40}$/.test(verdict.sha)))
  run.writtenRecords.forEach(written => assert.doesNotMatch(written.trim(), /\s/))
})

test('lane-record: a fix batch that ran as mechanical names the mechanical model for fix', async () => {
  const docsFinding = { ...finding('y.py:2', 'a docs defect'), kind: 'docs' }
  const run = await runLane({ ...resumeArgs, fixFirst: [docsFinding] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.equal(writtenRecord(run).stages.fix, modelAndEffort(run.result.routing, 'mechanical'))
})

const sharingOneLocation = (count) => Array.from({ length: count }, (_, n) => ({ ...finding('a.py:5', `defect ${n}`), kind: 'docs' }))
const revised = (blocking) => ({ verdict: 'REVISE', blocking, followups: [] })
for (const [name, rounds, counted] of [
  ['distinct findings that share one location each count', [sharingOneLocation(30)], 30],
  ['a finding that comes back in a later round counts once', [sharingOneLocation(1), sharingOneLocation(1)], 1],
  ['a count stops at the 999 aco reads', [sharingOneLocation(1001)], 999],
]) {
  test(`lane-record: ${name}`, async () => {
    const answers = { 'fix-1': { ...resumeFix, regression: [] }, 'fix-2': secondFix, 'fix-3': secondFix, 'e2e-0': PASS, 'ci-0': greenCi(secondFix.head) }
    rounds.forEach((blocking, index) => { answers[`r${index + 1}-review`] = revised(blocking) })
    answers[`r${rounds.length + 1}-review`] = APPROVE
    const run = await runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, answers)
    assert.equal(storedLane(run).blocking.review, counted)
  })
}

test('lane-record: a stand-in review counts as the gate in the record', async () => {
  const run = await runLane({ ...resumeArgs, risk: 'material', productionPaths: ['src/'], routing: { gate: { model: 'opus', effort: 'high' } } }, { ...reachesTheEnd, 'r0-review': APPROVE, 'r0-gate': APPROVE })
  const record = writtenRecord(run)
  assert.deepEqual(record.verdicts.map(verdict => verdict.stage), ['review', 'gate'])
  assert.notEqual(record.stages.gate, 'none')
})

// Misses follow HEAD.md's Misses rule: a gate, CI or test finding raised after a review approved the range, with the exclusions of the writer.
const ciRed = (...failing) => ({ head: resumeTip, green: false, failing })
const lintFinding = { ...finding('src/x.py:3', 'the import order is wrong'), kind: 'defect', rule: 'CI check lint', deterministic: true }
const afterApproval = { ...reachesToCi, 'r2-review': APPROVE, 'e2e-1': PASS, 'ci-1': greenCi(resumeFixedTip) }
const recordOfCiRound = async (failing, fixer) => writtenRecord(await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...afterApproval, 'ci-0': ciRed(...failing), 'fix-2': { ...resumeFix, ...fixer } }))

test('lane-record: a CI finding after an approving review is a miss and the review stage has none', async () => {
  const record = await recordOfCiRound([defectWithoutDraft], { regression: [{ finding: 1, test: 't.py::test_rule', before: 'failed', after: 'passed' }] })
  assert.deepEqual([record.blocking.ci, record.misses.ci, record.misses.review], [1, 1, 0])
})

test('lane-record: a deterministic CI finding whose fixer reports no behaviour change is no miss', async () => {
  const record = await recordOfCiRound([lintFinding], { noBehaviourChange: [1] })
  assert.deepEqual([record.blocking.ci, record.misses.ci], [1, 0])
})

test('lane-record: a deterministic CI finding without a fixer report of no behaviour change stays a miss', async () => {
  const record = await recordOfCiRound([lintFinding], {})
  assert.deepEqual([record.blocking.ci, record.misses.ci], [1, 1])
})

test('lane-record: a CI finding the reader did not mark deterministic stays a miss though the fixer reports no behaviour change', async () => {
  const record = await recordOfCiRound([{ ...lintFinding, deterministic: false }], { noBehaviourChange: [1] })
  assert.deepEqual([record.blocking.ci, record.misses.ci], [1, 1])
})

test('lane-record: a test finding after an approving review is a miss', async () => {
  const failed = { verdict: 'FAIL', blocking: [defectWithoutDraft], followups: [] }
  const run = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...afterApproval, 'e2e-0': failed, 'fix-2': { ...resumeFix, regression: [{ finding: 1, test: 't.py::test_rule', before: 'failed', after: 'passed' }] } })
  const record = writtenRecord(run)
  assert.deepEqual([record.blocking.test, record.misses.test], [1, 1])
})

const materialMissLane = { ...resumeArgs, risk: 'material', productionPaths: ['src/'], routing: { gate: { model: 'opus', effort: 'high' } }, foldIn: [tidy] }
const fixProof = { regression: [{ finding: 1, test: 't.py::test_rule', before: 'failed', after: 'passed' }] }

test('lane-record: a finding only the gate raised in the round of the approving review is no miss, one it raises in a later round is', async () => {
  const sameRound = writtenRecord(await runLane(materialMissLane, { 'fix-1': resumeFix, 'r1-review': APPROVE, 'r1-gate': gateRaises, 'fix-2': { ...secondFix, ...fixProof }, 'r2-gate': APPROVE }))
  assert.deepEqual([sameRound.blocking.gate, sameRound.misses.gate], [1, 0])
  const laterRound = writtenRecord(await runLane(materialMissLane, { 'fix-1': resumeFix, 'r1-review': APPROVE, 'r1-gate': gateRaises, 'fix-2': { ...secondFix, ...fixProof }, 'r2-gate': { ...gateRaises, blocking: [{ ...defectWithoutDraft, where: 't.py:9' }] } }))
  assert.deepEqual([laterRound.blocking.gate, laterRound.misses.gate], [2, 1])
  const ciFixRound = { ...resumeFix, files: ['src/x.py'], ...fixProof }
  const secondApprovingRound = writtenRecord(await runLane(materialMissLane, { ...reachesToCi, 'r1-review': APPROVE, 'r1-gate': APPROVE, 'e2e-0': PASS, 'ci-0': ciRed({ ...defectWithoutDraft, where: 'ci.py:1' }), 'fix-2': ciFixRound, 'r2-review': APPROVE, 'r2-gate': { ...gateRaises, blocking: [{ ...defectWithoutDraft, where: 't.py:9' }] }, 'fix-3': { ...secondFix, ...fixProof }, 'r3-gate': APPROVE, 'e2e-1': PASS, 'ci-1': greenCi(secondFix.head) }))
  assert.deepEqual([secondApprovingRound.blocking.gate, secondApprovingRound.misses.gate], [1, 0])
})

test('lane-record: a later review round is the same stage, so its finding is no miss', async () => {
  const record = writtenRecord(await runLane({ ...resumeArgs, foldIn: [tidy] }, { 'fix-1': resumeFix, 'r1-review': gateRaises, 'fix-2': { ...resumeFix, ...fixProof } }))
  assert.deepEqual([record.blocking.review, record.misses.review], [1, 0])
})

test('lane-record: a round that fixes only the fold-ins the gate raised counts as a gate fix round, and one with no stage keeps the round where it counted', async () => {
  const gateFollowup = { ...tidy, stage: 'gate' }
  const staged = writtenRecord(await runLane({ ...resumeArgs, foldIn: [gateFollowup] }, reachesToCi))
  assert.deepEqual(staged.fix_rounds, { review: 0, gate: 1, ci: 0, test: 0 })
  const unstaged = writtenRecord(await runLane({ ...resumeArgs, foldIn: [tidy] }, reachesToCi))
  assert.deepEqual(unstaged.fix_rounds, { review: 0, gate: 0, ci: 0, test: 1 })
})

test('lane-record: a fold-in naming no known stage is refused at input', async () => {
  const { result } = await runLane({ ...resumeArgs, foldIn: [{ ...tidy, stage: 'build' }] })
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.match(result.reason, /foldIn\[0\] has the stage "build"/)
})

for (const [name, args, answers, options, expected] of [
  ['failed', resumeArgs, { 'scope-resume': { brief_error: 'aco: no such item' } }, {}, ['failed', 'scope']],
  ['escalated', resumeArgs, { 'r0-review': { verdict: 'architectural', blocking: [], followups: [] } }, {}, ['escalated', 'review']],
  ['awaiting-head', resumeArgs, { 'scope-resume': { network_stdout: JSON.stringify({ reason: 'unreachable' }), network_error: 'aco: forge unreachable', network_fails: 'always' } }, noWait, ['awaiting-head', 'scope']],
]) {
  test(`lane-record: a lane that ends ${name} writes a record and names it in the result`, async () => {
    const run = await runLane(args, answers, options)
    assert.deepEqual([run.result.status, run.result.stage], expected)
    assert.equal(run.result.record, recordFile)
    assert.equal(JSON.parse(run.writtenRecords[0]).version, 1)
  })
}

test('lane-record: a run refused at input has no lane state and writes no record', async () => {
  const run = await runLane({ ...resumeArgs, deltaFrom: 'not a sha' })
  assert.equal(run.result.stage, 'input')
  assert.equal(run.result.record, undefined)
  assert.deepEqual(run.writtenRecords, [])
})

test('lane-record: a record that aco lane-record check refuses leaves the lane awaiting-head at record with the refusal quoted and no record to pass', async () => {
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, 'record-1': refusedRecord, 'record-2': refusedRecord })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, /exited 2: lane record .* is invalid: version 2 is unknown/)
  assert.equal(result.record, undefined)
  assert.match(result.recordProblem, /version 2 is unknown/)
})

// The cut brief differs from the one the script wrote when the transcript's text was changed after the script built it.
const TRANSCRIPT = '"$HOME"/.claude/projects/p/s/subagents/workflows/w/agent-courier.jsonl'

test('lane-record: a brief whose CRC32 differs from the record stops at the comparison, before aco lane-record check runs', async () => {
  const differing = { ...refusedRecord, record_command: (command) => `sed -i 's/version/versioN/g' ${TRANSCRIPT} && ${command}` }
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, 'record-1': differing, 'record-2': differing })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.recordProblem, /brief file differs from the brief the script wrote/)
  assert.doesNotMatch(result.recordProblem, /invalid/)
})

test('lane-record: the record courier types no Python source', async () => {
  const { agentCalls } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.doesNotMatch(agentCalls['record-1'].prompt, /python3 -c/)
})

const retypedRecordPath = (command) => command.replaceAll('lane-record.json', 'lane-record-retyped.json')

test('lane-record: the one reread recovers after a single courier retyped its cut', async () => {
  const { result, agentCalls } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, 'record-1': { record_command: retypedRecordPath }, 'record-1-reread': {} })
  assert.ok(agentCalls['record-1-reread'])
  assert.equal(result.status, 'ready-to-land')
  assert.equal(result.record, recordFile)
  assert.equal(result.recordProblem, undefined)
})

test('lane-record: a record file path the courier retyped is refused before any command runs, so aco lane-record check never sees it', async () => {
  const retyped = { ...refusedRecord, record_command: retypedRecordPath }
  const { result, laneRecordCalls } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, 'record-1': retyped, 'record-2': retyped })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.recordProblem, /the arguments are not those the lane built/)
  assert.equal(laneRecordCalls.some(call => call[1] === 'check'), false)
})

test('lane-record: the relayed line of the record step carries no stdout and no exit code 0 of aco lane-record check', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-record-line-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const printedLine = path.join(directory, 'line')
  const teeing = { record_command: (command) => `${command} | tee ${printedLine}` }
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE, 'record-1': teeing })
  assert.equal(result.record, recordFile)
  const relayed = JSON.parse(fs.readFileSync(printedLine, 'utf8')).v
  assert.equal(relayed.check, undefined)
})
