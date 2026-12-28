// The lane, not the builder, opens the pull request: after the review approves and before the first CI read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLane, built, builtLane, builtBody, resumeArgs, resumeFix, resumeFixedTip, resumeTip, APPROVE, PASS, greenCi, docsFinding, defectWithoutDraft, goOnLine, OPENED_PULL, courierBriefOf, noWait, homeProbe, withHome, withWorktree, required, check, ciAnswer, verdictLink, verdictFailing, declaredOnly, redOnHead } from './lane_workflow_harness.mjs'

const tipOnly = { ...resumeArgs, pr: undefined }
const reviewApproved = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
const builtApproved = { build: built, ...reviewApproved }
const refusal = 'the lines of the pull request are refused'
const lastChild = `REFUSED: pull request #${OPENED_PULL} closes the last open child of parent o/n#231; close the parent too`

// The forms of a run with no pull request yet.
const runFormsWithoutPull = [
  ['build', builtLane, builtApproved],
  ['tip alone', tipOnly, reviewApproved],
]

test('a build that returns no pull request goes to review with the builder body quoted', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built, 'r0-review': APPROVE })
  assert.match(agentCalls['r0-review'].prompt, /does not exist yet/)
  assert.ok(agentCalls['r0-review'].prompt.includes(builtBody))
  assert.doesNotMatch(agentCalls['r0-review'].prompt, /gh pr view/)
})

test('a Codex courier brief carries the builder body while no pull request exists', async () => {
  const { agentCalls } = await runLane({ ...builtLane, risk: 'material' }, { build: built, 'r0-review': APPROVE })
  const { brief } = courierBriefOf(agentCalls['r0-gate'].prompt)
  assert.ok(brief.includes(builtBody))
  assert.doesNotMatch(agentCalls['r0-gate'].prompt, /gh pr view/)
})

test('a fixer before the pull request exists returns an amended body that the review and the opened pull request carry', async () => {
  const amended = 'Ran the lane tests; the doc fix changes what the proof says.'
  const { agentCalls, pullBody } = await runLane(builtLane, {
    build: built, 'r0-review': { verdict: 'REVISE', blocking: [docsFinding], followups: [] }, 'fix-1': { ...resumeFix, files: ['README.md'], body: amended },
    'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip),
  })
  assert.ok(agentCalls['r1-review'].prompt.includes(amended))
  assert.ok(pullBody.includes(amended))
  assert.ok(!pullBody.includes(builtBody))
})

test('a tip-only run opens with the item lines and names the lane record as its proof', async () => {
  const { pullBody } = await runLane(tipOnly, reviewApproved)
  assert.match(pullBody, /^Work-Item: #1\nCloses #1\n\n.*lane record/)
})

for (const [form, args, answers] of runFormsWithoutPull) {
  test(`a run started with ${form} opens the pull request once, after the approving review and before the first CI read, with the item title and the body file`, async () => {
    const { result, launchedAgents, createdPulls, checkedPulls, pullBody } = await runLane(args, answers)
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.equal(result.pr, OPENED_PULL)
    assert.equal(createdPulls.length, 1)
    assert.match(createdPulls[0], /^pr create --head b --title The item title --body-file \S+pr-body\.md$/)
    assert.deepEqual(checkedPulls, Array(2).fill(`check ${OPENED_PULL}`))
    assert.ok(pullBody.startsWith('Work-Item: #1\nCloses #1\n'))
    assert.ok(launchedAgents.indexOf('r0-review') < launchedAgents.indexOf('open'))
    assert.ok(launchedAgents.indexOf('open') < launchedAgents.indexOf('ci-0'))
  })
}

for (const [form, args, answers, ciCheckError = lastChild] of [
  ['the run that opens the pull request', builtLane, { ...builtApproved, open: { check_error: lastChild } }],
  ['a run started with pr and tip', resumeArgs, reviewApproved],
  ['a run whose ci step gets no aco check answer (HTTP 502) after the open step saw the refusal', builtLane, { ...builtApproved, open: { check_error: lastChild } }, 'ERROR: HTTP 502'],
]) {
  test(`${form} reaches ready-to-land when aco check refuses only the unclosed parent, and names that parent before the landing`, async () => {
    const { result, launchedAgents } = await runLane(args, { ...answers, 'ci-read-0': { check_error: ciCheckError } })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.ok(launchedAgents.includes('e2e-0'))
    const actions = result.requiredHeadActions
    const parentAction = actions.findIndex(action => action.includes('`Closes o/n#231`') && action.includes(`\`aco check ${result.pr}\``))
    assert.ok(parentAction >= 0 && parentAction < actions.findIndex(action => action.includes('aco land')), actions.join('\n'))
    assert.ok(!actions.some(action => /read failed/.test(action)))
  })
}

// A red that only quality's door can merge; the fake door refuses it.
const redVerdictCi = ciAnswer([{ ...check(required, 'fail'), link: verdictLink }], { green: false, failing: verdictFailing, base_log: declaredOnly })
const untested = { ...builtLane, e2e: undefined, e2eNone: 'nothing runs' }

const redCheckCi = ciAnswer([check(required, 'pass'), check('Node: tests', 'fail')], { green: false, failing: [redOnHead('Node: tests')] })
const pendingCi = ciAnswer([check(required, 'pending')], { green: false })
const disputedCheck = { head: resumeTip, mergeResolvedLaneConflict: false, files: [], regression: [], blocked: false, disputed: [{ finding: 1, where: 'Node: tests', text: 'red', counterEvidence: 'passes on main' }] }

for (const [name, stage, ciAnswers] of [
  ['at ci for pending checks', 'ci', { 'ci-0': pendingCi, 'ci-read-0': { check_error: lastChild }, 'ci-1': pendingCi, 'ci-read-1': { check_error: lastChild } }],
  ['at ci for an unreachable GitHub', 'ci', { 'ci-read-0': { network_error: 'Could not resolve host: api.github.com', network_fails: 'always' } }],
  ['at ci on a refusal of the merge door', 'ci', { 'ci-0': redVerdictCi, 'ci-read-0': { check_error: lastChild } }],
  ['at fix for a disputed CI-only batch', 'fix', { 'ci-0': redCheckCi, 'ci-read-0': { check_error: lastChild }, 'fix-1': disputedCheck }],
]) {
  test(`an awaiting-head result ${name} names the unclosed parent before the landing`, async () => {
    const { result } = await runLane(untested, { ...builtApproved, open: { check_error: lastChild }, ...ciAnswers }, noWait)
    assert.deepEqual([result.status, result.stage], ['awaiting-head', stage], result.reason)
    assert.match(result.requiredHeadActions[0], /`Closes o\/n#231`/)
    assert.match([result.reason, ...result.requiredHeadActions.slice(1)].join('\n'), /landing run/)
  })
}

const reopenedSibling = `REFUSED: pull request #${OPENED_PULL} leaves parent o/n#231 open with 1 other child, whose body carries no Next line`

for (const [answer, ciRead, asksForCheck] of [
  ['passes', {}, false],
  ['refuses for another reason', { 'ci-read-0': { check_error: reopenedSibling } }, true],
]) {
  test(`a later aco check that ${answer} drops the parent seen at the open step`, async () => {
    const { result } = await runLane(builtLane, { ...builtApproved, open: { check_error: lastChild }, ...ciRead })
    assert.equal(result.status, 'ready-to-land', result.reason)
    const actions = result.requiredHeadActions
    assert.ok(!actions.some(action => action.includes('o/n#231')), actions.join('\n'))
    assert.equal(actions.some(action => /aco check read failed/.test(action)), asksForCheck, actions.join('\n'))
  })
}

test('a run started with pr and tip opens nothing', async () => {
  const { result, launchedAgents, createdPulls } = await runLane(resumeArgs, reviewApproved)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(!launchedAgents.includes('open'))
  assert.deepEqual(createdPulls, [])
})

test('an open pull request of the branch is adopted, not duplicated, and checked', async () => {
  const { result, createdPulls, checkedPulls } = await runLane(tipOnly, { ...reviewApproved, open: { open_pulls: [5] } })
  assert.equal(result.pr, 5)
  assert.deepEqual([createdPulls, checkedPulls], [[], ['check 5', 'check 5']])
})

test('a proof text naming a temporary path does not stop the adoption of an open pull request, since no body is posted', async () => {
  const { result, createdPulls } = await runLane(builtLane, { ...builtApproved, build: { ...built, body: `The log is ${os.tmpdir()}/lane-run/out.log` }, open: { open_pulls: [5] } }, noWait)
  assert.deepEqual([result.pr, createdPulls], [5, []])
})

for (const [name, scenario, reason, branchPull] of [
  ['a refused gh pr create', { create_code: 1, create_error: 'HTTP 502' }, /gh pr create exited 1: HTTP 502/],
  ['an unreadable item title', { item_code: 1, item_error: 'HTTP 404: Not Found' }, /reading the item title exited 1/],
  ['an unreachable forge', { network_error: 'Could not resolve host: api.github.com', network_fails: 'always' }, /unreachable/],
  ['an unreadable pull request list', { list_code: 1, list_error: 'HTTP 500' }, /listing the pull requests of the branch exited 1: HTTP 500/],
  ['an open agent that returned no result', null, /the open step returned no result/],
  ['an open agent that printed no relay line', { printed: 'fatal: not a git repository' }, /the open step .*not a relay line/],
  ['an aco check refusal', { check_error: refusal }, new RegExp(`aco check ${OPENED_PULL} refused.*${refusal}`)],
  ['an aco check refusal of closing a parent that still holds a slice row', { check_error: `REFUSED: pull request #${OPENED_PULL} closes parent o/n#231 although its body still holds an uncut slice row; cut it or delete the row first` }, /aco check \d+ refused.*uncut slice row/],
  ['an unreadable list after the branch step found the pull request', { list_code: 1, list_error: 'HTTP 500' }, /listing the pull requests of the branch exited 1: HTTP 500/, 5],
]) {
  test(`${name} stops awaiting-head at open with the command to run and the resume that reads what exists`, async () => {
    const found = branchPull ? { branch: { open_pulls: [branchPull] } } : {}
    const { result, launchedAgents } = await runLane(builtLane, { ...builtApproved, ...found, open: scenario }, noWait)
    const pr = branchPull ?? (scenario?.check_error ? OPENED_PULL : null)
    assert.deepEqual([result.status, result.stage, result.pr], ['awaiting-head', 'open', pr])
    assert.match(result.reason, reason)
    const repair = pr ? new RegExp(`Pull request #${pr} exists: edit its body`) : /gh pr create --head b --title "\$\(gh issue view 1 --json title --jq \.title\)" --body-file \S+pr-body\.md/
    assert.match(result.reason, repair)
    if (pr) assert.doesNotMatch(result.reason, /gh pr create/)
    assert.match(result.reason, pr ? new RegExp(`start a new run with pr ${pr} and tip ${resumeTip}`) : new RegExp(`open it by hand[\\s\\S]*start a new run with pr and tip, or with tip ${resumeTip} alone so that the lane opens it`, 'i'))
    assert.deepEqual(result.resume, pr ? { pr, tip: resumeTip } : { tip: resumeTip })
    assert.ok(!launchedAgents.includes('ci-0'))
  })
}

test('a blocked fixer before the pull request exists hands back a tip resume with the go-on line asking for the head', async () => {
  const { result } = await runLane(builtLane, { build: built, 'r0-review': { verdict: 'REVISE', blocking: [defectWithoutDraft], followups: [] }, 'fix-1': { ...resumeFix, printed: '', blocked: true, blockedReason: 'the brief is contradictory' } })
  assert.deepEqual([result.status, result.stage], ['escalated', 'fix'])
  assert.equal(result.resume.pr, undefined)
  assert.deepEqual(result.resume.fixFirst, [defectWithoutDraft])
  assert.ok(result.requiredHeadActions.some(action => goOnLine.test(action) && /current head as tip/.test(action)))
})

test('a stop before the approval hands back a resume without a pull request', async () => {
  const { result, createdPulls } = await runLane(builtLane, { build: built, 'scope-0': { network_stdout: JSON.stringify({ reason: 'unreachable' }), network_error: 'aco: forge unreachable', network_fails: 'always' } }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'scope'])
  assert.deepEqual(result.resume, { tip: resumeTip })
  assert.deepEqual(createdPulls, [])
})

for (const [name, repo, suffix] of [['plain', undefined, ''], ['on another repository', 'o/n', ''], ['followed by a zero-width space', 'o/n', '\u200b'], ['followed by a further line', undefined, '\nA further line']]) {
  test(`the number of a created pull request whose URL is printed ${name} is read and checked`, async () => {
    const { result, checkedPulls } = await runLane({ ...tipOnly, repo }, { ...reviewApproved, open: { created_pull: 100, create_suffix: suffix } })
    assert.equal(result.pr, 100, result.reason)
    assert.deepEqual(checkedPulls, ['check 100', 'check 100'])
  })
}

test('a create that exits 0 but prints no pull request number ends awaiting the head at open', async () => {
  const { result, checkedPulls } = await runLane(tipOnly, { ...reviewApproved, open: { created_pull: '' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'open'])
  assert.match(result.reason, /gh pr create printed no pull request number/)
  assert.deepEqual(checkedPulls, [])
})

test('the opened pull request drops classification and closing lines the proof text repeats and keeps prose that mentions the issue', async () => {
  const proof = 'Work-Item: #1\nCloses #1\nNo-Item: none\nRan the tests; this fixes the bug that item #1 describes.'
  const { pullBody } = await runLane(builtLane, { build: { ...built, body: proof }, ...reviewApproved })
  assert.equal(pullBody.trimEnd(), 'Work-Item: #1\nCloses #1\n\nRan the tests; this fixes the bug that item #1 describes.')
})

// The launcher finds its transcript under the home directory, so the home the printer screens against is set in its source; the temporary directory is the one the harness's own files live in.
const leakingPaths = [
  ['the system temporary directory', `${os.tmpdir()}/lane-run/out.log`, noWait],
  ['the home directory', `${homeProbe}/out.log`, withHome],
]

for (const [place, leakingPath, options] of leakingPaths) {
  test(`a proof text naming a path under ${place} posts no pull request and stops awaiting-head at open naming the line`, async () => {
    const leaking = `Ran the tests.\nThe log is ${leakingPath}`
    const { result, createdPulls, pullBody } = await runLane(builtLane, { ...builtApproved, build: { ...built, body: leaking } }, options)
    assert.deepEqual([result.status, result.stage, result.pr], ['awaiting-head', 'open', null])
    assert.match(result.reason, /names a local path.*line \d+: The log is /)
    assert.doesNotMatch(result.reason, /gh pr create --head/)
    assert.deepEqual(result.resume, { tip: resumeTip })
    assert.deepEqual([createdPulls, pullBody], [[], null])
  })
}

test('a proof text naming the worktree by its absolute path opens the pull request with the repository-relative path', async () => {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-worktree-'))
  try {
    const { result, pullBody } = await runLane({ ...builtLane, worktree }, { ...builtApproved, build: { ...built, body: `Ran ${worktree}/plugins/atelier/lane/printer.py.` } }, withWorktree)
    assert.notEqual(result.stage, 'open')
    assert.match(pullBody, /Ran plugins\/atelier\/lane\/printer\.py\./)
    assert.ok(!pullBody.includes(worktree))
  } finally {
    fs.rmSync(worktree, { recursive: true, force: true })
  }
})
