// One review round runs as laneReview inside the lane script; a crash or a malformed answer fails the lane naming it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, builtLane, followup, built, builtReuse, partReplaced, courierBriefOf, relayCommandOf, writeCourierTranscript, resigned, resumedLane, APPROVE, PASS, greenCi, finding, resumeArgs, resumeTip, resumeFixedTip, resumeFix, unchangedFix, reachesTheEnd, docsFinding, delegatedLineOfContract, bodyLane, failedAtReview, reviewFinding, briefStates } from './lane_workflow_harness.mjs'

const driveGate = (options) => runLane({ ...resumedLane, risk: 'material' }, { 'r0-review': APPROVE }, options)

test('a review part that throws fails the lane at review naming the error', async () => {
  const { result } = await driveGate({ transform: partReplaced('laneReview', "throw new Error('the child exploded')") })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.match(result.reason, /the child exploded/)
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
  await briefStates(prompt, 'REUSE_JUDGMENT_RULE')
})

test('reuse-absent: a run started with pr and tip tells the reviewer no build ran in this run', async () => {
  const { agentCalls } = await runLane(bodyLane, { 'r0-review': APPROVE })
  assert.match(agentCalls['r0-review'].prompt, /No build ran in this run/)
})

const testerParagraph = [
  [/a tester drives the change/, 'names the tester stage'],
  [/is not a finding at review[^.]*left to the tester/i, 'leaves a drive-only proof to the tester'],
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
  await briefStates(prompt, 'TEST_LAYER_RULE_D1', 'TEST_SHAPE_RULE_D3')
})

test('review-reads-body: the Codex courier appends both gh outputs to the brief file through the shell, right before codex exec', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, risk: 'material' }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-gate'].prompt
  const [issueCommand, prCommand] = bodyCommands(' -R o/r')
  assert.ok(prompt.indexOf(issueCommand) > 0 && prompt.indexOf(prCommand) > prompt.indexOf(issueCommand))
  assert.ok(prompt.indexOf(prCommand) < prompt.indexOf('codex exec'))
  assert.match(prompt, /\{ cat \/s\/\S*-brief\.md[^\n]*gh issue view[^\n]*gh pr view/)
  assert.match(prompt, /\} > \S*-brief\.md\.tmp && mv \S*-brief\.md\.tmp \/s\/\S*-brief\.md/)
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
  assert.equal(token.split('-').at(-1), prompt.match(/'cut' '[^']*' '[^']*' '([0-9a-f]{8})'/)[1])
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
  const { result } = await runLane(builtLane, {}, { transform: partReplaced('laneBuild', 'new TextEncoder()') })
  assert.deepEqual([result.status, result.stage], ['failed', 'build'])
  assert.match(result.reason, /TextEncoder is not defined/)
})

test('review-brief-checksum: the checksum the Codex courier cuts against equals the one its printer computes for a brief with two-, three- and four-byte characters', async () => {
  const contract = 'Größe é, 日本語 の契約, 🙂 and 𝔘𝔫𝔦𝔠𝔬𝔡𝔢'
  const { agentCalls } = await runLane({ ...resumedLane, contract, risk: 'material' }, { 'r0-review': APPROVE })
  const prompt = agentCalls['r0-gate'].prompt
  const brief = courierBriefOf(prompt).brief
  const [call, file] = prompt.match(/atelier_relay\.py [0-9a-f]{40} '[^']*' 'cut' '[^']*' '([^']*)'(?: '[^']*')* [0-9a-f]{8}/)
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-checksum-'))
  try {
    const briefFile = path.join(directory, 'brief.md')
    writeCourierTranscript(directory, prompt)
    const command = relayCommandOf(resigned(call.replace(file, briefFile)))
    const ran = spawnSync('bash', ['-c', command], { env: { ...process.env, HOME: directory }, encoding: 'utf8' })
    assert.ok(brief.includes('🙂') && brief.includes('日本語') && brief.includes('é'))
    assert.equal(ran.status, 0, ran.stderr)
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
  ['a where that is a file URL under the worktree', reviewerFinding(`file://${underWorktree('src/leak.py:9')}`)],
  ['a where under the main checkout', { ...otherRoots, ...reviewerFinding(`${mainCheckout}/src/leak.py:9`) }],
  ['a where under the symlink-resolved worktree root', { ...otherRoots, ...reviewerFinding(`${resolvedWorktree}/src/leak.py:9`) }],
)
const leakedRoots = [resumedLane.worktree + '/', mainCheckout, resolvedWorktree]
const assertNoRoots = (result) => {
  const stored = JSON.stringify([result.history, result.followups, result.folded, result.disputed, result.resolved])
  for (const root of leakedRoots) assert.ok(!stored.includes(root), `${root} in ${stored}`)
  assert.ok(stored.includes('src/leak.py:9'), stored)
  assert.ok(!stored.includes('file:'), stored)
}
for (const [name, answers] of absoluteWhereCases) {
  test(`relative-where: ${name} with an absolute where is stored and printed repo-relative`, async () => {
    const { result } = await runLane(resumedLane, { 'ci-0': greenCi(resumedLane.tip), ...answers })
    assertNoRoots(result)
  })
}

// A finding may name a file outside every root of the lane: its home directory leaves as `~`, and any other absolute path stays.
for (const [name, where, stored] of [
  ['a Linux home', '/home/quillon/git/other/src/leak.py:9', '~/git/other/src/leak.py:9'],
  ['a macOS home', '/Users/quillon/other/src/leak.py:9', '~/other/src/leak.py:9'],
  ['a home behind other words', 'see /home/quillon/notes.md for it', 'see ~/notes.md for it'],
  ['a file URL under a home', 'file:///home/quillon/notes.md:1', '~/notes.md:1'],
  ['a route', 'GET /api/items', 'GET /api/items'],
  ['a route with a home segment', '/api/home/items', '/api/home/items'],
]) {
  test(`relative-where: ${name} outside the lane's roots is stored as ${stored}`, async () => {
    const { result } = await runLane(resumedLane, { 'r0-review': { ...APPROVE, followups: [followup(where, 'a note', '#9')] }, 'ci-0': greenCi(resumedLane.tip) })
    assert.deepEqual(result.followups.map(entry => entry.where), [stored])
    assert.ok(!JSON.stringify(result.history).includes('quillon'), JSON.stringify(result.history))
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

for (const [name, extraArgs, fixAnswers, storedWhere] of [
  ['a fixFirst entry', { fixFirst: [{ ...carriedFinding, where: `${mainCheckout}/src/leak.py:9` }] }, { 'fix-1': resumeFix }, (result, agentCalls) => agentCalls['fix-1'].prompt.match(/1\. (\S+) — carried over/)[1]],
  ['a foldIn entry', { foldIn: [carriedFollowup] }, { 'fix-1': unchangedFix }, (result) => [...result.followups, ...(result.folded ?? [])][0].where],
]) {
  test(`relative-where: ${name} under the main checkout below a home is stored as src/leak.py:9`, async () => {
    const { result, agentCalls } = await runLane({ ...resumeArgs, ...extraArgs }, { ...otherRoots, ...fixAnswers, ...reachesTheEnd })
    assert.equal(storedWhere(result, agentCalls), 'src/leak.py:9')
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
