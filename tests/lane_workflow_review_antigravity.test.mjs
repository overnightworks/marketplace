// The Antigravity row of a review round: a gate routed to gemini-4-neon runs the read-only `agy` command through the shared courier and is judged fail closed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, courierBriefOf, relayCommandOf, underCoverage, writeCourierTranscript, installFake, storedLane, APPROVE, PASS, greenCi, resumeFix, resumeFixedTip, resumeTip, materialLane, failedAtReview, failedCourier, gateFinding } from './lane_workflow_harness.mjs'

const antigravityGate = { model: 'gemini-4-neon', effort: 'high' }
const antigravityLane = { ...materialLane, routing: { gate: antigravityGate } }
const reachesTheEnd = { 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
const schemaFinding = { ...gateFinding, kind: 'defect' }
const approvedVerdict = { verdict: 'APPROVE', blocking: [], followups: [], checked_correct: 'everything' }
const successEnvelope = (structuredOutput) => ({ conversation_id: 'c1', status: 'SUCCESS', response: '', denied_actions: [], structured_output: structuredOutput })

// A stand-in for `bwrap` that runs the command after its flags, and for `agy` that records how it was called and prints one scripted envelope.
const FAKE_BWRAP = '#!/bin/sh\nwhile [ "$1" != agy ]; do shift; done\nexec "$@"\n'
const fakeAgy = (root) => `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = --settings ] && cp "$2" ${root}/settings-at-start; [ "$1" = --model ] && printf '%s' "$2" > ${root}/model-at-start; [ "$1" = -p ] && printf '%s' "$2" > ${root}/brief-at-start; [ "$1" = --add-dir ] && printf '%s' "$2" > ${root}/added-directory && cp -r "$2" ${root}/added-at-start; shift; done
cat "$FAKE_AGY_STDOUT"
exit "$FAKE_AGY_EXIT"
`

// The lane's worktree as a repository: origin/main holds one file, the lane's commit changes it and adds another.
const LANE_DIFF = { changedLine: 'let answer = 42', addedFile: 'lane-added.txt' }
function laneRepository(worktree, bulkBytes = 0) {
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: worktree, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull } })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(worktree, 'src.txt'), 'let answer = 1\n')
  git('add', '.'); git('commit', '-q', '-m', 'base')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  fs.writeFileSync(path.join(worktree, 'src.txt'), `${LANE_DIFF.changedLine}\n`)
  fs.writeFileSync(path.join(worktree, LANE_DIFF.addedFile), `added\n${'x'.repeat(bulkBytes)}`)
  git('add', '.'); git('commit', '-q', '-m', 'lane')
}

// One lane's scratch tree with stub gh, bwrap and agy on the PATH of the courier's start command.
function scene({ bulkBytes, itemBodyBytes = 0 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-review-agy-'))
  process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }))
  const [scratch, worktree, bin, home] = ['scratch', 'worktree', 'bin', 'home'].map(name => fs.mkdirSync(path.join(root, name)) ?? path.join(root, name))
  fs.mkdirSync(path.join(home, '.gemini'))
  laneRepository(worktree, bulkBytes)
  installFake(bin, 'gh', `#!/bin/sh\ncase "$1" in issue) printf 'ITEM BODY${'x'.repeat(itemBodyBytes)}' ;; pr) printf 'PR BODY' ;; esac\n`)
  installFake(bin, 'bwrap', FAKE_BWRAP)
  installFake(bin, 'agy', fakeAgy(root))
  const environment = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home }
  // The courier's own steps, run for real: its transcript, the start line, the wait for the exit marker and the answer its step 5 gives.
  const startFailures = []
  const seat = (printed, exit = 0) => {
    const stdout = path.join(root, `stdout-${fs.readdirSync(root).length}`)
    fs.writeFileSync(stdout, typeof printed === 'string' ? printed : JSON.stringify(printed))
    return (prompt) => {
      const base = prompt.match(/(\/\S+)-run\.pid/)[1]
      writeCourierTranscript(home, prompt)
      const startLine = prompt.split('\n').find(line => line.includes('setsid nohup bash -c')).trim()
      const started = spawnSync('sh', ['-c', underCoverage(relayCommandOf(startLine))], { cwd: root, env: { ...environment, FAKE_AGY_STDOUT: stdout, FAKE_AGY_EXIT: String(exit) }, encoding: 'utf8' })
      if (started.status !== 0) {
        startFailures.push(started.stderr)
        return failedCourier({ codexExit: -1, note: started.stderr })
      }
      spawnSync('sh', ['-c', 'until [ -f "$0" ]; do sleep 0.05; done', `${base}-out.json.exit`], { timeout: 10000 })
      const code = Number(fs.readFileSync(`${base}-out.json.exit`, 'utf8'))
      if (code !== 0) return failedCourier({ codexExit: code, note: fs.readFileSync(`${base}-run.log`, 'utf8') })
      const { verdict, blocking, followups } = JSON.parse(fs.readFileSync(`${base}-out.json`, 'utf8'))
      return { verdict, blocking, followups, reportPath: `${base}-out.json`, codexExit: 0 }
    }
  }
  const lane = { ...antigravityLane, scratch, worktree }
  return { lane, seat, startFailures, fileAtStart: (name) => fs.readFileSync(path.join(root, name), 'utf8'), addedFiles: () => fs.readdirSync(path.join(root, 'added-at-start')) }
}

const gatedBy = (courier) => ({ 'r0-review': APPROVE, 'r0-gate': courier, ...reachesTheEnd })

test('antigravity-gate: an APPROVE envelope of a clean run approves the round at the tip and starts no Codex courier, Claude gate or stand-in', async () => {
  const { lane, seat } = scene()
  const { result, agentCalls, launchedAgents } = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
  assert.equal(result.status, 'ready-to-land')
  assert.ok(result.history.some(entry => entry.by === 'gate' && entry.verdict === 'APPROVE'))
  assert.deepEqual(launchedAgents.filter(label => label.includes('gate')), ['r0-gate'])
  assert.equal(agentCalls['r0-gate'].options.agentType, agentCalls.sync.options.agentType)
  assert.doesNotMatch(agentCalls['r0-gate'].prompt, /codex exec/)
})

test('antigravity-gate: the seat starts agy under the read-only bind with the composed model id, plan mode and a denying settings file', async () => {
  const { lane, seat, fileAtStart } = scene()
  const { agentCalls } = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
  const startLine = agentCalls['r0-gate'].prompt.split('\n').find(line => line.includes('setsid nohup bash -c'))
  assert.match(startLine, /bwrap --ro-bind \/ \/ --dev-bind \/dev \/dev --bind "\$HOME\/\.gemini" "\$HOME\/\.gemini" agy -p "\$\(cat \S+-brief\.md\)" --model gemini-4-neon-high --mode plan --sandbox --add-dir \S+ --settings \S+ --output-format json --json-schema \S+ /)
  assert.equal(fileAtStart('model-at-start'), 'gemini-4-neon-high')
  const { permissions } = JSON.parse(fileAtStart('settings-at-start'))
  assert.deepEqual(permissions.deny, ['read_url(*)', 'mcp(*)'])
  assert.deepEqual(permissions.allow, [])
})

test('antigravity-gate: the start line judges the envelope by a printer step and types no Python source', async () => {
  const { lane, seat } = scene()
  const { agentCalls } = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
  const { prompt } = agentCalls['r0-gate']
  const startLine = prompt.split('\n').find(line => line.includes('setsid nohup bash -c'))
  assert.match(startLine, /> \S+-envelope\.json && atelier_relay\.py [0-9a-f]{40} .*judge/)
  assert.doesNotMatch(prompt, /python3|judge\.py|import json/)
})

test('antigravity-gate: the seat\'s brief carries the rules of the code-reviewer agent', async () => {
  const { lane, seat } = scene()
  const { agentCalls } = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
  const { brief } = courierBriefOf(agentCalls['r0-gate'].prompt)
  assert.ok(brief.includes('Judge one bounded diff like a repository owner.'))
  assert.ok(brief.includes('Review in this order: correctness, architecture, completeness, security, tests, maintainability, and documentation drift.'))
})

const diffSizes = [
  ['a small diff', 0],
  ['a diff above the 128 KiB argument limit', 200 * 1024],
]

for (const [name, bulkBytes] of diffSizes) {
  test(`antigravity-gate: ${name} reaches the seat whole as the one file of an added directory, which the brief names with its line count`, async () => {
    const { lane, seat, fileAtStart, addedFiles } = scene({ bulkBytes })
    const { result } = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
    assert.equal(result.status, 'ready-to-land')
    const [diffName, ...others] = addedFiles()
    assert.deepEqual(others, [])
    const diff = fileAtStart(path.join('added-at-start', diffName))
    assert.match(diff, new RegExp(`\\t${LANE_DIFF.addedFile}\\n`))
    assert.ok(diff.includes(`+${LANE_DIFF.changedLine}`))
    assert.ok(diff.includes(`b/${LANE_DIFF.addedFile}`))
    assert.ok(diff.includes(`+${'x'.repeat(bulkBytes)}`))
    const brief = fileAtStart('brief-at-start')
    const file = path.join(fileAtStart('added-directory'), diffName)
    assert.ok(path.isAbsolute(file) && file.startsWith(`${lane.scratch}${path.sep}`))
    assert.ok(brief.includes(`${file}, ${diff.split('\n').length - 1} lines`))
    assert.ok(!brief.includes(LANE_DIFF.changedLine))
  })
}

const failedStarts = [
  ['a brief past the 128 KiB argument limit is a failed start that names the brief', () => scene({ itemBodyBytes: 130 * 1024 }), /the brief passes the 128 KiB argument limit/],
  ['a diff that cannot be written is a failed start', () => {
    const arranged = scene()
    spawnSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: arranged.lane.worktree })
    return arranged
  }, /origin\/main/],
]

for (const [name, arrange, failure] of failedStarts) {
  test(`antigravity-gate-fail-closed: ${name}, and agy never runs`, async () => {
    const { lane, seat, startFailures, fileAtStart } = arrange()
    const { result, launchedAgents } = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
    failedAtReview(result)
    assert.equal(startFailures.length, 1)
    assert.match(startFailures[0], failure)
    assert.throws(() => fileAtStart('brief-at-start'), { code: 'ENOENT' })
    assert.ok(!launchedAgents.some(label => label.endsWith('standin')))
  })
}

test('antigravity-gate: a REVISE envelope sends its findings to the fix round verbatim', async () => {
  const { lane, seat } = scene()
  const revise = successEnvelope({ ...approvedVerdict, verdict: 'REVISE', blocking: [schemaFinding] })
  const { result, agentCalls } = await runLane(lane, {
    'r0-review': APPROVE, 'r0-gate': seat(revise), 'fix-1': { ...resumeFix, files: ['src/x.py'] }, 'r1-review': APPROVE, 'r1-gate': seat(successEnvelope(approvedVerdict)), 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip),
  })
  assert.equal(result.status, 'ready-to-land')
  assert.ok(agentCalls['fix-1'].prompt.includes(gateFinding.text))
  assert.ok(agentCalls['fix-1'].prompt.includes(gateFinding.where))
})

const failedShapes = [
  ['a non-zero exit beside an APPROVE envelope', () => [successEnvelope(approvedVerdict), 1]],
  ['stdout that is not JSON', () => ['agy: something broke\n']],
  ['a status other than SUCCESS', () => [{ ...successEnvelope(approvedVerdict), status: 'ERROR' }]],
  ['an envelope without structured_output', () => [{ conversation_id: 'c1', status: 'SUCCESS', response: '', denied_actions: [] }]],
  ['an empty structured_output', () => [successEnvelope({})]],
  ['an APPROVE without checked_correct', () => [successEnvelope({ verdict: 'APPROVE', blocking: [], followups: [] })]],
  ['an APPROVE with an unknown extra key', () => [successEnvelope({ ...approvedVerdict, confidence: 1 })]],
  ['a REVISE whose finding lacks its evidence', () => [successEnvelope({ ...approvedVerdict, verdict: 'REVISE', blocking: [{ ...schemaFinding, evidence: undefined }] })]],
  ['a REVISE whose finding is no object', () => [successEnvelope({ ...approvedVerdict, verdict: 'REVISE', blocking: ['see notes'] })]],
  ['a structured_output that is no verdict', () => [successEnvelope({ verdict: 'approved', blocking: [], followups: [] })]],
  ['a denied action beside an APPROVE', () => [{ ...successEnvelope(approvedVerdict), denied_actions: [{ action: 'command', display_name: 'Bash' }] }]],
]

for (const [name, shape] of failedShapes) {
  test(`antigravity-gate-fail-closed: ${name} is a failed round and leaves no approval`, async () => {
    const { lane, seat } = scene()
    const { result, launchedAgents } = await runLane(lane, gatedBy(seat(...shape())))
    failedAtReview(result)
    assert.ok(!result.history?.some(entry => entry.by === 'gate' && entry.verdict === 'APPROVE'))
    assert.ok(!launchedAgents.includes('e2e-0'))
    assert.ok(!launchedAgents.some(label => label.endsWith('standin')))
  })
}

test('antigravity-gate-fail-closed: a refusal line or a usage limit the courier reports for the seat is dropped and the failed round gets no stand-in', async () => {
  const { lane } = scene()
  const claimed = { ...failedCourier({ codexExit: 1, note: 'tail' }), refusal: { line: "ERROR: The 'gemini-4-neon' model is not supported" }, limit: { line: 'You’ve hit your usage limit.', resetsAt: null } }
  const { result, launchedAgents } = await runLane(lane, { 'r0-review': APPROVE, 'r0-gate': claimed })
  failedAtReview(result)
  assert.ok(!launchedAgents.some(label => label.endsWith('standin')))
})

test('antigravity-gate: a seat silent past the limit twice ends awaiting-head naming the hang and never approves', async () => {
  const hung = failedCourier({ codexExit: -1, note: 'Antigravity run silent past the threshold and killed' })
  const { result, agentCalls, launchedAgents } = await runLane(scene().lane, { 'r0-review': APPROVE, 'r0-gate': hung, 'r0-gate-retry': hung })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'review'])
  assert.match(result.reason, /hung twice/)
  assert.deepEqual(launchedAgents.filter(label => label.includes('gate')), ['r0-gate', 'r0-gate-retry'])
  assert.match(agentCalls['r0-gate'].prompt, /a note that starts with "Antigravity run silent past the threshold and killed"/)
})

test('antigravity-gate: the record and the result name gemini-4-neon/high as the gate', async () => {
  const { lane, seat } = scene()
  const run = await runLane(lane, gatedBy(seat(successEnvelope(approvedVerdict))))
  assert.deepEqual(run.result.routing.gate, antigravityGate)
  assert.equal(storedLane(run).stages.gate, 'gemini-4-neon/high')
})

test('antigravity-gate: a normal lane starts no gate for a routed Antigravity gate and the review stays a Claude reviewer', async () => {
  const { lane } = scene()
  const { launchedAgents, agentCalls } = await runLane({ ...lane, risk: 'normal' }, { 'r0-review': APPROVE, ...reachesTheEnd })
  assert.ok(!launchedAgents.some(label => label.includes('gate')))
  assert.equal(agentCalls['r0-review'].options.agentType, 'atelier:code-reviewer')
})
