// Drives the scope and sync steps' printer against real git and a temp bare remote, with a fake aco, through the lane's own checks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { runLane, copiedWith, withoutEmpty, withoutEmptyEntries, noWait, partReplaced, runCommandLine, installFake, FAKE_ACO, resumedLane, resumeArgs, resumeTip, resumeFix, defectWithoutDraft, finding, reachesTheEnd, greenCi, APPROVE, PASS, resumeFixedTip, tidy, unchangedFix, satisfied, builtLane } from './lane_workflow_harness.mjs'

const BRANCH = 'lane'
const LONGEST_PATH_COMPONENT = 255

// Every test owns a temp tree. PATH, HOME and the git configuration are set in the child environment only, so the
// operator's configuration never reaches git and the test never changes the process environment.
function laneRepository(t, { onMain = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-relay-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  installFake(bin, 'aco', FAKE_ACO)
  fs.mkdirSync(path.join(root, 'home'))
  fs.writeFileSync(path.join(root, 'gitconfig'), '')
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: path.join(root, 'home'), GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Lane Test', GIT_AUTHOR_EMAIL: 'lane@example.invalid', GIT_COMMITTER_NAME: 'Lane Test', GIT_COMMITTER_EMAIL: 'lane@example.invalid',
  }
  const git = (cwd, ...gitArgs) => execFileSync('git', gitArgs, { cwd, env, encoding: 'utf8' }).trim()
  const remote = path.join(root, 'remote.git')
  git(root, 'init', '--bare', '-b', 'main', remote)
  const commitIn = (worktree, name) => {
    fs.writeFileSync(path.join(worktree, name), name)
    git(worktree, 'add', name)
    git(worktree, 'commit', '-m', name)
    return git(worktree, 'rev-parse', 'HEAD')
  }
  const worktree = path.join(root, 'work')
  git(root, 'init', '-b', onMain ? 'main' : BRANCH, worktree)
  git(worktree, 'remote', 'add', 'origin', remote)
  if (onMain) {
    commitIn(worktree, 'base-file')
    git(worktree, 'push', 'origin', 'main')
    git(worktree, 'checkout', '-b', BRANCH)
  }
  const tip = commitIn(worktree, 'lane-file')
  const advanceMain = (name, content = name) => {
    const other = path.join(root, `main-${name}`)
    git(root, 'clone', remote, other)
    fs.writeFileSync(path.join(other, name), content)
    git(other, 'add', name)
    git(other, 'commit', '-m', name)
    git(other, 'push', 'origin', 'main')
  }
  return { root, env, git, remote, commitIn, advanceMain, worktree, tip }
}

// The scope step's agent answers by running the command line it was handed, in the lane's real worktree.
const agentRunning = (lane, acoPrints, printedLines = [], briefExtras = {}) => (prompt) => {
  const env = { ...lane.env, FAKE_BRIEF_OUTPUT: JSON.stringify({ outside_claim: acoPrints, ...briefExtras }) }
  const printed = runCommandLine(prompt.split('\n').at(-1), { cwd: os.tmpdir(), env })
  printedLines.push(printed)
  return { printed }
}

// The sync step's agent does what its prompt says with real git, then runs the relay line it was handed.
const syncAgentRunning = (lane) => (prompt) => {
  const inWorktree = (...gitArgs) => lane.git(lane.worktree, ...gitArgs)
  inWorktree('fetch', 'origin')
  const containsMain = spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD'], { cwd: lane.worktree, env: lane.env }).status === 0
  let note
  if (!containsMain) {
    try {
      inWorktree('merge', 'origin/main', '-m', 'merge main')
      inWorktree('push', 'origin', BRANCH)
    } catch {
      inWorktree('merge', '--abort')
      note = 'conflict in lane-file'
    }
  }
  return { printed: runCommandLine(prompt.split('\n').at(-1), { cwd: os.tmpdir(), env: lane.env }), ...(note && { note }) }
}

const laneArgs = (lane) => ({ ...resumedLane, item: 7, worktree: lane.worktree, branch: BRANCH, scratch: lane.root, pr: 1, tip: lane.tip })
const runScopeStep = (lane, acoPrints, printedLines, briefExtras) => runLane(laneArgs(lane), { 'scope-resume': agentRunning(lane, acoPrints, printedLines, briefExtras) })
const remoteTip = (lane) => lane.git(lane.remote, 'rev-parse', `refs/heads/${BRANCH}`)

test('AC-scope-relay: the printer pushes the lane tip to a real remote and the lane goes on to review, fresh and repeated', async (t) => {
  const lane = laneRepository(t)
  for (const run of ['fresh', 'repeated']) {
    const { result, launchedAgents } = await runScopeStep(lane, [])
    assert.equal(remoteTip(lane), lane.tip, run)
    assert.ok(launchedAgents.includes('r0-review'), `${run}: ${launchedAgents.join()} ${result.reason}`)
  }
})

test('AC-relay-defaults: the scope line leaves off the exit code 0 and the empty list it would print', async (t) => {
  const lane = laneRepository(t)
  const printedLines = []
  const { result } = await runScopeStep(lane, [], printedLines)
  const { push, brief, outside_claim: outsideClaim } = JSON.parse(printedLines[0]).v
  assert.deepEqual([brief, push.code, outsideClaim], [undefined, undefined, undefined])
  assert.notEqual(result.stage, 'scope', result.reason)
})

test('AC-scope-relay: a rejected push stops the lane at push quoting git, and the remote branch stays as it was', async (t) => {
  const lane = laneRepository(t)
  const other = path.join(lane.root, 'other')
  lane.git(lane.root, 'clone', lane.remote, other)
  lane.git(other, 'checkout', '-b', BRANCH)
  const foreignTip = lane.commitIn(other, 'foreign-file')
  lane.git(other, 'push', 'origin', BRANCH)
  const { result, launchedAgents } = await runScopeStep(lane, [])
  assert.deepEqual([result.status, result.stage], ['failed', 'push'])
  assert.match(result.reason, /rejected/)
  assert.ok(!launchedAgents.some(label => label.includes('review')))
  assert.equal(remoteTip(lane), foreignTip)
})

const passedOutside = (result) => result.history.find(entry => entry.by === 'scope' && entry.passedOutside)?.outside

test('AC-scope-relay: paths outside the claim that aco prints pass the scope check and reach the history as the list', async (t) => {
  const lane = laneRepository(t)
  const { result } = await runScopeStep(lane, ['src/other.py'])
  assert.deepEqual(passedOutside(result), ['src/other.py'])
})

test('AC-lane-shared: a lane_shared entry does not change outside_claim', async (t) => {
  const lane = laneRepository(t)
  const briefExtras = { claim: { lane_shared: [{ path: 'quality/baseline.toml', tracked: true }] } }
  const { result } = await runScopeStep(lane, ['quality/baseline.toml'], [], briefExtras)
  assert.deepEqual(passedOutside(result), ['quality/baseline.toml'])
})

test('AC-scope-relay: a null outside_claim stops the lane without a live claim', async (t) => {
  const lane = laneRepository(t)
  const { result } = await runScopeStep(lane, null)
  assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
  assert.match(result.reason, /no live claim/)
})

test('AC-scope-relay: the JS checksum accepts the printer line for a non-ASCII path', async (t) => {
  const lane = laneRepository(t)
  const paths = ['docs/ünï-日本語.md', 'emoji/😀 file.md']
  const printedLines = []
  const { result } = await runScopeStep(lane, paths, printedLines)
  assert.match(printedLines[0], /\\u00fc/, 'the printer escapes non-ASCII text')
  assert.deepEqual(passedOutside(result), paths)
})

test('AC-scope-relay: the printer text holds no single quote, so the shell passes it as one argument', async (t) => {
  const lane = laneRepository(t)
  const { agentCalls } = await runLane(laneArgs(lane), { 'scope-resume': agentRunning(lane, []) })
  const commandLine = agentCalls['scope-resume'].prompt.split('\n').at(-1)
  assert.match(commandLine, new RegExp(`^cd '${lane.worktree}' && python3 -c '[^']+' scope 7 '${BRANCH}' 'scope-resume-${lane.tip}'$`))
})

test('AC-review-schema-quotes: the Codex schema text holds no single quote, so the shell passes it as one argument', async () => {
  const { agentCalls } = await runLane({ ...resumedLane, risk: 'material' }, { 'r0-review': APPROVE })
  assert.match(agentCalls['r0-gate'].prompt, /printf %s '[^']+' > \S+-schema\.json/)
})

test('AC-scope-relay: fifty of the longest paths stay one line the lane accepts, and a longer list is capped at fifty', async (t) => {
  const lane = laneRepository(t)
  const longPath = (index) => `${String(index).padStart(3, '0')}${'x'.repeat(LONGEST_PATH_COMPONENT - 3)}/${'y'.repeat(LONGEST_PATH_COMPONENT)}`
  const printedLines = []
  const { result } = await runScopeStep(lane, Array.from({ length: 60 }, (_, index) => longPath(index)), printedLines)
  assert.equal(printedLines[0].includes('\n'), false)
  assert.equal(result.outside.length, 50)
  assert.match(result.reason, /and 10 more/)
  t.diagnostic(`worst-case printed line: ${printedLines[0].length} characters`)
  assert.ok(printedLines[0].length < 40000, String(printedLines[0].length))
})

// A fix batch merges origin/main on top of the lane tip, so HEAD at the scope check is a merge whose first parent is the tip.
const mergeIntoWorktree = (lane, ref) => lane.git(lane.worktree, 'merge', ref, '-m', 'merge', '--no-ff')

test('AC-scope-adopts-main-merge: a clean merge of origin/main on top of the tip passes the scope check and the lane goes on from it, fresh and repeated', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('main-file')
  lane.git(lane.worktree, 'fetch', 'origin')
  mergeIntoWorktree(lane, 'origin/main')
  const head = headOf(lane)
  for (const run of ['fresh', 'repeated']) {
    const { result, launchedAgents } = await runScopeStep(lane, [])
    assert.equal(remoteTip(lane), head, run)
    assert.ok(launchedAgents.includes('r0-review'), `${run}: ${launchedAgents.join()} ${result.reason}`)
  }
})

test('AC-scope-adopts-main-merge: a merge of a branch that is not in origin/main still stops the lane at push', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.git(lane.worktree, 'checkout', '-b', 'side', 'main')
  lane.commitIn(lane.worktree, 'side-file')
  lane.git(lane.worktree, 'checkout', BRANCH)
  mergeIntoWorktree(lane, 'side')
  const { result, launchedAgents } = await runScopeStep(lane, [])
  assert.deepEqual([result.status, result.stage], ['failed', 'push'])
  assert.ok(!launchedAgents.some(label => label.includes('review')))
})

test('AC-scope-adopts-main-merge: a pushed commit that is not a merge on top of the tip still stops the lane at push', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.commitIn(lane.worktree, 'unreported-file')
  const { result } = await runScopeStep(lane, [])
  assert.deepEqual([result.status, result.stage], ['failed', 'push'])
})

test('AC-scope-line-no-brief-text: a brief whose output starts with non-ASCII puts none of its text on the relay line, and the lane goes on', async (t) => {
  const lane = laneRepository(t)
  const printedLines = []
  const { result, launchedAgents } = await runScopeStep(lane, [], printedLines, { title: '\u201equoted title' })
  assert.doesNotMatch(printedLines[0], /quoted|u201e/)
  assert.ok(launchedAgents.includes('r0-review'), `${launchedAgents.join()} ${result.reason}`)
})

const runSyncStep = (lane) => runLane(laneArgs(lane), { sync: syncAgentRunning(lane), 'scope-resume': agentRunning(lane, []) })
const headOf = (lane) => lane.git(lane.worktree, 'rev-parse', 'HEAD')

test('AC-sync-relay-real-git: incident 3, a lane that already contains origin/main with a commit on top, carries its own head to the push', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('main-file')
  lane.git(lane.worktree, 'fetch', 'origin')
  lane.git(lane.worktree, 'merge', 'origin/main', '-m', 'merge main')
  lane.commitIn(lane.worktree, 'lane-file-two')
  const head = headOf(lane)
  const mergeBase = lane.git(lane.worktree, 'merge-base', 'origin/main', 'HEAD')
  assert.notEqual(head, mergeBase)
  const { agentCalls, launchedAgents } = await runSyncStep(lane)
  assert.ok(launchedAgents.includes('r0-review'), launchedAgents.join())
  assert.ok(agentCalls['scope-resume'].prompt.endsWith(` 'scope-resume-${head}'`), agentCalls['scope-resume'].prompt)
  assert.equal(remoteTip(lane), head)
  assert.equal(headOf(lane), head)
})

test('AC-sync-relay-real-git: a clean merge of origin/main makes the merge commit the lane tip, pushed to the remote, fresh and repeated', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('main-file')
  for (const run of ['fresh', 'repeated']) {
    const { agentCalls, launchedAgents } = await runSyncStep(lane)
    const head = headOf(lane)
    assert.equal(lane.git(lane.worktree, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3, `${run}: HEAD is a merge commit`)
    assert.ok(launchedAgents.includes('r0-review'), `${run}: ${launchedAgents.join()}`)
    assert.ok(agentCalls['scope-resume'].prompt.endsWith(` 'scope-resume-${head}'`), run)
    assert.equal(remoteTip(lane), head, run)
  }
})

test('AC-sync-relay-real-git: a real conflict the agent aborts reaches a fixer as a mergeable finding naming the path, with the lane head unchanged', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('lane-file', 'main wrote this file too')
  const { agentCalls, launchedAgents } = await runSyncStep(lane)
  assert.deepEqual(launchedAgents.slice(0, 2), ['sync', 'fix-1'])
  assert.match(agentCalls['fix-1'].prompt, /mergeable — the lane conflicts with origin\/main in lane-file\n/)
  assert.equal(headOf(lane), lane.tip)
  assert.equal(lane.git(lane.worktree, 'status', '--porcelain'), '')
})

test('AC-sync-relay-real-git: a real conflict only in a ledger the sync could not resolve still escalates at sync', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('lane-file', 'main wrote this file too')
  const { result, launchedAgents } = await runLane({ ...laneArgs(lane), ledgers: ['lane-file'] }, { sync: syncAgentRunning(lane) })
  assert.deepEqual([result.status, result.stage, result.reason], ['escalated', 'sync', 'conflict in lane-file'])
  assert.deepEqual(launchedAgents, ['sync'])
})

test('AC-sync-relay-real-git: a scope printer line that carries the sync nonce ends the lane as failed at sync quoting the line', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const scopePrinterAnswer = (prompt) => {
    const syncCommandLine = prompt.split('\n').at(-1)
    const scopeCommandLine = syncCommandLine.replace(/ sync ('sync-[0-9a-f]+')$/, ` scope 7 '${BRANCH}' $1`)
    return { printed: runCommandLine(scopeCommandLine, { cwd: os.tmpdir(), env: { ...lane.env, FAKE_BRIEF_OUTPUT: JSON.stringify({ outside_claim: [] }) } }) }
  }
  const { result, launchedAgents } = await runLane(laneArgs(lane), { sync: scopePrinterAnswer })
  assert.deepEqual([result.status, result.stage], ['failed', 'sync'])
  assert.match(result.reason, /the printed line: \{"crc":/)
  assert.deepEqual(launchedAgents, ['sync', 'sync-reread'])
})

// The fixer does what its prompt says with real git, then runs the relay line it was handed last.
const fixerAgentRunning = (lane, work) => (prompt) => {
  work()
  const printed = runCommandLine(prompt.split('\n').at(-1), { cwd: os.tmpdir(), env: lane.env })
  return { mergeResolvedLaneConflict: false, files: ['fix-file'], disputed: [], blocked: false, regression: [], printed }
}
const mergeMain = (lane) => {
  lane.git(lane.worktree, 'fetch', 'origin')
  lane.git(lane.worktree, 'merge', 'origin/main', '-m', 'merge main')
}
const runFixStep = (lane, work) => runLane({ ...laneArgs(lane), fixFirst: [defectWithoutDraft] }, { sync: syncAgentRunning(lane), 'fix-1': fixerAgentRunning(lane, work), 'scope-1': agentRunning(lane, []) })
// What the reviewers run to see the fixer's delta, taken from the prompt they were handed and run in the lane's worktree.
const reviewedDelta = (lane, prompt) => lane.git(lane.worktree, ...prompt.match(/git (log -p --first-parent --remerge-diff [0-9a-f]+\.\.[0-9a-f]+)/)[1].split(' '))

const fixThenMerge = (lane) => () => {
  lane.commitIn(lane.worktree, 'fix-file')
  lane.advanceMain('main-file')
  mergeMain(lane)
}
const mergeThenFix = (lane) => () => {
  lane.advanceMain('main-file')
  mergeMain(lane)
  lane.commitIn(lane.worktree, 'fix-file')
}
const mergeWithEvilEdit = (lane) => () => {
  lane.commitIn(lane.worktree, 'fix-file')
  lane.advanceMain('main-file')
  lane.git(lane.worktree, 'fetch', 'origin')
  lane.git(lane.worktree, 'merge', '--no-commit', '--no-ff', 'origin/main')
  fs.writeFileSync(path.join(lane.worktree, 'lane-file'), 'evil lane edit')
  lane.git(lane.worktree, 'add', 'lane-file')
  lane.git(lane.worktree, 'commit', '-m', 'merge main')
}

const mergeCarryingTheFix = (lane) => () => {
  lane.advanceMain('main-file')
  lane.git(lane.worktree, 'fetch', 'origin')
  lane.git(lane.worktree, 'merge', '--no-commit', '--no-ff', 'origin/main')
  fs.writeFileSync(path.join(lane.worktree, 'fix-file'), 'the fix inside the merge')
  lane.git(lane.worktree, 'add', 'fix-file')
  lane.git(lane.worktree, 'commit', '-m', 'merge main')
}

const fixShapes = [
  ['AC-merge-carrying-fix-real-git: a merge of main that also holds the fix', mergeCarryingTheFix, /\+the fix inside the merge/],
  ['AC-fix-then-merge-real-git: a fix commit followed by a merge of main', fixThenMerge, /diff --git a\/fix-file/],
  ['AC-merge-then-fix-real-git: a merge of main followed by a fix commit', mergeThenFix, /diff --git a\/fix-file/],
  ['AC-evil-merge-real-git: a merge of main amended with an extra lane edit', mergeWithEvilEdit, /\+evil lane edit/],
]

for (const [what, workFor, shown] of fixShapes) {
  test(`${what} reaches the delta review, which shows the lane's own change and never main's clean changes`, async (t) => {
    const lane = laneRepository(t, { onMain: true })
    const { agentCalls, launchedAgents } = await runFixStep(lane, workFor(lane))
    assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
    const delta = reviewedDelta(lane, agentCalls['r1-review'].prompt)
    assert.match(delta, shown)
    assert.doesNotMatch(delta, /main-file/)
  })
}

test('AC-merge-only-real-git: a fixer that only merged main fixes nothing for a review finding, and no review starts', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const { result, launchedAgents } = await runFixStep(lane, () => { lane.advanceMain('main-file'); mergeMain(lane) })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.match(result.reason, /^the fixer only merged main and fixed nothing/)
  assert.equal(result.tip, lane.git(lane.worktree, 'rev-parse', 'HEAD'))
  assert.ok(!launchedAgents.includes('r1-review'))
})

// The lane starts sync and scope through laneRelay, and a crash of it stops the lane at the step that asked.
const builtAnswer = { pr: 2, tip: 'abcdef1', blocked: false }

test('a relay part that throws fails a resumed lane at sync and a built lane at scope, naming the error', async () => {
  const throwing = { transform: partReplaced('laneRelay', "if (!['branch', 'begin'].includes(A.step)) throw new Error('the child exploded')") }
  const resumed = await runLane(resumedLane, {}, throwing)
  assert.deepEqual([resumed.result.status, resumed.result.stage], ['failed', 'sync'])
  assert.match(resumed.result.reason, /the child exploded/)
  assert.doesNotMatch(resumed.result.reason, /the printed line/)
  const built = await runLane(builtLane, { build: builtAnswer }, throwing)
  assert.deepEqual([built.result.status, built.result.stage], ['failed', 'scope'])
  assert.match(built.result.reason, /the child exploded/)
  assert.doesNotMatch(built.result.reason, /the printed line/)
})

// The re-read: an unreadable relay line is read once more by a printer-only agent before the lane fails.
const JUNK = { printed: '{"crc":"pending","v":"pending"}' }
const syncFails = (rereads) => runLane(resumedLane, { sync: JUNK, ...rereads })
const reread = (result) => result.launchedAgents.filter(label => label.endsWith('-reread'))

test('AC-relay-reread: a good re-read replaces the unreadable line and the lane goes on, with the re-read agent holding only the printer command and the copy options', async () => {
  const run = await syncFails({ 'sync-reread': {} })
  assert.deepEqual(reread(run), ['sync-reread'])
  assert.ok(run.launchedAgents.includes('r0-review'), run.launchedAgents.join())
  const { prompt, options } = run.agentCalls['sync-reread']
  assert.equal(prompt.split('\n').length, 3, prompt)
  assert.match(prompt.split('\n')[1], /^run this one command line exactly as written/)
  assert.equal(options.agentType, run.agentCalls.sync.options.agentType)
  assert.equal(options.phase, run.agentCalls.sync.options.phase)
  assert.deepEqual(Object.keys(options.schema.properties), ['printed'])
  assert.deepEqual([options.model, options.effort], ['sonnet', 'low'])
  assert.deepEqual(run.result.routing.copy, { model: options.model, effort: options.effort })
})

test('AC-relay-reread: the re-read line is the printed line the lane quotes, and the first answer keeps its other fields', async () => {
  const run = await runLane(resumedLane, { sync: JUNK, 'sync-reread': { head: 'abcdef0', main_code: 1 } })
  assert.deepEqual([run.result.status, run.result.stage], ['escalated', 'sync'])
  assert.deepEqual(reread(run), ['sync-reread'])
  const fixed = await runLane({ ...resumedLane, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [], printed: JUNK.printed }, 'fix-1-reread': {} })
  assert.deepEqual(reread(fixed), ['fix-1-reread'])
  assert.ok(fixed.launchedAgents.includes('scope-1'), fixed.launchedAgents.join())
})

test('AC-relay-reread: a re-read that is unreadable too leaves the first problem and its line standing, and no third read starts', async () => {
  const run = await syncFails({ 'sync-reread': { printed: 'a second bad copy' } })
  assert.deepEqual([run.result.status, run.result.stage], ['failed', 'sync'])
  assert.match(run.result.reason, /is not a relay line/)
  assert.ok(run.result.reason.includes(JUNK.printed), run.result.reason)
  assert.ok(!run.result.reason.includes('a second bad copy'))
  assert.deepEqual(reread(run), ['sync-reread'])
})

test('AC-relay-reread: a re-read agent that returns no result leaves the first problem standing', async () => {
  const run = await syncFails({ 'sync-reread': null })
  assert.deepEqual([run.result.status, run.result.stage], ['failed', 'sync'])
  assert.ok(run.result.reason.includes(JUNK.printed), run.result.reason)
  assert.deepEqual(reread(run), ['sync-reread'])
})

test('AC-relay-reread: a readable line starts no re-read', async () => {
  const run = await runLane(resumedLane, {})
  assert.deepEqual(reread(run), [])
})

// The CI read: the relaying agent edits the checks.open of the printed line and keeps the printed CRC.
const withOpenChecks = (change) => (line) => {
  const [, crc, payload] = /^\{"crc":"(\w+)","v":(.*)\}$/.exec(line)
  const values = JSON.parse(payload)
  values.checks.open = change(values.checks.open)
  return `{"crc":"${crc}","v":${JSON.stringify(values)}}`
}
const listing = [{ name: 'quality / verdict', bucket: 'pass' }, { name: 'a', bucket: 'pass' }, { name: 'b', bucket: 'pass' }]
const redListing = [...listing, { name: 'c', bucket: 'fail' }, { name: 'd', bucket: 'pending' }]
const driveCiRead = (edit, checks = listing) => runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': { ...greenCi(resumeTip), checks }, 'ci-read-0': { edit } })
const swapFirstTwo = withOpenChecks(([first, second, ...rest]) => [second, first, ...rest])

test('AC-relay-list-order: a relay line whose checks.open entries were swapped verifies, with no re-read', async () => {
  const { result, launchedAgents } = await driveCiRead(swapFirstTwo, redListing)
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.doesNotMatch(result.reason, /relay line/)
  assert.deepEqual(reread({ launchedAgents }), [])
})

// The ci line as one run of a copying agent garbled it: the keys after nonce are gone, or view is renamed to video with a null.
const dropsKeysAfterNonce = copiedWith(({ head: _head, rules: _rules, runs: _runs, shared: _shared, view: _view, ...kept }) => kept)
const renamesView = copiedWith(({ view: _view, ...kept }) => ({ ...kept, video: null }))

test('AC-relay-reread: a ci line whose first copy lost the keys after nonce is read again and a red CI reaches the fixer', async () => {
  const run = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': { ...greenCi(resumeTip), checks: redListing }, 'ci-read-0': { edit: dropsKeysAfterNonce }, 'ci-read-0-reread': {} })
  assert.deepEqual(reread(run), ['ci-read-0-reread'])
  assert.ok(run.launchedAgents.some(label => label.startsWith('fix-')), run.launchedAgents.join())
})

// The printer leaves out the values equal to their default, so a copy that drops an empty list or a zero path count is the printed line.
const printedCiLine = async (edit) => {
  let printed
  const run = await driveCiRead((line) => { printed = line; return edit(line) })
  return { ...run, printed }
}
test('AC-relay-defaults: a ci line with no shared, changed or finding paths prints without those keys and reads green with no re-read', async () => {
  const { result, launchedAgents, printed } = await printedCiLine((line) => line)
  assert.doesNotMatch(printed, /"(shared|changed_index|paths)"/)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(reread({ launchedAgents }), [])
})

test('AC-relay-defaults: a printed line altered in a non-default value still fails its CRC check', async () => {
  const { result } = await driveCiRead(copiedWith(values => ({ ...values, shared: ['quality / sonar'] })), listing)
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /fails its CRC check/)
})

test('AC-relay-reread: a ci line copied with a renamed key by both agents fails its CRC and stops the lane at ci', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': { ...greenCi(resumeTip), checks: redListing }, 'ci-read-0': { edit: renamesView } })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /fails its CRC check/)
  assert.deepEqual(reread({ launchedAgents }), ['ci-read-0-reread'])
})

for (const [what, edit] of [
  ['a dropped entry', withOpenChecks(([, ...rest]) => rest)],
  ['a changed bucket', withOpenChecks(([first, ...rest]) => [{ ...first, bucket: 'pass' }, ...rest])],
  ['an entry replaced by null', withOpenChecks(([, ...rest]) => [null, ...rest])],
  ['the first and last entries replaced by null', withOpenChecks(([, ...rest]) => [null, ...rest.slice(0, -1), null])],
  ['the second entry replaced by null', withOpenChecks(([first, , ...rest]) => [first, null, ...rest])],
  ['a changed nonce', (line) => line.replace(/"nonce":"[^"]*"/, '"nonce":"other"')],
]) {
  test(`AC-relay-list-order: ${what} still fails the relay check`, async () => {
    const { result } = await driveCiRead(edit, redListing)
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line/)
  })
}

test('AC-relay-list-order: swapped entries with non-ASCII names verify', async () => {
  const names = [{ name: 'ünï / 日本語 😀', bucket: 'fail' }, ...redListing]
  const { result } = await driveCiRead(swapFirstTwo, names)
  assert.doesNotMatch(result.reason, /relay line/)
  assert.match(result.reason, /ünï \/ 日本語 😀/)
})

test('AC-relay-line-length: a green line of fourteen checks names no passing check and is read with no re-read', async () => {
  const many = Array.from({ length: 14 }, (_, n) => ({ name: `a long check name number ${n}`, bucket: 'pass' }))
  let printed
  const { result, launchedAgents } = await driveCiRead((line) => (printed = line), [...listing, ...many])
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(reread({ launchedAgents }), [])
  assert.doesNotMatch(printed, /a long check name/)
  assert.ok(printed.length < 400, `${printed.length} characters`)
  assert.doesNotMatch(printed, /"(view|runs)"/)
})

// The closing braces at the end of the CI line, where the payload's last entry is the nested view entry.
const withClosingBraces = (change) => (line) => line.replace(/\}+$/, (braces) => '}'.repeat(change(braces.length)))

for (const [what, change] of [['one more', (count) => count + 1], ['one fewer', (count) => count - 1]]) {
  test(`AC-relay-brace-count: a relay line with ${what} closing brace at its end verifies, with no re-read`, async () => {
    const { result, launchedAgents } = await driveCiRead(withClosingBraces(change))
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.deepEqual(reread({ launchedAgents }), [])
  })
}

for (const [what, edit] of [
  ['a brace added elsewhere', (line) => line.replace('"count":', '}"count":')],
  ['a changed value', (line) => line.replace('"count":', '"count":1')],
]) {
  test(`AC-relay-brace-count: ${what} still fails the relay check`, async () => {
    const { result } = await driveCiRead(edit)
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line/)
  })
}

test('AC-ci-printer-quotes: the ci printer text holds no single quote, so the shell passes it as one argument', async () => {
  const { agentCalls } = await driveCiRead((line) => line)
  const commandLine = agentCalls['ci-read-0'].prompt.split('\n').at(-1)
  assert.match(commandLine, /^cd '[^']*' && python3 -c '[^']+' ci 1 '[^']*' '[^']*' 'ci-0-[^']*'$/)
})

// A fixer line whose git commands failed: the lane stops at fix with the failed command named, before any judgement.
test('lane-relay-judgement: a fixer line whose git commands failed returns the failed command and no judgement, and does not throw', async () => {
  const { result } = await runLane({ ...resumedLane, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [], head_code: 128, main_code: 128 } })
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /reports a failed git command/)
})

// A red ci line of a real lane: many required contexts that pass, red checks of which some are red on main too, and findings in changed files.
const requiredContexts = Array.from({ length: 12 }, (_, index) => `quality / required check number ${index}`)
const sharedRed = ['quality / sonar', 'quality / codeql']
const findingPlaces = Array.from({ length: 8 }, (_, index) => `plugins/atelier/lane/module_${index}.js:${index + 10}`)
const redRun = (name, id) => ({ id, name, status: 'completed', conclusion: 'failure', completed_at: '2026-11-13T10:00:00Z' })
const realisticRed = (places = findingPlaces) => ({
  ...greenCi(resumeTip), green: false, failing: places.map(where => ({ ...finding(where, 'breaks a rule'), kind: 'defect' })),
  checks: [...requiredContexts.map(name => ({ name, bucket: 'pass' })), ...sharedRed.map(name => ({ name, bucket: 'fail' })), { name: 'Python: tests', bucket: 'fail' }],
  requiredChecks: requiredContexts, baseChecks: sharedRed.map(redRun), changedFiles: places.map(where => where.replace(/:\d+$/, '')),
})
const driveRealisticRed = (read, places, reread = {}) => runLane({ ...resumeArgs, foldIn: [tidy] }, { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'ci-0': realisticRed(places), 'ci-read-0': read, ...(read.edit && { 'ci-read-0-reread': reread }) })
const commandOf = (call) => call.prompt.split('\n').at(-1)
const pathsArgumentOf = (call) => /^cd '[^']*' && python3 -c '[^']+' ci \S+ '[^']*' '([^']*)' '[^']*'$/.exec(commandOf(call))[1]

test('AC-relay-line-length: a red line with twelve passing required contexts and eight findings names no passing context and stays short', async () => {
  let printed
  const { agentCalls } = await driveRealisticRed({ edit: (line) => (printed = line) })
  assert.doesNotMatch(printed, /required check number/)
  assert.ok(printed.length < 500, `${printed.length} characters: ${printed}`)
  assert.ok(!('ci-read-0-reread' in agentCalls))
})

// What a copier hands back of the intact line: the entries after nonce gone with the CRC of the whole line kept, or the text cut off in the middle.
const cutAfterNonce = copiedWith(({ paths: _paths, shared: _shared, ...kept }) => kept)
const cutInTheMiddle = (line) => line.slice(0, line.indexOf('"nonce"') + 20)

for (const [what, edit] of [['the entries after nonce gone', cutAfterNonce], ['the text cut off after the nonce key', cutInTheMiddle]]) {
  test(`AC-relay-reread: a red line copied with ${what} is read again with the printer command intact, and the own findings reach the fixer`, async () => {
    const { result, agentCalls, launchedAgents } = await driveRealisticRed({ edit })
    assert.deepEqual(launchedAgents.filter(label => label.endsWith('-reread')), ['ci-read-0-reread'])
    assert.equal(commandOf(agentCalls['ci-read-0-reread']), commandOf(agentCalls['ci-read-0']))
    assert.notEqual(result.stage, 'ci', result.reason)
    assert.match(agentCalls['fix-2'].prompt, /module_3\.js:13/)
  })

  test(`AC-relay-reread: a red line copied with ${what} by both reads fails its CRC check and the watcher's word is not used`, async () => {
    const { result } = await driveRealisticRed({ edit }, undefined, { edit })
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line (fails its CRC check|is not a relay line)/)
  })
}

const hostilePlaces = ['src/it\'s "q" $(touch pwned) `id` \\ \\u0027 ünï;rm.py:3', 'a b/c\td.py:4']

test('AC-ci-printer-quotes: finding paths with quotes, shell syntax, backslashes and non-ASCII reach the printer intact through an argument of unreserved characters', async () => {
  const { result, agentCalls, launchedAgents } = await driveRealisticRed({ edit: (line) => line }, hostilePlaces)
  assert.match(pathsArgumentOf(agentCalls['ci-read-0']), /^[A-Za-z0-9%._~\/,-]+$/)
  assert.ok(!launchedAgents.includes('ci-read-0-reread'), result.reason)
  assert.match(agentCalls['fix-2'].prompt, /touch pwned/)
})

const removalOfT = { finding: 1, test: 'removed_test.py', before: 'passed', after: 'passed', resolution: 'removed' }
const runRemovalStep = (lane, work, fixFirst, regression) => runLane({ ...laneArgs(lane), fixFirst }, {
  sync: syncAgentRunning(lane),
  'fix-1': (prompt) => ({ ...fixerAgentRunning(lane, work)(prompt), regression }),
  'scope-1': agentRunning(lane, []),
})

test('AC-removal-merge-real-git: a merge of main that changes the finding path is no removal the fixer made', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const { result, launchedAgents } = await runRemovalStep(lane, () => {
    lane.advanceMain('t.py')
    mergeMain(lane)
  }, [defectWithoutDraft], [removalOfT])
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.match(result.reason, /t\.py:1.*no diff/)
  assert.equal(result.tip, lane.git(lane.worktree, 'rev-parse', 'HEAD'))
  assert.ok(!launchedAgents.includes('r1-review'))
})

test('AC-removal-empty-path-real-git: a finding with an empty path ahead of a real one leaves the real one its own diff', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const emptyPath = { ...defectWithoutDraft, where: ':3' }
  const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => lane.commitIn(lane.worktree, 't.py'), [emptyPath, defectWithoutDraft], [{ ...removalOfT, finding: 2 }])
  assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
  assert.match(agentCalls['r1-review'].prompt, / -- t\.py \(/)
})

test('AC-removal-labelled-where-real-git: a removal finding whose where carries a parenthetical label leaves the raiser the fixer\'s diff', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const labelled = { ...defectWithoutDraft, where: 't.py:430 (second defaults test)' }
  const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => lane.commitIn(lane.worktree, 't.py'), [labelled], [removalOfT])
  assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
  assert.match(agentCalls['r1-review'].prompt, / -- t\.py \(/)
})

test('AC-removal-long-diff-real-git: a removal whose diff is long reaches the raiser as a command and a size, never as diff text', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => {
    fs.writeFileSync(path.join(lane.worktree, 't.py'), 'x = 1\n'.repeat(2000))
    lane.git(lane.worktree, 'add', 't.py')
    lane.git(lane.worktree, 'commit', '-m', 'long')
  }, [defectWithoutDraft], [removalOfT])
  assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
  const prompt = agentCalls['r1-review'].prompt
  assert.match(prompt, /git log -p --first-parent --remerge-diff [0-9a-f]+\.\.[0-9a-f]+ -- t\.py \(\d{5,} characters\)/)
  assert.ok(!prompt.includes('x = 1'))
})

const removalWheres = [
  ['AC-removal-path-before-text-real-git: a where that puts the path before free text after a comma', 't.py, test \'the guard\'', 't.py', /-- t\.py \(/],
  ['AC-removal-path-before-spec-id-real-git: a where that puts the path before a spec id after a space', 't.py ABRD-176', 't.py', /-- t\.py \(/],
  ['AC-removal-path-colon-symbol-real-git: a where that names a symbol after the path and a colon', 't.py:_name, test \'the guard\'', 't.py', /-- t\.py \(/],
  ['AC-removal-bare-file-colon-symbol-real-git: a where that is a bare file name with a symbol after a colon', 't.py:_name', 't.py', /-- t\.py \(/],
  ['AC-removal-single-word-check-name-real-git: a where that is one word without a slash or extension, such as CodeQL, is judged by the fixer\'s whole range', 'CodeQL', 'other.py', /\d+ characters, the whole range, because the finding names no path/],
  ['AC-removal-check-name-real-git: a where that is a CI check name is judged by the fixer\'s whole range', 'quality / verdict', 'other.py', /\d+ characters, the whole range, because the finding names no path/],
]

for (const [behaviour, where, committed, expected] of removalWheres) {
  test(`${behaviour} reaches the raiser with its removal`, async (t) => {
    const lane = laneRepository(t, { onMain: true })
    const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => lane.commitIn(lane.worktree, committed), [{ ...defectWithoutDraft, where }], [removalOfT])
    assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
    assert.match(agentCalls['r1-review'].prompt, expected)
  })
}

test('AC-removal-check-name-empty-range-real-git: a removal for a check name fails when the fixer committed nothing', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const { result } = await runRemovalStep(lane, () => {}, [{ ...defectWithoutDraft, where: 'SonarCloud Code Analysis' }], [removalOfT])
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /SonarCloud Code Analysis.*no diff/)
})

test('AC-push-by-name: the sync and fixer briefs push the lane branch by name and no lane brief has a bare git push', async () => {
  const { agentCalls: clean } = await runLane(resumeArgs)
  const { agentCalls: ledger } = await runLane({ ...resumeArgs, ledgers: ['LEDGER.md'] })
  const { agentCalls: fixed } = await runLane({ ...resumeArgs, risk: 'material', fixFirst: [{ ...finding('x.py', 'fix it'), evidence: 'e', kind: 'defect' }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': APPROVE, 'r1-gate': { ...APPROVE, codexExit: 0 }, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  const branch = resumeArgs.branch
  assert.equal(clean.sync.prompt.match(/push origin 'b'/g).length, 1)
  assert.equal(ledger.sync.prompt.match(/push origin 'b'/g).length, 2)
  assert.ok(fixed['fix-1'].prompt.includes(`push origin '${branch}'`), 'fixer brief')
  for (const call of Object.values({ ...clean, ...ledger, ...fixed })) assert.doesNotMatch(call.prompt, /git (?:-C '[^']*' )?push(?! origin '[^']+')/)
})

const designSkill = /atelier:design-interface/
const surfaceCases = [
  ['a touched surface path makes the tester load the design skill', { touched_surfaces: ['frontend/src/app.tsx'] }, true],
  ['an empty touched_surfaces leaves the tester without the design skill', { touched_surfaces: [] }, false],
  ['an absent touched_surfaces leaves the tester without the design skill', { touched_surfaces: undefined }, false],
  ['a non-list touched_surfaces leaves the tester without the design skill', { touched_surfaces: 'frontend/src/app.tsx' }, false],
]
for (const [name, briefExtras, told] of surfaceCases) {
  test(`AC-surface-relay: the real printer relays the surface count, so ${name}`, async (t) => {
    const lane = laneRepository(t)
    const { agentCalls, result } = await runLane(laneArgs(lane), { 'scope-resume': agentRunning(lane, [], [], briefExtras), 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(lane.tip) })
    assert.ok(agentCalls['e2e-0'], result.reason)
    assert.equal(designSkill.test(agentCalls['e2e-0'].prompt), told)
  })
}

// Every relay step's line holds no falsy leaf, and a copy that tidies null, false, 0, empty lists and texts away, in the first copy and the re-read, lets the lane go on.
const stepsRun = { ...resumeArgs, foldIn: [tidy] }
const stepFlow = { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] } }
const bareBegin = (prompt) => ({ printed: `BEGAN run ${prompt.match(/'([0-9a-f]{32}(?:-\d+)?)'/)[1]} of #1` })
const exhaustedRateLimit = { network_error: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)', network_fails: 3, rate_exhausted_calls: 1, rate_reset_in: 1800 }
const relayStepRuns = {
  branch: (edit) => [stepsRun, { ...stepFlow, branch: { edit } }],
  sync: (edit) => [stepsRun, { ...stepFlow, sync: { edit } }],
  scope: (edit) => [stepsRun, { ...stepFlow, 'scope-1': { edit } }],
  record: (edit) => [stepsRun, { ...stepFlow, 'record-1': { edit } }],
  begin: (edit) => [stepsRun, { ...stepFlow, begin: { edit } }],
  show: (edit) => [stepsRun, { ...stepFlow, begin: bareBegin, 'begin-show': { edit } }],
  add: (edit) => [stepsRun, { ...stepFlow, add: { edit } }],
  fix: (edit) => [stepsRun, { ...stepFlow, 'fix-1': { ...stepFlow['fix-1'], edit } }],
  ci: (edit) => [stepsRun, { ...stepFlow, 'ci-read-0': { edit } }],
  retitle: (edit) => [stepsRun, { ...stepFlow, retitle: { edit } }],
  wait: (edit) => [resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip), 'scope-resume': { ...exhaustedRateLimit, edit: (line) => line.includes('"step":"wait"') ? edit(line) : line } }, noWait],
}

for (const [step, runWith] of Object.entries(relayStepRuns)) {
  test(`AC-relay-defaults: the ${step} line holds no empty value, and a copy without them goes on to ready-to-land`, async () => {
    const printedPayloads = []
    const tidied = (line) => { printedPayloads.push(JSON.parse(/^\{"crc":"\w+","v":(.*)\}$/.exec(line)[1])); return withoutEmpty(line) }
    const [args, answers, options] = runWith(tidied)
    const copied = await runLane(args, answers, options)
    const [wholeArgs, wholeAnswers, wholeOptions] = runWith((line) => line)
    const whole = await runLane(wholeArgs, wholeAnswers, wholeOptions)
    assert.ok(printedPayloads.length > 0, `no ${step} line was printed`)
    assert.deepEqual(printedPayloads.map(withoutEmptyEntries), printedPayloads)
    assert.equal(copied.result.status, 'ready-to-land', copied.result.reason)
    assert.deepEqual(copied.result.requiredHeadActions, whole.result.requiredHeadActions)
  })
}
