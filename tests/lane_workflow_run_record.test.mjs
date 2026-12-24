// Each run stores its record on the claim as segments through aco lane-record begin and add: the first begins right after the run's input checks, each segment is added at a proven point or at the run's end, and the next begins right before its first stage.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { laneRecord } from '../plugins/atelier/lane/record.js'
import { acoAnswer, runLane, goOnLine, copiedWith, withoutEmpty, resultProbed, resumedLane, built, resumeArgs, resumeTip, tidy, reachesTheEnd, APPROVE, satisfied, unchangedFix, PASS, greenCi, noWait, resumeFix, roundTip, roundRed, reviewedRoundFix, roundReviews, heldTester, mergeOnlyFix, mergedOnlyTip, conflictsWithMain, defectWithoutDraft, storedLane, builtLane, gateRaises, docsFinding, olderTip, storedOwnRun, resumeFixedTip, driveCi, ciAnswer, check, required, redJob } from './lane_workflow_harness.mjs'

const worktreeHead = 'ab'.repeat(20)
const FULL_SHA = /^[0-9a-f]{40}$/
const RUN_ID = /^[0-9a-f]{32}$/
const readyAnswers = { ...reachesTheEnd, 'r0-review': APPROVE }
const materialArgs = { ...resumeArgs, risk: 'material', productionPaths: ['src/'], routing: { gate: { model: 'opus', effort: 'high' } } }
const withFixer = { 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, ...reachesTheEnd }

// The value of an option in the arguments of one aco lane-record call, or the values up to the next option.
const optionValues = (call, option) => {
  const from = call.indexOf(option)
  if (from < 0) return undefined
  const rest = call.slice(from + 1)
  const end = rest.findIndex(word => word.startsWith('--'))
  return end < 0 ? rest : rest.slice(0, end)
}
const callOf = (calls, verb) => calls.find(call => call[1] === verb)
const callsOf = (calls, verb) => calls.filter(call => call[1] === verb)
// The record as one unsplit run states it, read through the lane's own record function over the run's whole history, with the fixers and fix rounds the segment part counted.
const unsplitOf = ({ result }) => laneRecord({ routing: result.routing, history: result.history, fixRole: result.probe.fixRolesRun.at(-1) ?? null, fixRounds: result.probe.fixRoundsByStage, risk: 'normal', earlier: { follows: true, approved: [] } })
const probed = resultProbed('segment', ['fixRolesRun', 'fixRoundsByStage'])

// The stages every stored run of a lane run names, in the order the runs were added.
const ranOfRuns = (calls) => callsOf(calls, 'add').flatMap(add => optionValues(add, '--ran'))

test('run-record: a build run begins right after the branch check, with no start tip, and its add repeats the run id', async () => {
  const { laneRecordCalls, agentCalls } = await runLane(builtLane, { build: built, 'r0-review': APPROVE })
  const begin = callOf(laneRecordCalls, 'begin')
  assert.deepEqual(begin.slice(0, 3), ['lane-record', 'begin', '1'])
  assert.match(optionValues(begin, '--run')[0], RUN_ID)
  assert.equal(optionValues(begin, '--start-tip'), undefined)
  assert.deepEqual(Object.keys(agentCalls).slice(0, 3), ['branch', 'begin', 'build'])
  assert.deepEqual(optionValues(callOf(laneRecordCalls, 'add'), '--run'), optionValues(begin, '--run'))
})

test('run-record: a build run stopped at its builder adds --ran build alone, with the worktree head as its end tip', async () => {
  const { result, laneRecordCalls } = await runLane(builtLane, { build: { blocked: true, blockedReason: 'the brief is contradictory' }, add: { head: worktreeHead } })
  assert.deepEqual([result.status, result.stage], ['escalated', 'build'])
  const add = callOf(laneRecordCalls, 'add')
  assert.deepEqual(optionValues(add, '--ran'), ['build'])
  assert.deepEqual(optionValues(add, '--end-tip'), [worktreeHead])
  assert.equal(add[3], '/s/lane-record.json')
})

test('run-record: a run started with pr and tip begins after its sync and its scope check with the synced head as start tip', async () => {
  const { laneRecordCalls, agentCalls } = await runLane(resumeArgs, readyAnswers)
  assert.deepEqual(optionValues(callOf(laneRecordCalls, 'begin'), '--start-tip'), [resumeTip])
  assert.deepEqual(Object.keys(agentCalls).slice(0, 4), ['branch', 'sync', 'scope-resume', 'begin'])
})

test('run-record: a run that starts at a fixer begins right after its sync, before the fixer', async () => {
  const { laneRecordCalls, agentCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, withFixer)
  assert.deepEqual(optionValues(callOf(laneRecordCalls, 'begin'), '--start-tip'), [resumeTip])
  assert.deepEqual(Object.keys(agentCalls).slice(0, 4), ['branch', 'sync', 'begin', 'fix-1'])
})

test('run-record: a run that starts at a fixer and stops at the scope check after its fix is begun and adds --ran fix alone', async () => {
  const { result, laneRecordCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...withFixer, 'scope-1': { brief_error: 'aco: no such item' } })
  assert.equal(result.stage, 'scope')
  assert.deepEqual(laneRecordCalls.map(call => call[1]), ['begin', 'add'])
  assert.deepEqual(optionValues(callOf(laneRecordCalls, 'add'), '--ran'), ['fix'])
})

test('run-record: a short tip reaches aco as the 40 digits git resolves', async () => {
  const shortTip = 'abcdef0'
  const { laneRecordCalls } = await runLane({ ...resumeArgs, tip: shortTip }, { ...readyAnswers, 'r0-review': { ...APPROVE } })
  const [startTip] = optionValues(callOf(laneRecordCalls, 'begin'), '--start-tip')
  const [endTip] = optionValues(callOf(laneRecordCalls, 'add'), '--end-tip')
  assert.match(startTip, FULL_SHA)
  assert.match(endTip, FULL_SHA)
  assert.ok(startTip.startsWith(shortTip))
})

const abandonLine = 'to abandon the lane instead, run `aco release 1 --abandoned REASON`'

for (const [name, answers] of [
  ['the sync relay line is unreadable', { sync: { printed: 'not a relay line' } }],
  ['the sync finds the tip without origin/main', { sync: { main_code: 1, merge_tree_code: 2 } }],
  ['the sync git command fails', { sync: { head_code: 128 } }],
]) {
  test(`run-record: a run that ends at sync because ${name} is never begun and its abandon action is the release command alone`, async () => {
    const { result, laneRecordCalls } = await runLane(resumeArgs, answers)
    assert.equal(result.stage, 'sync')
    assert.deepEqual(laneRecordCalls, [])
    assert.ok(result.requiredHeadActions.includes(abandonLine))
  })
}

for (const [name, args, answers, expected] of [
  ['a review and the e2e test', resumeArgs, readyAnswers, ['review', 'test']],
  ['a fixer', { ...resumeArgs, foldIn: [tidy] }, withFixer, ['review', 'fix', 'test']],
  ['a gate review', materialArgs, { ...readyAnswers, 'r0-gate': APPROVE }, ['review', 'test', 'gate']],
  ['a builder', builtLane, { build: built, 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }, ['build', 'review', 'test']],
]) {
  test(`run-record: a begun run with ${name} names the stages it started and no stage whose slot in the record is none`, async () => {
    const run = await runLane(args, answers)
    assert.equal(run.result.status, 'ready-to-land')
    const ran = ranOfRuns(run.laneRecordCalls)
    assert.deepEqual([...ran].sort(), [...expected].sort())
    const records = run.writtenRecords.slice(0, callsOf(run.laneRecordCalls, 'add').length).map(record => JSON.parse(record))
    records.forEach((record, index) => assert.deepEqual(optionValues(callsOf(run.laneRecordCalls, 'add')[index], '--ran').filter(stage => record.stages[stage] === 'none'), []))
    assert.deepEqual(['build', 'review', 'fix', 'test', 'gate'].filter(stage => records.some(record => record.stages[stage] !== 'none')), expected)
  })
}

// The role whose model each stage of one stored segment names, or none; land always names the landing choice.
for (const [name, args, answers, segment, roles] of [
  ['a build that stops before its review stores review none', builtLane, { build: { blocked: true }, add: { head: worktreeHead } }, 0, { build: 'build', review: 'none' }],
  ['a run that starts at a tip and has no builder stores build none', resumeArgs, readyAnswers, 0, { build: 'none' }],
  ['a segment that ran only the tester and CI stores none for build, fix, review and gate', resumeArgs, readyAnswers, 1, { build: 'none', fix: 'none', review: 'none', test: 'test', gate: 'none', land: 'mechanical' }],
  ['a segment that ran the review keeps its model', resumeArgs, readyAnswers, 0, { review: 'review' }],
  ['a re-check that only the gate runs stores review none', materialArgs, { ...reachesTheEnd, 'r0-review': APPROVE, 'r0-gate': gateRaises, 'fix-1': resumeFix, 'r1-gate': APPROVE }, 1, { review: 'none', gate: 'gate' }],
]) {
  test(`run-record: ${name}`, async () => {
    const run = await runLane(args, answers)
    const { stages } = JSON.parse(run.writtenRecords[segment])
    const choice = (role) => role === 'none' ? role : `${run.result.routing[role].model}/${run.result.routing[role].effort}`
    assert.deepEqual(Object.fromEntries(Object.keys(roles).map(stage => [stage, stages[stage]])), Object.fromEntries(Object.entries(roles).map(([stage, role]) => [stage, choice(role)])))
  })
}

test('run-record: a pr and tip run that ends at the scope check is never begun and its abandon action is the release command alone', async () => {
  const { result, laneRecordCalls } = await runLane(resumeArgs, { 'scope-resume': { brief_error: 'aco: no such item' } })
  assert.equal(result.stage, 'scope')
  assert.deepEqual(laneRecordCalls, [])
  assert.ok(result.requiredHeadActions.includes(abandonLine))
})

test('run-record: a build run that ends at the scope check adds --ran build', async () => {
  const { result, laneRecordCalls } = await runLane(builtLane, { build: built, 'scope-0': { brief_error: 'aco: no such item' }, add: { head: worktreeHead } })
  assert.equal(result.stage, 'scope')
  assert.deepEqual(laneRecordCalls.map(call => call[1]), ['begin', 'add'])
  assert.deepEqual(optionValues(callOf(laneRecordCalls, 'add'), '--ran'), ['build'])
})

test('run-record: a refused begin ends the run awaiting-head at record with aco\'s refusal and starts no agent after its input checks', async () => {
  const refusal = 'run r was added already; it cannot be begun again'
  const { result, launchedAgents, laneRecordCalls } = await runLane(resumeArgs, { begin: { begin_error: refusal } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.ok(result.reason.includes(refusal))
  assert.deepEqual(launchedAgents, ['sync', 'scope-resume'])
  assert.deepEqual(laneRecordCalls.map(call => call[1]), ['begin'])
  assert.ok(result.requiredHeadActions.includes(abandonLine), result.requiredHeadActions.join('\n'))
})

// A session that does not hold the claim, as aco's refusal of a begin and of an add names it, with the two session ids of the incident at the length the relay keeps.
const holderRefusal = (verb) => `only the holder may ${verb} #1 (holder='Claude d8b1643a-5c1f-4f0e-9a52-3d7a5e0b9c11', this session='Claude 4b325dcf-91a0-4d7b-8e3c-0f6a2b7d1e45'); take the claim over first: aco handover 1 --from 'Claude d8b1643a-5c1f-4f0e-9a52-3d7a5e0b9c11' --reason '<why>'`
// The head's continue line comes right before the abandon line.
const continuesBeforeAbandoning = (result) => {
  assert.match(result.requiredHeadActions.at(-2), goOnLine)
  assert.match(result.requiredHeadActions.at(-1), /^to abandon the lane instead/)
}

for (const [name, args, resume, answers = {}] of [
  ['a pr and tip run', resumeArgs, { pr: 1, tip: resumeTip }],
  ['a run with deltaFrom', { ...resumeArgs, deltaFrom: olderTip, answers: 'earlier findings' }, { pr: 1, tip: resumeTip, deltaFrom: olderTip, answers: 'earlier findings' }],
  ['a run that starts at a fixer', { ...resumeArgs, fixFirst: [defectWithoutDraft], deltaFrom: olderTip }, { pr: 1, tip: resumeTip, fixFirst: [defectWithoutDraft], deltaFrom: olderTip }],
  ['a build run', builtLane, { build: 'b' }],
]) {
  test(`run-record: a begin refused for a foreign holder on ${name} carries aco's refusal unchanged and the same run again`, async () => {
    const { result } = await runLane(args, { ...answers, begin: { begin_error: holderRefusal('begin a run of') } })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
    assert.ok(result.reason.includes(holderRefusal('begin a run of')), result.reason)
    assert.deepEqual(result.resume, resume)
    continuesBeforeAbandoning(result)
  })
}

// aco's answers to a begin that the relay command did not finish (exit 124 after aco began the run) and that a concurrent write refused.
const timedOut = { begin_error: 'timed out: aco', refusal_code: 124 }
const concurrentWrite = { begin_error: 'the stored runs of #1 were written since this command read them; run the same command again', refusal_code: 2, refusal_reason: 'runs_changed' }
const alreadyBegun = { begin_answer: acoAnswer('already_begun', 'r') }

for (const [name, first, retry] of [
  ['a timeout whose retry answers already_begun', timedOut, alreadyBegun],
  ['a concurrent write whose retry begins', concurrentWrite, {}],
]) {
  test(`run-record: a begin that met ${name} is retried once in the same run and the run goes on with its stored runs`, async () => {
    const { result, launchedAgents, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, begin: first, 'begin-retry': retry })
    assert.equal(result.status, 'ready-to-land')
    assert.ok(launchedAgents.includes('r0-review'))
    const begins = callsOf(laneRecordCalls, 'begin')
    assert.deepEqual(begins[1], begins[0])
    assert.equal(result.missesGap, undefined)
    assert.deepEqual(Object.keys(result.storedRuns), ['follows', 'approved'])
  })
}

test('run-record: a begin that timed out twice ends the run awaiting-head at record and names both attempts', async () => {
  const { result, laneRecordCalls } = await runLane(resumeArgs, { begin: timedOut, 'begin-retry': timedOut })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, /first attempt: .*exited 124: timed out: aco.*retry: .*exited 124: timed out: aco/)
  assert.equal(callsOf(laneRecordCalls, 'begin').length, 2)
})

test('run-record: a begin whose retry ends without a result ends the run awaiting-head at record and names both attempts', async () => {
  const { result } = await runLane(resumeArgs, { begin: timedOut, 'begin-retry': null })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, /first attempt: .*exited 124.*retry: the begin step ended without a result/)
})

test('run-record: a begin refused for a foreign holder is not retried', async () => {
  const { laneRecordCalls } = await runLane(resumeArgs, { begin: { begin_error: holderRefusal('begin a run of') } })
  assert.equal(callsOf(laneRecordCalls, 'begin').length, 1)
})

test('run-record: a begin whose relay line fails although aco began resumes with the head\'s own tip, not the tip the sync moved', async () => {
  const syncedTip = 'd0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0'
  const { result } = await runLane(resumeArgs, { sync: { head: syncedTip, parents: [olderTip] }, begin: { printed: 'not a relay line' } })
  assert.deepEqual([result.tip, result.resume], [syncedTip, { pr: 1, tip: resumeTip }])
})

const delta = { deltaFrom: olderTip, answers: 'earlier findings' }
for (const [name, args, answers, resume] of [
  ['the tester', { ...resumeArgs, ...delta }, { ...readyAnswers, begin: { later_begin_error: 'aco: refused' } }, { pr: 1, tip: resumeTip }],
  ['the fixer of a gate REVISE beside an approving review', { ...resumeArgs, ...delta, risk: 'material' }, { 'r0-review': APPROVE, 'r0-gate': { ...gateRaises, codexExit: 0 }, begin: { later_begin_error: 'aco: refused' } }, { pr: 1, tip: resumeTip, fixFirst: [defectWithoutDraft] }],
]) {
  test(`run-record: a begin refused at a later segment before ${name} resumes at pr and tip with the batch it was about to fix and no deltaFrom`, async () => {
    const { result } = await runLane(args, answers)
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
    assert.match(result.reason, /the next stored run of this lane run/)
    assert.deepEqual(result.resume, resume)
  })
}

test('run-record: an add refused at a proven point ends the run awaiting-head at record before the next stage and offers no landing', async () => {
  const refusal = holderRefusal('add a run to')
  const { result, launchedAgents } = await runLane(resumeArgs, { ...readyAnswers, add: { add_error: refusal } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.ok(result.reason.includes(refusal))
  assert.deepEqual(result.resume, { pr: 1, tip: resumeTip })
  continuesBeforeAbandoning(result)
  assert.ok(!launchedAgents.includes('e2e-0'))
  assert.deepEqual((result.requiredHeadActions ?? []).filter(action => action.includes('landing run')), [])
})

test('run-record: a build run whose add is refused after the lane opened its pull request hands back pr and tip', async () => {
  const { result } = await runLane(builtLane, { ...readyAnswers, build: built, add: { add_error: holderRefusal('add a run to'), adds_before_add_refusal: 1 } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.deepEqual(result.resume, { pr: result.pr, tip: result.tip })
  assert.ok(Number.isInteger(result.pr), 'the lane opened a pull request')
})

test('run-record: a build run that stops at record before its open step names the pull request the branch already has', async () => {
  const { result } = await runLane(builtLane, { ...readyAnswers, build: built, branch: { open_pulls: [3788] }, add: { add_error: holderRefusal('add a run to') } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.deepEqual(result.resume, { pr: 3788, tip: result.tip })
})

test('run-record: a build run whose pull request list cannot be read hands back tip alone', async () => {
  const { result } = await runLane(builtLane, { ...readyAnswers, build: built, branch: { open_pulls: [3788], list_code: 1, list_error: 'HTTP 500' }, add: { add_error: holderRefusal('add a run to') } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.deepEqual(result.resume, { tip: result.tip })
})

test('run-record: a refused add keeps the status and reason the run would have ended with in the reason, and the run adds once', async () => {
  const refusal = 'the stored runs of #1 were written since this command read them'
  const { result, laneRecordCalls } = await runLane(resumeArgs, { 'r0-review': { verdict: 'architectural', blocking: [], followups: [] }, add: { add_error: refusal, refusal_reason: 'runs_changed' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.ok(result.reason.includes(refusal))
  assert.match(result.reason, /escalated.*review.*architectural verdict/)
  assert.equal(laneRecordCalls.filter(call => call[1] === 'add').length, 1)
})

test('run-record: a run whose end tip git cannot resolve ends awaiting-head at record without calling aco add', async () => {
  const { result, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, add: { resolve_code: 128 } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, /Needed a single revision/)
  assert.deepEqual(laneRecordCalls.map(call => call[1]), ['begin'])
})

for (const [name, answer, expected] of [
  ['unreadable line', { printed: 'not a relay line' }, /is not a relay line/],
  ['missing answer', null, /ended without a result/],
]) {
  test(`run-record: a begin whose relay has a ${name} ends the run awaiting-head at record`, async () => {
    const { result } = await runLane(resumeArgs, { begin: answer })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
    assert.match(result.reason, expected)
  })

  test(`run-record: an add whose relay has a ${name} ends the run awaiting-head at record`, async () => {
    const { result } = await runLane(resumeArgs, { ...readyAnswers, add: answer })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
    assert.match(result.reason, expected)
  })
}

// The incident of a begin whose two copies (the first and the re-read) lack every empty entry of the stored-runs view.
test('run-record: a begin whose first copy and re-read lack every null, empty-list and empty-text entry reaches review', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { ...readyAnswers, begin: { edit: withoutEmpty } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.includes('r0-review'))
  assert.deepEqual(launchedAgents.filter(label => label.endsWith('-reread')), [])
})

test('run-record: a begin whose copies lack a non-default key of the stored-runs view fails its CRC and ends the run awaiting-head at record after one re-read', async () => {
  const lackingFollows = copiedWith(({ lane: { follows: _follows, ...lane }, ...values }) => ({ ...values, lane }))
  const { result, launchedAgents } = await runLane(resumeArgs, { ...readyAnswers, begin: { edit: lackingFollows } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, /fails its CRC check/)
  assert.deepEqual(launchedAgents.filter(label => label.endsWith('-reread')), ['begin-reread'])
})

test('run-record: a begin whose first copy adds a default-valued key to the stored-runs view reaches review', async () => {
  const addingLastGate = copiedWith(({ lane, ...values }) => ({ ...values, lane: { ...lane, lastGate: null } }))
  const { result, launchedAgents } = await runLane(resumeArgs, { ...readyAnswers, begin: { edit: addingLastGate } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(launchedAgents.filter(label => label.endsWith('-reread')), [])
})

// A relay agent that ran aco itself and printed its answer instead of the relay line.
const acoSays = (answer) => (prompt) => ({ printed: answer(prompt.match(/'([0-9a-f]{32}(?:-\d+)?)'/)[1]) })

for (const answer of ['begun', 'already_begun']) {
  test(`run-record: a begin whose relay prints aco's bare ${answer} answer reads the stored runs back and goes on`, async () => {
    const { result, launchedAgents, writtenRecords } = await runLane(resumeArgs, { ...readyAnswers, begin: acoSays(runId => acoAnswer(answer, runId)) })
    assert.equal(result.status, 'ready-to-land')
    assert.ok(launchedAgents.includes('r0-review'))
    assert.equal(result.missesGap, undefined)
    assert.equal('misses' in JSON.parse(writtenRecords[0]), true)
  })
}

for (const [name, scenario] of [
  ['exits non-zero', { show_code: 1, show_error: 'aco: boom' }],
  ['prints runs the lane cannot read', { stored_runs: [] }],
  ['prints no relay line', () => ({ printed: 'aco shows nothing' })],
  ['ends without a result', null],
]) {
  test(`run-record: a bare begun answer whose read-back ${name} ends the run awaiting-head at record`, async () => {
    const { result } = await runLane(resumeArgs, { begin: acoSays(runId => acoAnswer('begun', runId)), 'begin-show': scenario })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  })
}

for (const answer of ['added', 'already_added']) {
  test(`run-record: an add whose relay prints aco's bare ${answer} answer goes on to the next stage`, async () => {
    const { result } = await runLane(resumeArgs, { ...readyAnswers, add: acoSays(runId => acoAnswer(answer, runId)) })
    assert.equal(result.status, 'ready-to-land')
  })
}

for (const [name, answer] of [
  ['a refusal', () => 'aco: run r was added already; it cannot be begun again'],
  ['another run id', () => acoAnswer('begun', '0123456789abcdef0123456789abcdef')],
  ['another claim', runId => acoAnswer('begun', runId, 2)],
]) {
  test(`run-record: a begin whose relay prints ${name} ends the run awaiting-head at record`, async () => {
    const { result } = await runLane(resumeArgs, { begin: acoSays(answer) })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  })
}

test('run-record: the landing run action of a stored run says that aco land lands the runs stored on the claim', async () => {
  const { result } = await runLane(resumeArgs, readyAnswers)
  assert.equal(result.status, 'ready-to-land')
  assert.ok(result.requiredHeadActions.some(action => action.startsWith(`land by starting the landing run: a new run with land true, pr 1 and tip ${resumeTip}`) && action.includes(`which runs \`aco land 1 --head ${resumeTip}\` on the runs stored on the claim, only while the pull request head is still ${resumeTip}`)))
})

test('run-record: the abandon action of a begun run is the release command alone', async () => {
  const { result } = await runLane(builtLane, { build: built, 'scope-0': { brief_error: 'aco: no such item' } })
  assert.ok(result.requiredHeadActions.includes(abandonLine))
})

test('run-record: the check-run action of a CI that cannot be read hands the lane to the landing run', async () => {
  const unreachable = { network_error: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)', network_fails: 'always' }
  const { result } = await runLane(resumeArgs, { ...readyAnswers, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip), 'ci-read-0': unreachable }, noWait)
  const action = result.requiredHeadActions.find(entry => entry.includes('check-runs'))
  assert.ok(action, JSON.stringify(result.requiredHeadActions))
  assert.ok(action.includes(`land true, pr 1 and tip ${resumeTip}`))
})

test('run-record: the minted run id is the one of the branch relay line in the first segment\'s begin and add, and the second segment\'s begin adds its number', async () => {
  const { laneRecordCalls, agentCalls } = await runLane(resumeArgs, { 'r0-review': APPROVE }, { killAt: 'e2e-0' })
  const [runId] = optionValues(callOf(laneRecordCalls, 'begin'), '--run')
  assert.ok(agentCalls.add.prompt.includes(`'${runId}'`))
  assert.ok(agentCalls.begin.prompt.includes(`'${runId}-2'`))
})

// A run killed at the launch of an agent leaves the segments stored before it: each proven point added its segment with the verdict it proved at that tip.
const recordAdded = (run, index) => JSON.parse(run.writtenRecords[index])
const approvalAt = (stage, sha) => ({ stage, verdict: 'approve', sha })

for (const [name, args, answers, killAt, stored] of [
  ['a review approval', resumeArgs, { 'r0-review': APPROVE }, 'e2e-0', [{ ran: ['review'], verdicts: [approvalAt('review', resumeTip)] }]],
  ['a gate approval on a material lane', materialArgs, { 'r0-review': APPROVE, 'r0-gate': APPROVE }, 'e2e-0', [{ ran: ['review', 'gate'], verdicts: [approvalAt('review', resumeTip), approvalAt('gate', resumeTip)] }]],
]) {
  test(`run-record: a run killed after ${name} leaves stored runs that carry it at its tip`, async () => {
    const run = await runLane(args, answers, { killAt })
    assert.equal(run.killed, true)
    const adds = callsOf(run.laneRecordCalls, 'add')
    assert.deepEqual(adds.map(add => optionValues(add, '--ran')), stored.map(segment => segment.ran))
    adds.forEach(add => assert.deepEqual(optionValues(add, '--end-tip'), [resumeTip]))
    stored.forEach((segment, index) => assert.deepEqual(recordAdded(run, index).verdicts, segment.verdicts))
  })
}

test('run-record: a run killed after a proven point leaves a begun run without a record only once its next stage began', async () => {
  const atReview = await runLane(resumeArgs, { 'r0-review': APPROVE }, { killAt: 'r0-review' })
  assert.deepEqual(atReview.laneRecordCalls.map(call => call[1]), ['begin'])
  const atTester = await runLane(resumeArgs, { 'r0-review': APPROVE }, { killAt: 'e2e-0' })
  assert.deepEqual(atTester.laneRecordCalls.map(call => call[1]), ['begin', 'add', 'begin'])
})

// Review approves, the tester fails, a fix goes through a second review, and a second tester passes: three proven points on one run.
const testerFinding = { where: 'flow.py:9', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }
const fixedTip = roundTip(3)
const segmentedAnswers = {
  'r0-review': APPROVE, 'e2e-0': { verdict: 'FAIL', blocking: [testerFinding], followups: [] }, 'ci-0': greenCi(resumeTip),
  'fix-1': { ...resumeFix, head: fixedTip, parents: [resumeTip], files: ['tests/flow.py'], regression: [{ finding: 1, test: 't.py::t', before: 'failed', after: 'passed' }] },
  'r1-review': APPROVE, 'e2e-1': PASS, 'ci-1': greenCi(fixedTip),
}

test('run-record: the stored runs of a segmented lane sum to the totals and the verdicts of one unsplit run', async () => {
  const run = await runLane(resumeArgs, segmentedAnswers, probed)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.equal(callsOf(run.laneRecordCalls, 'add').length, 3)
  const stored = storedLane(run)
  for (const kind of ['fix_rounds', 'blocking', 'misses', 'verdicts']) assert.deepEqual(stored[kind], unsplitOf(run)[kind])
  assert.deepEqual(stored.verdicts.map(verdict => [verdict.stage, verdict.sha]), [['review', resumeTip], ['test', resumeTip], ['review', fixedTip], ['test', fixedTip]])
  assert.deepEqual(stored.misses, { review: 0, gate: 0, ci: 0, test: 1 })
})

// A deterministic CI finding whose fix is proven to change no behaviour is no miss; the same finding raised again after a later review approval has no proof and is one.
const lintRed = (round) => () => ({ head: roundTip(round), green: false, failing: [{ ...defectWithoutDraft, where: 'ci.py:1', deterministic: true, text: `lint fails in run ${round}` }] })
const lintRaisedAgain = {
  ...roundReviews, 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': lintRed(0), 'ci-1': lintRed(1), 'ci-2': greenCi(roundTip(2)),
  'fix-1': { ...reviewedRoundFix(1), noBehaviourChange: [1] }, 'fix-2': { ...reviewedRoundFix(2), parents: [roundTip(1)] },
}

test('run-record: a ci finding proven unchanged in one segment and raised again in a later one leaves its miss in the later record without its blocking finding, and the records sum to the unsplit run', async () => {
  const run = await runLane(resumeArgs, lintRaisedAgain, probed)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  // The two records written after the review-round segments: the ci-0 finding's segment, then the ci-1 finding's.
  const [earlier, later] = [2, 3].map(index => recordAdded(run, index))
  assert.deepEqual([earlier.blocking.ci, earlier.misses.ci], [1, 0])
  assert.deepEqual([later.blocking.ci, later.misses.ci], [0, 1])
  const stored = storedLane(run)
  for (const kind of ['blocking', 'misses']) assert.deepEqual(stored[kind], unsplitOf(run)[kind])
})

test('run-record: each segment of a lane begins at the end tip of the one before and its id derives from the run\'s minted id', async () => {
  const { laneRecordCalls } = await runLane(resumeArgs, segmentedAnswers)
  const begins = callsOf(laneRecordCalls, 'begin')
  const adds = callsOf(laneRecordCalls, 'add')
  assert.deepEqual([begins.length, adds.length], [3, 3])
  const [first] = optionValues(begins[0], '--run')
  assert.match(first, RUN_ID)
  assert.deepEqual(begins.map(begin => optionValues(begin, '--run')[0]), [first, `${first}-2`, `${first}-3`])
  assert.deepEqual(adds.map(add => optionValues(add, '--run')[0]), [first, `${first}-2`, `${first}-3`])
  assert.deepEqual(begins.map(begin => optionValues(begin, '--start-tip')?.[0]), [resumeTip, resumeTip, fixedTip])
  assert.deepEqual(adds.map(add => optionValues(add, '--end-tip')[0]), [resumeTip, fixedTip, fixedTip])
  assert.deepEqual(adds.map(add => optionValues(add, '--ran')), [['review'], ['review', 'fix', 'test'], ['test']])
})

test('run-record: a segment that started no stage since the last proven point stores nothing and begins no next segment at the run\'s end', async () => {
  const { laneRecordCalls, result } = await runLane(resumeArgs, { ...readyAnswers, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  assert.equal(result.status, 'ready-to-land')
  assert.deepEqual(laneRecordCalls.map(call => call[1]), ['begin', 'add', 'begin', 'add'])
  assert.equal(result.record, '/s/lane-record.json')
})

test('run-record: a run killed after a proven point while the tester runs leaves a begun run that counts the tester\'s stage once it answers', async () => {
  const tester = heldTester()
  const answers = { 'r0-review': APPROVE, 'e2e-0': tester.answer, 'ci-0': roundRed(0), 'fix-1': reviewedRoundFix(1), 'r1-review': APPROVE }
  const run = await runLane(resumeArgs, answers, { killAt: 'ci-1' })
  assert.equal(run.killed, true)
  assert.deepEqual(run.laneRecordCalls.map(call => call[1]), ['begin', 'add', 'begin', 'add', 'begin'])
  assert.deepEqual(callsOf(run.laneRecordCalls, 'add').map(add => optionValues(add, '--ran')), [['review'], ['review', 'fix']])
})

test('run-record: the tester\'s findings and the CI findings that come after a proven point reach the stored runs when the run ends without another stage', async () => {
  const tester = heldTester()
  const late = { where: 'flow.py:9', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }
  const answers = { ...roundReviews, 'r0-review': APPROVE, 'e2e-0': tester.answer, 'ci-0': roundRed(0), 'ci-1': roundRed(1, () => tester.resolve({ verdict: 'FAIL', blocking: [late], followups: [] })), 'fix-1': reviewedRoundFix(1) }
  const run = await runLane({ ...resumeArgs, budgets: { ci: 1 } }, answers, probed)
  assert.equal(run.result.status, 'ci-red', run.result.reason)
  const stored = storedLane(run)
  assert.deepEqual(stored.blocking, { review: 0, gate: 0, ci: 2, test: 1 })
  for (const kind of ['fix_rounds', 'blocking', 'misses', 'verdicts']) assert.deepEqual(stored[kind], unsplitOf(run)[kind])
})

test('run-record: a finding that comes back after a proven point counts once in the stored runs, as in one unsplit run', async () => {
  const secondTip = roundTip(4)
  const answers = {
    ...segmentedAnswers, 'e2e-1': { verdict: 'FAIL', blocking: [{ ...testerFinding, text: 'the flow still loses data' }], followups: [] },
    'fix-2': { ...resumeFix, head: secondTip, parents: [fixedTip], files: ['tests/flow.py'], regression: [{ finding: 1, test: 't.py::t', before: 'failed', after: 'passed' }] },
    'r2-review': APPROVE, 'e2e-2': PASS, 'ci-1': greenCi(fixedTip), 'ci-2': greenCi(secondTip),
  }
  const run = await runLane(resumeArgs, answers, probed)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.equal(storedLane(run).blocking.test, 1)
  for (const kind of ['fix_rounds', 'blocking', 'misses', 'verdicts']) assert.deepEqual(storedLane(run)[kind], unsplitOf(run)[kind])
})

test('run-record: a fixer that answers in the pull request body at an unchanged tip lets the re-check approval be stored', async () => {
  const answers = { 'r0-review': { verdict: 'REVISE', blocking: [docsFinding], followups: [] }, 'fix-1': { ...unchangedFix, outside: [{ finding: 1, where: 'PR body' }] }, ...reachesTheEnd }
  const run = await runLane(resumeArgs, answers)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.ok(callsOf(run.laneRecordCalls, 'add').length > 0)
  assert.deepEqual(storedLane(run).verdicts.filter(verdict => verdict.stage === 'review').at(-1), approvalAt('review', resumeTip))
})

test('run-record: a review approval beside a gate revision on a material lane is stored before the fixer starts', async () => {
  const answers = { 'r0-review': APPROVE, 'r0-gate': gateRaises }
  const run = await runLane(materialArgs, answers, { killAt: 'fix-1' })
  assert.equal(run.killed, true)
  assert.deepEqual(run.laneRecordCalls.map(call => call[1]), ['begin', 'add', 'begin'])
  assert.deepEqual(recordAdded(run, 0).verdicts, [approvalAt('review', resumeTip), { stage: 'gate', verdict: 'revise', sha: resumeTip }])
})

test('run-record: a review revision beside a gate approval on a material lane is not stored before the fixer starts, so a killed run lands on no approval of the revised tip', async () => {
  const answers = { 'r0-review': gateRaises, 'r0-gate': APPROVE }
  const run = await runLane(materialArgs, answers, { killAt: 'fix-1' })
  assert.equal(run.killed, true)
  assert.deepEqual(run.laneRecordCalls.map(call => call[1]), ['begin'])
  assert.deepEqual(run.writtenRecords, [])
})

test('run-record: a review revision beside a gate approval on a material lane stores no approval of the revised tip when the review budget ends the run before a fixer', async () => {
  const answers = { 'r0-review': gateRaises, 'r0-gate': APPROVE }
  const run = await runLane({ ...materialArgs, budgets: { review: 0 } }, answers)
  assert.equal(run.result.status, 'unresolved', run.result.reason)
  assert.deepEqual(run.laneRecordCalls.map(call => call[1]), ['begin'])
})

for (const [name, budget, answers, storedRan] of [
  ['the tester\'s pass', 0, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': roundRed(0) }, ['review', 'test']],
  ['a reviewed fix', 1, { ...roundReviews, 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': roundRed(0), 'ci-1': roundRed(1), 'fix-1': reviewedRoundFix(1) }, ['review', 'test', 'review', 'fix']],
]) {
  test(`run-record: a CI finding read after ${name}, when the run then ends without a fixer, stores no stage that did not run and begins no run for it`, async () => {
    const run = await runLane({ ...resumeArgs, budgets: { ci: budget } }, answers, probed)
    assert.equal(run.result.status, 'ci-red', run.result.reason)
    assert.deepEqual(ranOfRuns(run.laneRecordCalls), storedRan)
    assert.equal(callsOf(run.laneRecordCalls, 'begin').length, callsOf(run.laneRecordCalls, 'add').length)
    assert.notEqual(run.laneRecordCalls.at(-1)[1], 'begin')
  })
}

test('run-record: a review that answers APPROVE with a blocking finding is stored as a revision of its tip when the fixer stops without a commit', async () => {
  const answers = { 'r0-review': { verdict: 'APPROVE', blocking: [defectWithoutDraft], followups: [] }, 'fix-1': { ...resumeFix, printed: '', blocked: true, blockedReason: 'out of turns' } }
  const run = await runLane(resumeArgs, answers)
  assert.equal(run.result.status, 'escalated', run.result.reason)
  assert.deepEqual(run.writtenRecords.map(written => JSON.parse(written).verdicts), [[{ stage: 'review', verdict: 'revise', sha: resumeTip }]])
  assert.deepEqual(run.laneRecordCalls.map(call => call[1]), ['begin', 'add'])
})

test('run-record: a record aco refuses at the tester\'s proven point ends the run awaiting-head at record with the refusal quoted', async () => {
  const refusal = 'lane record is invalid: version 2 is unknown'
  const { result } = await runLane(resumeArgs, { ...readyAnswers, add: { add_error: refusal, adds_before_add_refusal: 1 } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.ok(result.reason.includes(`aco lane-record add exited 2: ${refusal}`), result.reason)
})

test('run-record: a ready-to-land run whose last proven point was stored runs no further add relay and names the stored record', async () => {
  const { result, laneRecordCalls, writtenRecords } = await runLane(resumeArgs, readyAnswers)
  assert.equal(result.status, 'ready-to-land')
  assert.equal(callsOf(laneRecordCalls, 'add').length, 2)
  assert.equal(writtenRecords.length, 2)
  assert.equal(result.record, '/s/lane-record.json')
})

for (const [name, args, answers, killAt, ran] of [
  ['a pr and tip run while its tester runs', resumeArgs, { 'r0-review': APPROVE }, 'e2e-0', ['review']],
  ['a build run while its pull request opens', builtLane, { build: built, 'r0-review': APPROVE }, 'open', ['build', 'review']],
]) {
  test(`run-record: the approval of ${name} is stored when the run is killed there`, async () => {
    const run = await runLane(args, answers, { killAt })
    assert.equal(run.killed, true)
    const [add] = callsOf(run.laneRecordCalls, 'add')
    assert.deepEqual(optionValues(add, '--ran'), ran)
    assert.equal(recordAdded(run, 0).verdicts.at(-1).verdict, 'approve')
  })
}

// A fixer that disputes the only CI finding as a flake commits nothing, so the run reaches ready-to-land with the fix stage begun after the tester's point.
const disputedFlake = { head: resumeTip, mergeResolvedLaneConflict: false, files: [], regression: [], blocked: false, disputed: [{ finding: 1, where: 'Node: tests', text: 'Node: tests fails', counterEvidence: 'the same job passes on main' }] }
const flakyCi = ciAnswer([check(required, 'pass'), check('Node: tests', 'fail')], { green: false, failing: redJob('Node: tests', 'Run the node tests').findings, red: [redJob('Node: tests', 'Run the node tests')] })
const flakeRerun = { 'fix-2': disputedFlake, 'ci-1-rerun-1': { link: 'https://github.com/o/n/actions/runs/11/job/99', bucket: 'pass', findings: [] }, 'ci-read-1': { checks: [check(required, 'pass'), check('Node: tests', 'pass')] } }

test('run-record: a ready-to-land run with a begun segment still records and adds it', async () => {
  const run = await driveCi(flakyCi, undefined, undefined, flakeRerun)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.equal(run.result.record, '/s/lane-record.json')
  assert.deepEqual(callsOf(run.laneRecordCalls, 'add').map(add => optionValues(add, '--ran')), [['review', 'fix'], ['test'], ['fix']])
})

// A relay agent that retypes one argument of the printer command: the first call carries the mistyped value, the reread the lane's own.
const withExtraCharacter = (text) => `${text}x`
const retypedArguments = [
  ['the run id', 'begin', (line) => line.match(/\b[0-9a-f]{32}\b/)[0]],
  ['the start sha', 'begin', () => resumeTip],
  ['the worktree', 'begin', () => resumeArgs.worktree],
  ['the record file path', 'add', () => `${resumeArgs.scratch}/lane-record.json`],
]

for (const [what, label, argument] of retypedArguments) {
  test(`run-record: a relay agent that retypes ${what} of the ${label} command ends in the one reread, and no command ran with the mistyped value`, async () => {
    const typed = []
    const typedCommand = (line) => { const mistyped = withExtraCharacter(argument(line)); typed.push(mistyped); return line.replace(argument(line), mistyped) }
    const clean = await runLane(resumeArgs, readyAnswers)
    const { result, agentCalls, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, [label]: { typedCommand } })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.ok(`${label}-reread` in agentCalls, `${label} was read again`)
    assert.deepEqual(laneRecordCalls.map(call => call[1]), clean.laneRecordCalls.map(call => call[1]), 'the mistyped call ran no aco command')
    assert.ok(laneRecordCalls.every(call => !call.join(' ').includes(typed[0])), `no aco lane-record call carries ${typed[0]}`)
  })
}

// The stopped run's entry as aco shows it before the lane begins again: stored, ended at an older tip.
const stoppedRunStored = { 'begin-resume-show': { stored_runs: [{ ...storedOwnRun(), end_tip: olderTip }] } }
const anotherEntryRefusal = 'run eb1c372b9f314755a356a0dcfaf8977f of #1 has another entry stored already'
const entryConflict = { add_error: anotherEntryRefusal, refusal_reason: 'entry_conflict', add_refusals: 1 }

test('run-record: an add refused because the run id holds another entry begins the segment under a new run id and the run goes on', async () => {
  const { result, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, add: entryConflict, ...stoppedRunStored })
  assert.notEqual(result.stage, 'record', result.reason)
  const [refused, stored] = callsOf(laneRecordCalls, 'add')
  const [firstBegin, secondBegin] = callsOf(laneRecordCalls, 'begin')
  assert.equal(optionValues(secondBegin, '--run')[0], `${optionValues(firstBegin, '--run')[0]}-r1`)
  assert.deepEqual(optionValues(secondBegin, '--start-tip'), [olderTip])
  assert.equal(optionValues(stored, '--run')[0], optionValues(secondBegin, '--run')[0])
  assert.deepEqual(optionValues(stored, '--ran'), optionValues(refused, '--ran'))
  assert.equal(stored[3], refused[3])
})

test('run-record: an add refused for an entry conflict stores the file already written, without cutting it again', async () => {
  const { writtenRecords, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, add: entryConflict, ...stoppedRunStored }, { killAt: 'e2e-0' })
  assert.equal(callsOf(laneRecordCalls, 'add').length, 2)
  assert.equal(writtenRecords.length, 1)
})

test('run-record: an add refused for an entry conflict while the newest stored run was begun and never added begins the next segment at that run\'s start tip', async () => {
  const lostRun = { ...storedOwnRun(false), start_tip: olderTip }
  const { result, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, add: entryConflict, 'begin-resume-show': { stored_runs: [lostRun] } })
  assert.notEqual(result.stage, 'record', result.reason)
  const [, secondBegin] = callsOf(laneRecordCalls, 'begin')
  assert.deepEqual(optionValues(secondBegin, '--start-tip'), [olderTip])
  assert.equal(optionValues(callsOf(laneRecordCalls, 'add')[1], '--run')[0], optionValues(secondBegin, '--run')[0])
})

test('run-record: an add refused with the runs_changed reason ends the run awaiting-head at record and says the run needs a resume', async () => {
  const { result } = await runLane(resumeArgs, { ...readyAnswers, add: { add_error: 'the stored runs of #1 were written since this command read them', refusal_reason: 'runs_changed' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.match(result.reason, /needs a resume/)
})

test('run-record: an add refused with another reason is not a resume, whatever its prose says', async () => {
  const { result } = await runLane(resumeArgs, { ...readyAnswers, add: { add_error: 'the stored runs of #1 were written since this command read them', refusal_reason: 'unavailable' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.doesNotMatch(result.reason, /needs a resume/)
})

test('run-record: an add refused with the prose of an entry conflict but another reason does not begin the segment again', async () => {
  const { result, laneRecordCalls } = await runLane(resumeArgs, { ...readyAnswers, add: { add_error: anotherEntryRefusal, refusal_reason: 'unavailable' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.equal(callsOf(laneRecordCalls, 'begin').length, 1)
})

test('run-record: a begin refused with the prose of a concurrent write but another reason is not run again', async () => {
  const { result, laneRecordCalls } = await runLane(resumeArgs, { begin: { ...concurrentWrite, refusal_reason: 'unavailable' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'record'])
  assert.equal(callsOf(laneRecordCalls, 'begin').length, 1)
})

const loudEndings = {
  'the begin under the new run id is refused': { answer: { add: entryConflict, begin: { later_begin_error: 'aco refused the begin' } }, reason: /beginning the segment again under run .* failed/ },
  'the add under the new run id is refused for the same sentence': { answer: { add: { add_error: anotherEntryRefusal, refusal_reason: 'entry_conflict', add_refusals: 2 } }, reason: /has another entry stored already/ },
  'the read of the stored runs after the refusal fails': { answer: { add: entryConflict, 'begin-resume-show': { show_code: 2, show_error: 'aco: boom' } }, reason: /the read of the stored runs failed: aco lane-record show exited 2/ },
  'the read of the stored runs ends without a result': { answer: { add: entryConflict, 'begin-resume-show': null }, reason: /the read of the stored runs ended without a result/ },
  'the read of the stored runs prints no relay line': { answer: { add: entryConflict, 'begin-resume-show': () => ({ printed: 'aco shows nothing' }) }, reason: /the read of the stored runs is not a relay line/ },
}
for (const [name, { answer, reason }] of Object.entries(loudEndings)) {
  test(`run-record: a resume whose record differs stops awaiting-head at record when ${name}`, async () => {
    const { result } = await runLane(resumeArgs, { ...readyAnswers, ...stoppedRunStored, ...answer })
    assert.equal(result.status, 'awaiting-head')
    assert.equal(result.stage, 'record')
    assert.match(result.reason, reason)
  })
}

// The tester's verdict stands beside the review and gate verdicts, with the commit the tester measured.
const testVerdicts = (run) => storedLane(run).verdicts.filter(verdict => verdict.stage === 'test')

for (const [name, answers, expected] of [
  ['a tester that passes stores an approval of its tip', { 'e2e-0': PASS }, [approvalAt('test', resumeTip)]],
  ['a tester that fails stores a revision of the tip it measured, and its re-run on the fix an approval of that one', segmentedAnswers, [{ stage: 'test', verdict: 'revise', sha: resumeTip }, approvalAt('test', fixedTip)]],
  ['a tester that refuses to measure stores no verdict', { 'e2e-0': { ...PASS, verdict: 'failed', refusal: 'the tree was dirty', testedTip: '' } }, []],
  ['a tester that measured another tip stores no verdict', { 'e2e-0': { ...PASS, testedTip: olderTip } }, []],
]) {
  test(`run-record: ${name}`, async () => {
    const run = await runLane(resumeArgs, { ...readyAnswers, 'ci-0': greenCi(resumeTip), ...answers })
    assert.deepEqual(testVerdicts(run), expected)
  })
}

test('run-record: a tester that answers in a later segment than it started in stores its verdict there at the tip it measured, with test in ran', async () => {
  const tester = heldTester()
  const answers = { 'r0-review': APPROVE, 'e2e-0': tester.answer, 'ci-0': roundRed(0), 'fix-1': reviewedRoundFix(1), 'r1-review': () => { tester.resolve(PASS); return APPROVE }, 'ci-1': greenCi(roundTip(1)) }
  const run = await runLane(resumeArgs, answers)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(testVerdicts(run), [approvalAt('test', resumeTip)])
  // The segment the tester started in stored no verdict; a later one holds it, and names test in its --ran.
  const records = run.writtenRecords.map(written => JSON.parse(written))
  assert.ok(records.findIndex(record => record.verdicts.some(verdict => verdict.stage === 'test')) > 1)
})

// The tester's findings are answered by a clean merge of main, which no review judges, so the tester's pass on the merged tip is the newest stored verdict.
const testedUnreviewedTip = { 'r0-review': APPROVE, 'e2e-0': { verdict: 'FAIL', blocking: [conflictsWithMain], followups: [] }, 'ci-0': greenCi(resumeTip), 'fix-1': mergeOnlyFix, 'e2e-1': PASS, 'ci-1': greenCi(mergedOnlyTip) }

test('run-record: a tester pass on a tip no review judged does not make the lane ready to land', async () => {
  const run = await runLane(resumeArgs, testedUnreviewedTip)
  assert.deepEqual(storedLane(run).verdicts.at(-1), approvalAt('test', mergedOnlyTip))
  assert.deepEqual([run.result.status, run.result.stage], ['awaiting-head', 'record'])
  assert.ok(run.result.reason.includes(`the last verdict judged ${resumeTip}`), run.result.reason)
})

test('run-record: a tester pass on a tip no review judged offers no landing by the check runs when CI cannot be read', async () => {
  const unreachable = { network_error: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)', network_fails: 'always' }
  const { result } = await runLane(resumeArgs, { ...testedUnreviewedTip, 'ci-read-1': unreachable }, noWait)
  assert.equal(result.status, 'awaiting-head', result.reason)
  assert.ok(!(result.requiredHeadActions ?? []).some(action => action.includes('check-runs')), JSON.stringify(result.requiredHeadActions))
})

test('run-record: a lane whose newest stored verdict is the tester\'s lands on the reviewed tip', async () => {
  const run = await runLane(resumeArgs, readyAnswers)
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(storedLane(run).verdicts.at(-1), approvalAt('test', resumeTip))
})
