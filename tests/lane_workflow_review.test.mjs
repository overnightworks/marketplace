// One review round runs as laneReview inside the lane script; a crash or a malformed answer fails the lane naming it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, followup, built, builtReuse, partReplaced, courierBriefOf, resumedLane, APPROVE, PASS, greenCi, finding, resumeArgs, resumeTip, resumeFixedTip, resumeFix, unchangedFix, reachesTheEnd, docsFinding, delegatedLineOfContract, bodyLane, failedAtReview, reviewFinding } from './lane_workflow_harness.mjs'

const driveGate = (options) => runLane({ ...resumedLane, risk: 'material' }, { 'r0-review': APPROVE }, options)

test('a review part that throws fails the lane at review naming the error', async () => {
  const { result } = await driveGate({ transform: partReplaced('laneReview', "throw new Error('the child exploded')") })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /the child exploded/)
})

test('a review answer without results fails the lane at review naming what came back', async () => {
  const { result } = await driveGate({ transform: partReplaced('laneReview', "return { surprise: 'no verdict' }") })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /lane-review answered without a valid result.*surprise/)
})

test('a review part that answers nothing fails the lane at review naming the problem', async () => {
  const { result } = await driveGate({ transform: partReplaced('laneReview', 'return undefined') })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /lane-review answered without a valid result/)
})

test('a review answer with results but no verdict fails the lane at review naming the problem', async () => {
  const { result } = await driveGate({ transform: partReplaced('laneReview', 'return { results: [null, null] }') })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /lane-review answered with an unknown round state/)
})

test('a review answer whose verdict state is no round state fails the lane at review naming it', async () => {
  const { result, launchedAgents } = await driveGate({ transform: partReplaced('laneReview', "return { results: [null, null], verdict: { state: 'aprove' } }") })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /lane-review[\s\S]*aprove/)
  assert.ok(!launchedAgents.includes('r0-gate'))
})

const bodyCommands = (repoFlag) => [`gh issue view 7${repoFlag} --json body --jq .body`, `gh pr view 9${repoFlag} --json body --jq .body`]

test('review-reads-body: the Claude reviewer brief names both gh commands with the repo flag', async () => {
  const { agentCalls } = await runLane(bodyLane, { 'r0-review': APPROVE })
  for (const command of bodyCommands(' -R o/r')) assert.ok(agentCalls['r0-review'].prompt.includes(command), command)
})

test('reuse-judged: the first review of a build carries the builder reuse text and the instruction to judge it', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, pr: undefined, tip: undefined, build: 'b' }, { build: built, 'r0-review': APPROVE })
  const prompt = agentCalls['r0-review'].prompt
  assert.ok(prompt.includes(builtReuse))
  assert.match(prompt, /new code that repeats existing code the search should have found is a blocking finding/)
})

test('reuse-absent: a run started with pr and tip tells the reviewer no build ran in this run', async () => {
  const { agentCalls } = await runLane(bodyLane, { 'r0-review': APPROVE })
  assert.match(agentCalls['r0-review'].prompt, /No build ran in this run/)
})

const testerParagraph = [
  [/a tester drives the change through its real entry point after this review/, 'names the tester stage'],
  [/a proof only that drive produces[^.]*is not a finding at review[^.]*left to the tester/i, 'leaves a drive-only proof to the tester'],
  [/a line neither the diff nor that drive proves stays blocking/i, 'keeps an unproven line blocking'],
]

test('tester-named: the first review quotes the e2e argument and says what is left to the tester', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, e2e: 'drive the login page' }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-review'].prompt
  assert.ok(prompt.includes('drive the login page'))
  for (const [pattern, what] of testerParagraph) assert.match(prompt, pattern, what)
})

test('tester-bounded: a long e2e argument is quoted cut with a note', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, e2e: `${'x'.repeat(3000)}TAILMARK` }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-review'].prompt
  assert.ok(!prompt.includes('TAILMARK'))
  assert.match(prompt, /cut here/)
})

test('tester-once: a later review round does not repeat the tester paragraph', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [reviewFinding] }, { 'fix-1': resumeFix, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  const prompt = agentCalls['r1-review'].prompt
  for (const [pattern] of testerParagraph) assert.doesNotMatch(prompt, pattern)
})

test('test-volume: the Claude reviewer brief carries the ratio rule naming D1 and D3', async () => {
  const { agentCalls } = await runLane(bodyLane, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-review'].prompt
  assert.match(prompt, /more than three test lines for each source line/)
  assert.match(prompt, /D1 \(one behaviour, one test, at the lowest layer that can prove it; a flow test proves a path once, its variants are parametrized unit or integration tests; a branch a flow test reaches gets no mirror unit test\)/)
  assert.match(prompt, /D3 \(cases that differ only in data are one parametrized test whose case ids state the behaviour; shared arrangement lives in fixtures and builders\)/)
})

test('review-reads-body: the Codex courier appends both gh outputs to the brief file through the shell, right before codex exec', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, risk: 'material' }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-gate'].prompt
  const [issueCommand, prCommand] = bodyCommands(' -R o/r')
  assert.ok(prompt.indexOf(issueCommand) > 0 && prompt.indexOf(prCommand) > prompt.indexOf(issueCommand))
  assert.ok(prompt.indexOf(prCommand) < prompt.indexOf('codex exec'))
  assert.match(prompt, /\{ cat \/s\/\S*-brief\.md[^\n]*gh issue view[^\n]*gh pr view[^\n]*\} > \S*-brief\.md\.tmp && mv \S*-brief\.md\.tmp \/s\/\S*-brief\.md/)
})

test('review-reads-body: the Codex brief does not ask the networkless sandbox to run gh', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, risk: 'material' }, { 'r0-review': APPROVE })
  const brief = courierBriefOf(agentCalls['r0-gate'].prompt).brief
  assert.doesNotMatch(brief, /gh issue view/)
})

test('courier-brief-markers: the courier prompt puts the brief between two marker lines whose token carries the brief checksum and asks for no hand copy', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, risk: 'material' }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-gate'].prompt
  const { start, brief, end } = courierBriefOf(prompt)
  const token = start.replace('BRIEF-START ', '')
  assert.ok(token.length > 0 && end === `BRIEF-END ${token}`)
  assert.ok(token.includes('r0-gate'), token)
  assert.ok(!brief.includes(token))
  assert.ok(brief.startsWith(delegatedLineOfContract()))
  assert.equal(token.split('-').at(-1), prompt.match(/= ([0-9a-f]{8}) \] \|\|/)[1])
  assert.doesNotMatch(prompt, /copy it verbatim|write the brief to/i)
})

test('courier-brief-markers: one brief gives one token in every run and another brief another', async () => {
  const tokenOf = async (contract) => courierBriefOf((await runLane({ ...bodyLane, contract, risk: 'material' }, { 'r0-review': APPROVE })).agentCalls['r0-gate'].prompt).start
  const [first, again, other] = [await tokenOf('one contract'), await tokenOf('one contract'), await tokenOf('another contract')]
  assert.equal(again, first)
  assert.notEqual(other, first)
})

test('review-reads-body: without repo the Codex courier line enters the worktree before its first gh call', async () => {
  const { repo: _repo, ...laneWithoutRepo } = bodyLane
  const { agentCalls } = await runLane({ ...laneWithoutRepo, risk: 'material', worktree: '/w/tree' }, { 'r0-review': APPROVE })
  const line = agentCalls['r0-gate'].prompt.split('\n').find(text => text.includes('codex exec'))
  assert.ok(line.indexOf('cd /w/tree') > 0 && line.indexOf('cd /w/tree') < line.indexOf('gh issue view'))
})

test('workflow-runtime: a workflow script naming a Node or web global fails under the harness with a ReferenceError', async () => {
  const { result } = await driveGate({ transform: partReplaced('laneReview', 'new TextEncoder()') })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /TextEncoder is not defined/)
})

test('review-brief-checksum: the checksum in the Codex courier command equals what its printer prints for a brief with two-, three- and four-byte characters', async () => {
  const contract = 'Größe é, 日本語 の契約, 🙂 and 𝔘𝔫𝔦𝔠𝔬𝔡𝔢'
  const { agentCalls } = await runLane({ ...resumedLane, contract, risk: 'material' }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-gate'].prompt
  const brief = courierBriefOf(prompt).brief
  const printer = prompt.match(/python3 -c '([^']*)' < /)[1]
  const checksum = prompt.match(/= ([0-9a-f]{8}) \] \|\|/)[1]
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-checksum-'))
  try {
    const briefFile = path.join(directory, 'brief.md')
    fs.writeFileSync(briefFile, `${brief}\n`)
    const stdin = fs.openSync(briefFile, 'r')
    const printed = spawnSync('python3', ['-c', printer], { stdio: [stdin, 'pipe', 'pipe'], encoding: 'utf8' })
    fs.closeSync(stdin)
    assert.ok(brief.includes('🙂') && brief.includes('日本語') && brief.includes('é'))
    assert.equal(printed.status, 0, printed.stderr)
    assert.equal(printed.stdout.trim(), checksum)
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

// ---- a Claude reviewer that fails is started once more, fresh
const reviewerRuns = (launchedAgents) => launchedAgents.filter(label => label.startsWith('r0-review'))
const reviewerAnswerWith = (first, second = APPROVE) => {
  const queue = [first, second]
  const next = () => { const answer = queue.shift(); return typeof answer === 'function' ? answer() : answer }
  return { 'r0-review': next, 'r0-review-retry': next }
}
const throwing = (message) => () => { throw new Error(message) }

for (const [name, failure] of [
  ['no answer', () => null],
  ['a thrown error', throwing('API Error: the request was refused')],
  ['the verdict failed', () => ({ verdict: 'failed', blocking: [], followups: [], note: 'no diff was supplied' })],
]) {
  test(`reviewer-retry: a Claude reviewer with ${name} is started once more with the same brief and the round is judged on the retry`, async () => {
    const { result, launchedAgents, agentCalls } = await runLane(resumedLane, { ...reviewerAnswerWith(failure), 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
    assert.deepEqual(reviewerRuns(launchedAgents), ['r0-review', 'r0-review-retry'])
    assert.equal(agentCalls['r0-review-retry'].prompt, agentCalls['r0-review'].prompt)
    assert.deepEqual(result.history.filter(round => round.by === 'review').map(round => [round.by, round.verdict]), [['review', 'APPROVE']])
  })
}

test('reviewer-retry: two failures end the round at review and the reason carries both texts', async () => {
  const { result, launchedAgents } = await runLane(resumedLane, reviewerAnswerWith(throwing('API Error: safeguards flagged this message'), () => ({ verdict: 'failed', blocking: [], followups: [], note: 'no diff was supplied' })))
  assert.deepEqual(reviewerRuns(launchedAgents), ['r0-review', 'r0-review-retry'])
  failedAtReview(result)
  assert.match(result.reason, /safeguards flagged this message/)
  assert.match(result.reason, /no diff was supplied/)
})

test('reviewer-retry: two failures that carry no note end the round at review and the reason says so', async () => {
  const noNote = () => ({ verdict: 'failed', blocking: [], followups: [] })
  const { result } = await runLane(resumedLane, reviewerAnswerWith(noNote, noNote))
  failedAtReview(result)
  assert.equal(result.reason.match(/no note/g).length, 2, result.reason)
})

test('reviewer-retry: a failure text longer than a sane length is shortened in the reason', async () => {
  const { result } = await runLane(resumedLane, reviewerAnswerWith(throwing('e'.repeat(5000)), () => null))
  failedAtReview(result)
  assert.ok(result.reason.length < 1200, result.reason.length)
})

// A reviewer or the tester may return a path under the worktree; nothing the lane stores or prints keeps the worktree prefix.
const underWorktree = (where) => `${resumedLane.worktree}/${where}`
const ciFinding = { ...finding(underWorktree('src/leak.py:9'), 'a sonar finding'), kind: 'defect' }
const absoluteWhereCases = [
  ['a reviewer finding', { 'r0-review': { verdict: 'REVISE', blocking: [finding(underWorktree('src/leak.py:9'), 'the finding')], followups: [] } }],
  ['a reviewer follow-up', { 'r0-review': { ...APPROVE, followups: [followup(underWorktree('src/leak.py:9'), 'a note', '#9')] } }],
  ['a tester follow-up', { 'r0-review': APPROVE, 'e2e-0': { ...PASS, followups: [followup(underWorktree('src/leak.py:9'), 'a note', '#9')] } }],
  ['a CI failing finding', { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { ...greenCi(resumedLane.tip), green: false, failing: [ciFinding] } }],
]
const mainCheckout = '/home/someone/git/main-checkout'
const resolvedWorktree = '/real/worktrees/w'
const otherRoots = { branch: { toplevel: resolvedWorktree, common_dir: `${mainCheckout}/.git` } }
const reviewerFinding = (where) => ({ 'r0-review': { verdict: 'REVISE', blocking: [finding(where, 'the finding')], followups: [] } })
absoluteWhereCases.push(
  ['a where whose absolute path is not leading', reviewerFinding(`see ${underWorktree('src/leak.py:9')} for it`)],
  ['a where under the main checkout', { ...otherRoots, ...reviewerFinding(`${mainCheckout}/src/leak.py:9`) }],
  ['a where under the symlink-resolved worktree root', { ...otherRoots, ...reviewerFinding(`${resolvedWorktree}/src/leak.py:9`) }],
)
const leakedRoots = [resumedLane.worktree + '/', mainCheckout, resolvedWorktree]
const assertNoRoots = (result) => {
  const stored = JSON.stringify([result.history, result.followups, result.folded, result.routingLine, result.disputed, result.resolved])
  for (const root of leakedRoots) assert.ok(!stored.includes(root), `${root} in ${stored}`)
  assert.ok(stored.includes('src/leak.py:9'), stored)
}
for (const [name, answers] of absoluteWhereCases) {
  test(`relative-where: ${name} with an absolute where is stored and printed repo-relative`, async () => {
    const { result } = await runLane(resumedLane, { 'ci-0': greenCi(resumedLane.tip), ...answers })
    assertNoRoots(result)
  })
}

const carriedFinding = { ...finding(underWorktree('src/leak.py:9'), 'carried over'), kind: 'defect' }
const carriedFollowup = followup(`${mainCheckout}/src/leak.py:9`, 'carried over', '#9')
const carriedInputs = [
  ['a fixFirst entry', { fixFirst: [carriedFinding] }, { 'fix-1': resumeFix }],
  ['a foldIn entry', { foldIn: [carriedFollowup] }, { 'fix-1': unchangedFix }],
  ['a fixer outside where', { fixFirst: [docsFinding] }, { 'fix-1': { ...unchangedFix, outside: [{ finding: 1, where: underWorktree('src/leak.py:9') }] } }],
  ['a fixer disputed where', { fixFirst: [docsFinding] }, { 'fix-1': { ...unchangedFix, disputed: [{ finding: 1, where: underWorktree('src/leak.py:9'), text: 'not a defect', counterEvidence: 'the code is right' }] } }],
  ['a fixer resolved where', { fixFirst: [docsFinding] }, { 'fix-1': { ...unchangedFix, disputed: [{ finding: 1, where: 'README.md:1', text: 'not a defect', counterEvidence: 'the code is right' }], resolved: [{ finding: 1, where: `${resolvedWorktree}/src/leak.py:9`, text: 'already met', evidence: 'src/leak.py:9' }] } }],
]
for (const [name, extraArgs, fixAnswers] of carriedInputs) {
  test(`relative-where: ${name} with an absolute path is stored and printed repo-relative`, async () => {
    const { result, agentCalls } = await runLane({ ...resumeArgs, ...extraArgs }, { ...otherRoots, ...fixAnswers, ...reachesTheEnd })
    assertNoRoots({ ...result, history: [result.history, agentCalls['r1-review']?.prompt] })
  })
}

test('relative-where: a where under a worktree given with a trailing slash is stored repo-relative', async () => {
  const slashed = `${resumedLane.worktree}/`
  const { result } = await runLane({ ...resumedLane, worktree: slashed }, { ...reviewerFinding(`${slashed}src/leak.py:9`), 'ci-0': greenCi(resumedLane.tip) })
  const stored = JSON.stringify(result.history)
  assert.ok(stored.includes('src/leak.py:9') && !stored.includes(resumedLane.worktree), stored)
})

// A run without a deltaFrom reviews the whole lane and still hands the reviewer the head's answers, which its commits may answer.
for (const [name, args, answers] of [
  ['no batch', {}, { 'r0-review': APPROVE }],
  ['a carried batch', { fixFirst: [docsFinding] }, { 'fix-1': { ...unchangedFix, outside: [{ finding: 1, where: 'PR body' }] }, 'r1-review': APPROVE }],
]) {
  test(`a run with ${name} and answers but no deltaFrom hands its first review the whole lane and the answers`, async () => {
    const { agentCalls } = await runLane({ ...resumeArgs, answers: 'the head settled a.py:1 in the commits', ...args }, answers)
    const prompt = (agentCalls['r0-review'] ?? agentCalls['r1-review']).prompt
    assert.ok(prompt.includes('the whole lane: git diff origin/main...HEAD'), prompt)
    assert.ok(prompt.includes('the head settled a.py:1 in the commits'), prompt)
  })
}
