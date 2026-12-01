// The Codex courier of a review round: its brief, start command, schema and the retries after a failed or hung run.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, courierBriefOf, installFake, APPROVE, resumeArgs, olderTip, bodyLane, materialLane, failedAtReview, reviewFinding } from './lane_workflow_harness.mjs'

// Runs the courier's start command as written in a scratch directory with stub gh and codex; the stub codex copies its stdin aside.
async function runStartCommand({ failingProgram, contract = 'c', fileFromBrief = brief => brief }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-review-start-'))
  try {
    const [scratch, worktree, bin] = ['scratch', 'worktree', 'bin'].map(name => fs.mkdirSync(path.join(root, name)) ?? path.join(root, name))
    const failure = (program) => (program === failingProgram ? 'exit 1' : '')
    installFake(bin, 'gh', `#!/bin/sh\n${failure('gh')}\ncase "$1" in issue) printf 'ITEM BODY' ;; pr) printf 'PR BODY' ;; esac\n`)
    installFake(bin, 'codex', `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --output-schema ] && cp "$2" ${root}/codex-schema-at-start; shift; done\ncat > ${root}/codex-stdin\n`)
    const { agentCalls } = await runLane({ ...bodyLane, contract, risk: 'material', scratch, worktree }, { 'r0-review': APPROVE })
    const prompt = agentCalls['r0-gate'].prompt
    const startLine = prompt.split('\n').find(line => line.includes('codex exec')).trim()
    const brief = path.join(scratch, startLine.match(/< (\S+-brief\.md)/)[1].split('/').at(-1))
    const writtenBrief = courierBriefOf(prompt).brief
    fs.writeFileSync(brief, fileFromBrief(writtenBrief))
    const ran = spawnSync('sh', ['-c', startLine], { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
    const marker = fs.readdirSync(scratch).find(name => name.endsWith('.exit'))
    const schemaInLine = startLine.match(/printf %s '(.*?)' > /)[1]
    return { ran, schemaInLine, schemaSeenByCodex: () => fs.existsSync(`${root}/codex-schema-at-start`) && fs.readFileSync(`${root}/codex-schema-at-start`, 'utf8'), stdinOfCodex: () => fs.existsSync(`${root}/codex-stdin`) && fs.readFileSync(`${root}/codex-stdin`, 'utf8'), scratch, marker }
  } finally {
    // the detached codex stub ends on its own; the directory goes after the test reads it
    process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }))
  }
}

// The detached Codex stub leaves an exit marker in the scratch directory when it ends; the start command does not wait for it.
async function codexLeftItsExitMarker(scratch) {
  const exitMarker = () => fs.readdirSync(scratch).find(name => name.endsWith('.exit'))
  for (let waited = 0; !exitMarker() && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.ok(exitMarker(), 'codex ran and left its exit marker')
}

test('courier-start-command: the start command gives Codex a brief holding both bodies', async () => {
  const { ran, stdinOfCodex, scratch } = await runStartCommand({})
  assert.equal(ran.status, 0)
  await codexLeftItsExitMarker(scratch)
  assert.match(stdinOfCodex(), /Read-only sandbox[\s\S]*ITEM BODY[\s\S]*PR BODY/)
})

test('courier-writes-schema: Codex finds the schema already written, byte for byte as the workflow holds it, when it starts', async () => {
  const { ran, scratch, schemaInLine, schemaSeenByCodex } = await runStartCommand({})
  assert.equal(ran.status, 0)
  await codexLeftItsExitMarker(scratch)
  assert.equal(schemaSeenByCodex(), schemaInLine)
})

test('courier-writes-schema: the courier is not asked to write the schema by hand', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, risk: 'material' }, { 'r0-review': APPROVE })
  assert.doesNotMatch(agentCalls['r0-gate'].prompt, /Write this JSON schema/)
})

test('courier-start-command: a failed append exits non-zero and starts no Codex', async () => {
  const { ran, stdinOfCodex, marker } = await runStartCommand({ failingProgram: 'gh' })
  assert.notEqual(ran.status, 0)
  assert.equal(stdinOfCodex(), false)
  assert.equal(marker, undefined)
})

for (const [name, options] of [
  ['a brief with one word changed', { fileFromBrief: brief => brief.replace('independent', 'dependent') }],
  ['the courier\'s own prompt instead of the brief', { fileFromBrief: () => 'You are a courier for one independent Codex review.' }],
  ['the courier prompt\'s second line after the brief\'s first line', { fileFromBrief: brief => { const [firstLine, ...otherLines] = brief.split('\n'); return [firstLine, 'You are a courier for one independent Codex review. Do not review anything yourself and do not edit the repository.', ...otherLines].join('\n') } }],
  ['a non-ASCII brief retyped with a different character', { contract: 'Prüfe 5 € genau', fileFromBrief: brief => brief.replace('€', 'EUR') }],
]) {
  test(`courier-brief-check: ${name} exits non-zero, names the mismatch and starts no Codex`, async () => {
    const { ran, stdinOfCodex, marker } = await runStartCommand(options)
    assert.notEqual(ran.status, 0)
    assert.match(ran.stderr, /brief file differs from the brief the script wrote/)
    assert.equal(stdinOfCodex(), false)
    assert.equal(marker, undefined)
  })
}

for (const [name, options] of [
  ['trailing blank lines', { fileFromBrief: brief => `${brief}\n\n  \n` }],
  ['every line indented and blank lines between lines', { fileFromBrief: brief => brief.split('\n').map(line => `  ${line}`).join('\n\n') }],
  ['non-ASCII text', { contract: 'Prüfe 5 € und 日本語 😀 genau' }],
]) {
  test(`courier-brief-check: a brief with ${name} starts Codex`, async () => {
    const { ran, scratch } = await runStartCommand(options)
    assert.equal(ran.status, 0)
    await codexLeftItsExitMarker(scratch)
  })
}

// ---- a courier whose Codex run could not read its output schema is retried once
const schemaMissing = { verdict: 'failed', blocking: [], followups: [], codexExit: 1, note: 'Failed to read output schema file /x/lane-1/gate-schema.json: No such file or directory (os error 2)' }
const gateAnswers = (...answers) => {
  const queue = [...answers]
  return { 'r0-review': APPROVE, 'r0-gate': () => queue.shift(), 'r0-gate-retry': () => queue.shift() }
}
const gateRuns = (launchedAgents) => launchedAgents.filter(label => label.startsWith('r0-gate'))

test('courier-schema-retry: an answer that failed reading the output schema is retried once and the round is judged on the retry', async () => {
  const { result, launchedAgents, agentCalls } = await runLane(materialLane, gateAnswers(schemaMissing, { ...APPROVE, codexExit: 0 }))
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  assert.equal(agentCalls['r0-gate-retry'].prompt, agentCalls['r0-gate'].prompt)
  assert.deepEqual(result.history.map(round => [round.by, round.verdict]), [['review', 'APPROVE'], ['gate', 'APPROVE']])
})

test('courier-schema-retry: a second answer that failed reading the output schema fails the round with no further retry', async () => {
  const { result, launchedAgents } = await runLane(materialLane, gateAnswers(schemaMissing, schemaMissing))
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  failedAtReview(result)
})

const briefMismatch = { verdict: 'failed', blocking: [], followups: [], codexExit: -1, note: 'brief file differs from the brief the script wrote' }

test('courier-brief-retry: an answer that started no Codex for a mismatching brief is retried once and the round is judged on the retry', async () => {
  const { result, launchedAgents } = await runLane(materialLane, gateAnswers(briefMismatch, { ...APPROVE, codexExit: 0 }))
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  assert.deepEqual(result.history.map(round => [round.by, round.verdict]), [['review', 'APPROVE'], ['gate', 'APPROVE']])
})

// A round without a verdict resumes at its own start, with the range it read as answers; the delta and the answers sit only inside resume.
const assertResumesRound = (result, lane) => {
  const { answers, ...rest } = result.resume
  assert.deepEqual(rest, { pr: lane.pr, tip: lane.tip, ...(lane.deltaFrom && { deltaFrom: lane.deltaFrom }) })
  assert.equal(answers === undefined ? undefined : /earlier findings/.test(answers), lane.answers && true)
  assert.deepEqual([result.deltaFrom, result.answers], [undefined, undefined])
  assert.equal(/answers as in resume/.test(result.reason), Boolean(lane.answers))
}

// A round that ended with a second mismatch hands the head what it resumes with, in the shape of the usage-limit result.
const resumedWith = { ...resumeArgs, risk: 'material', productionPaths: ['src/'] }
for (const [name, lane] of [
  ['a first round', resumedWith],
  ['a first round with answers', { ...resumedWith, answers: 'earlier findings' }],
  ['a delta round', { ...resumedWith, deltaFrom: olderTip, answers: 'earlier findings' }],
]) {
  test(`courier-brief-retry: a second mismatching brief on ${name} returns awaiting-head at review with the resume arguments and no further retry`, async () => {
    const { result, launchedAgents } = await runLane(lane, gateAnswers(briefMismatch, briefMismatch))
    assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
    assert.deepEqual([result.status, result.stage, result.pr, result.tip], ['awaiting-head', 'review', lane.pr, lane.tip])
    assert.match(result.reason, /wrote a different brief/)
    assertResumesRound(result, lane)
  })
}

test('courier-brief-retry: a second mismatching brief beside a REVISE of the review carries its findings for fixFirst', async () => {
  const { result } = await runLane(resumedWith, { ...gateAnswers(briefMismatch, briefMismatch), 'r0-review': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] } })
  assert.equal(result.status, 'awaiting-head')
  assert.deepEqual(result.lastBlocking, [reviewFinding])
  assert.match(result.reason, /fixFirst/)
})

test('courier-brief-retry: a mismatch beside another failure of the round fails the round', async () => {
  const { result } = await runLane({ ...resumedWith, reviewer: 'codex' }, { 'r0-review': () => briefMismatch, 'r0-review-retry': () => briefMismatch, 'r0-gate': { verdict: 'failed', blocking: [], followups: [], codexExit: 2, note: 'boom' } })
  failedAtReview(result)
})

const noBriefRecord = { verdict: 'failed', blocking: [], followups: [], codexExit: -1, note: 'no transcript record of this courier holds the brief between its two marker lines' }

test('courier-brief-record: an answer that found no brief in its transcript is retried once and the round is judged on the retry', async () => {
  const { result, launchedAgents, agentCalls } = await runLane(materialLane, gateAnswers(noBriefRecord, { ...APPROVE, codexExit: 0 }))
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  assert.equal(agentCalls['r0-gate-retry'].prompt, agentCalls['r0-gate'].prompt)
  assert.deepEqual(result.history.map(round => [round.by, round.verdict]), [['review', 'APPROVE'], ['gate', 'APPROVE']])
})

test('courier-brief-record: a second answer without a brief returns awaiting-head with the plugin defect to report and routing.gate to use first, and resumes the round with its findings', async () => {
  const { result, launchedAgents } = await runLane(resumedWith, { ...gateAnswers(noBriefRecord, noBriefRecord), 'r0-review': { verdict: 'REVISE', blocking: [reviewFinding], followups: [] } })
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'review'])
  assert.match(result.reason, /found no brief in its own transcript/)
  assert.doesNotMatch(result.reason, /start a new run/)
  assert.match(result.requiredHeadActions.join('\n'), /report the defect to the marketplace repository[\s\S]*routing\.gate/)
  assert.deepEqual(result.lastBlocking, [reviewFinding])
  assert.deepEqual(result.resume, { pr: resumedWith.pr, tip: resumedWith.tip, fixFirst: [reviewFinding] })
  assert.match(result.requiredHeadActions[0], /report the defect/)
})

test('courier-brief-record: a missing brief beside a mismatching brief fails the round', async () => {
  const { result } = await runLane({ ...resumedWith, reviewer: 'codex' }, { 'r0-review': () => noBriefRecord, 'r0-review-retry': () => noBriefRecord, 'r0-gate': briefMismatch, 'r0-gate-retry': briefMismatch })
  failedAtReview(result)
})

const codexHung = { verdict: 'failed', blocking: [], followups: [], codexExit: -1, note: 'Codex run silent past the threshold and killed' }

test('courier-hang: an answer reporting a killed silent run is retried once with the same prompt and the round is judged on the retry', async () => {
  const { result, launchedAgents, agentCalls } = await runLane(materialLane, gateAnswers(codexHung, { ...APPROVE, codexExit: 0 }))
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
  assert.equal(agentCalls['r0-gate-retry'].prompt, agentCalls['r0-gate'].prompt)
  assert.deepEqual(agentCalls['r0-gate-retry'].options.model, agentCalls['r0-gate'].options.model)
  assert.deepEqual(result.history.map(round => [round.by, round.verdict]), [['review', 'APPROVE'], ['gate', 'APPROVE']])
})

test('courier-hang: a healthy run starts one courier and no restart', async () => {
  const { launchedAgents } = await runLane(materialLane, gateAnswers({ ...APPROVE, codexExit: 0 }))
  assert.deepEqual(gateRuns(launchedAgents), ['r0-gate'])
})

for (const [name, lane] of [
  ['a first round', resumedWith],
  ['a first round with answers', { ...resumedWith, answers: 'earlier findings' }],
  ['a delta round', { ...resumedWith, deltaFrom: olderTip, answers: 'earlier findings' }],
]) {
  test(`courier-hang: a second silent run on ${name} returns awaiting-head at review naming the hang and the resume arguments, with no third run and no other model`, async () => {
    const { result, launchedAgents, agentCalls } = await runLane(lane, gateAnswers(codexHung, codexHung))
    assert.deepEqual(gateRuns(launchedAgents), ['r0-gate', 'r0-gate-retry'])
    assert.equal(agentCalls['r0-gate-retry'].options.model, agentCalls['r0-gate'].options.model)
    assert.deepEqual([result.status, result.stage, result.pr, result.tip], ['awaiting-head', 'review', lane.pr, lane.tip])
    assert.match(result.reason, /hung twice/)
    assert.match(result.reason, /start a new run with pr and tip/)
    assertResumesRound(result, lane)
  })
}

test('courier-hang: a hang beside another failure of the round fails the round', async () => {
  const { result } = await runLane({ ...resumedWith, reviewer: 'codex' }, { 'r0-review': () => codexHung, 'r0-review-retry': () => codexHung, 'r0-gate': { verdict: 'failed', blocking: [], followups: [], codexExit: 2, note: 'boom' } })
  failedAtReview(result)
})

// The courier's two shell commands run for real against a stand-in for the detached Codex run.
const commandAfter = (prompt, marker) => prompt.slice(prompt.indexOf(marker)).split('\n').find((line, i) => i > 0 && line.startsWith('   ')).trim()

test('courier-hang: the wait command reports SILENT once the run log is older than the limit and the kill command ends the whole process group', async () => {
  const { agentCalls } = await runLane(materialLane, gateAnswers({ ...APPROVE, codexExit: 0 }))
  const prompt = agentCalls['r0-gate'].prompt
  const base = prompt.match(/(\/\S+)-run\.pid/)[1]
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-review-hang-'))
  const local = command => command.replaceAll(base, path.join(root, 'gate'))
  const startLine = prompt.split('\n').find(line => line.includes('setsid nohup bash -c'))
  const startInner = startLine.match(/setsid nohup bash -c '(echo \$\$ > \S+-run\.pid); /)[1]
  const waitLine = commandAfter(prompt, 'Run this Bash command')
  const killLine = commandAfter(prompt, 'to kill the whole detached run')
  try {
    // A stand-in for Codex: a detached session whose child outlives its leader's shell and never writes the marker.
    spawnSync('sh', ['-c', `setsid nohup bash -c '${local(startInner)}; sleep 300 & sleep 300' > ${root}/gate-run.log 2>&1 &`])
    for (let i = 0; i < 50 && !fs.existsSync(path.join(root, 'gate-run.pid')); i++) spawnSync('sleep', ['0.1'])
    const pgid = fs.readFileSync(path.join(root, 'gate-run.pid'), 'utf8').trim()
    const alive = () => spawnSync('sh', ['-c', `ps -eo pgid= | awk '$1==${pgid}' | grep -q .`]).status === 0
    assert.ok(alive())
    const oldTime = new Date(Date.now() - 3600_000)
    fs.utimesSync(path.join(root, 'gate-run.log'), oldTime, oldTime)
    const waited = spawnSync('bash', ['-c', local(waitLine)], { encoding: 'utf8' })
    assert.match(waited.stdout, /SILENT/)
    const killed = spawnSync('bash', ['-c', local(killLine)], { encoding: 'utf8' })
    assert.match(killed.stdout, /run gone/)
    assert.ok(!alive())
  } finally {
    spawnSync('sh', ['-c', `pkill -KILL -s $(cat ${root}/gate-run.pid) 2>/dev/null; true`])
    fs.rmSync(root, { recursive: true, force: true })
  }
})

for (const [name, answer] of [
  ['another failure note', { ...schemaMissing, note: 'Error: stream disconnected' }],
  ['a clean Codex exit', { ...schemaMissing, codexExit: 0 }],
  ['no Codex start', { ...schemaMissing, codexExit: -1 }],
]) {
  test(`courier-schema-retry: a failed answer with ${name} is not retried`, async () => {
    const { launchedAgents } = await runLane(materialLane, gateAnswers(answer, answer))
    assert.ok(!launchedAgents.includes('r0-gate-retry'))
  })
}
