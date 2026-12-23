// Drives the scope and sync steps' printer against real git and a temp bare remote, with a fake aco, through the lane's own checks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import { acoAnswer, resigned, realRelayCommandOf, rereadAgents, runLane, withoutEmpty, withoutEmptyEntries, noWait, partReplaced, runCommandLine, installFake, FAKE_ACO, resumedLane, resumeArgs, resumeTip, resumeFix, defectWithoutDraft, finding, reachesTheEnd, greenCi, APPROVE, PASS, resumeFixedTip, tidy, unchangedFix, satisfied, builtLane } from './lane_workflow_harness.mjs'

const BRANCH = 'lane'

// Every test owns a temp tree. PATH, HOME and the git configuration are set in the child environment only, so the
// operator's configuration never reaches git and the test never changes the process environment.
function laneRepository(t, { onMain = false, worktreeName = 'work' } = {}) {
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
  const worktree = path.join(root, worktreeName)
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

const liveClaim = { role: 'builder' }

// The scope step's agent answers by running the command line it was handed, in the lane's real worktree.
const agentRunning = (lane, claim, printedLines = [], briefExtras = {}) => (prompt) => {
  const env = { ...lane.env, FAKE_BRIEF_OUTPUT: JSON.stringify({ claim, ...briefExtras }) }
  const printed = runCommandLine(realRelayCommandOf(prompt.split('\n').at(-1)), { cwd: os.tmpdir(), env })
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
  return { printed: runCommandLine(realRelayCommandOf(prompt.split('\n').at(-1)), { cwd: os.tmpdir(), env: lane.env }), ...(note && { note }) }
}

const laneArgs = (lane) => ({ ...resumedLane, item: 7, worktree: lane.worktree, branch: BRANCH, scratch: lane.root, pr: 1, tip: lane.tip })
const runScopeStep = (lane, claim, printedLines, briefExtras) => runLane(laneArgs(lane), { 'scope-resume': agentRunning(lane, claim, printedLines, briefExtras) })
const remoteTip = (lane) => lane.git(lane.remote, 'rev-parse', `refs/heads/${BRANCH}`)

test('the printer pushes the lane tip to a real remote and the lane goes on to review, fresh and repeated', async (t) => {
  const lane = laneRepository(t)
  for (const run of ['fresh', 'repeated']) {
    const { result, launchedAgents } = await runScopeStep(lane, liveClaim)
    assert.equal(remoteTip(lane), lane.tip, run)
    assert.ok(launchedAgents.includes('r0-review'), `${run}: ${launchedAgents.join()} ${result.reason}`)
  }
})

test('the shell and the launcher hand the printer a worktree path with a quote, a space and a $ unchanged', async (t) => {
  const lane = laneRepository(t, { worktreeName: "the lane's $HOME" })
  const { result, launchedAgents } = await runScopeStep(lane, liveClaim)
  assert.ok(launchedAgents.includes('r0-review'), result.reason)
  assert.equal(remoteTip(lane), lane.tip)
})

// Each case stands in for one program of a process of its own, which takes the harness and sends it one plain launcher line, itself or through a lane run.
// The process is named by its last argument, which build_lane.mjs reads to tell whether it is the program run.
const SENDS_ONE_LINE = `runCommandLine(relayCommandOf(resigned("atelier_relay.py ${'0'.repeat(40)} '/' 'show' '7' 'run' 'nonce' 0")), { cwd: os.tmpdir(), env: process.env })`
const UNSTARTABLE = '#!/bin/sh\nexit 1\n'
for (const [name, program, script, sends] of [
  ['that cannot start fails the call at once', 'python3', UNSTARTABLE, SENDS_ONE_LINE],
  // The lane catches what its agents throw.
  ['that cannot start fails the lane run that called it', 'python3', UNSTARTABLE, 'await runLane(resumedLane)'],
  // The fake aco's parent is the printer, a child of the server.
  ['that dies during a call fails the call at once', 'aco', '#!/bin/sh\nkill -9 "$(cut -d " " -f 4 "/proc/$PPID/stat")"\n', SENDS_ONE_LINE],
]) {
  test(`a printer server ${name}`, (t) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-server-fake-'))
    t.after(() => fs.rmSync(bin, { recursive: true }))
    installFake(bin, program, script)
    const sent = `
      import os from 'node:os'
      import { relayCommandOf, resigned, resumedLane, runCommandLine, runLane } from ${JSON.stringify(new URL('./lane_workflow_harness.mjs', import.meta.url).href)}
      ${sends}`
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', sent, 'sent'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 60_000 })
    assert.equal(ran.status, 1, ran.stderr)
    assert.match(ran.stderr, /the printer server ended/)
  })
}

// A stand-in coverage module fails the save after a call that itself succeeded.
test('a served call whose coverage data cannot be saved prints the failure and ends its chain', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-server-fake-'))
  t.after(() => fs.rmSync(directory, { recursive: true }))
  fs.writeFileSync(path.join(directory, 'coverage.py'), [
    'class Coverage:',
    '    def __init__(self, **settings): pass',
    '    def start(self): pass',
    '    def stop(self): pass',
    "    def save(self): raise OSError('no room for the data file')",
  ].join('\n'))
  const call = path.join(directory, 'call.py')
  fs.writeFileSync(call, "print('printed')\n")
  const ran = spawnSync('python3', [fileURLToPath(new URL('./lane_printer_server.py', import.meta.url))], {
    input: `${JSON.stringify({ calls: [[call, []], [call, []]], cwd: directory, env: {} })}\n`,
    env: { ...process.env, PYTHONPATH: directory, COVERAGE_RCFILE: 'stand-in' },
    encoding: 'utf8',
    timeout: 60_000,
  })
  const answered = JSON.parse(ran.stdout)
  assert.equal(answered.stdout, 'printed\n')
  assert.match(answered.stderr, /OSError: no room for the data file/)
})

test('the scope line leaves off the exit code 0 and the empty list it would print', async (t) => {
  const lane = laneRepository(t)
  const printedLines = []
  const { result } = await runScopeStep(lane, liveClaim, printedLines)
  const { push, brief } = JSON.parse(printedLines[0]).v
  assert.deepEqual([brief, push.code], [undefined, undefined])
  assert.notEqual(result.stage, 'scope', result.reason)
})

test('a rejected push stops the lane at push quoting git, and the remote branch stays as it was', async (t) => {
  const lane = laneRepository(t)
  const other = path.join(lane.root, 'other')
  lane.git(lane.root, 'clone', lane.remote, other)
  lane.git(other, 'checkout', '-b', BRANCH)
  const foreignTip = lane.commitIn(other, 'foreign-file')
  lane.git(other, 'push', 'origin', BRANCH)
  const { result, launchedAgents } = await runScopeStep(lane, liveClaim)
  assert.deepEqual([result.status, result.stage], ['failed', 'push'])
  assert.match(result.reason, /rejected/)
  assert.ok(!launchedAgents.some(label => label.includes('review')))
  assert.equal(remoteTip(lane), foreignTip)
})

test('a null claim stops the lane without a live claim', async (t) => {
  const lane = laneRepository(t)
  const { result } = await runScopeStep(lane, null)
  assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
  assert.match(result.reason, /no live claim/)
})

test('the relay command is the launcher on the printer blob id and the quoted arguments, not the printer text', async (t) => {
  const lane = laneRepository(t)
  const { agentCalls } = await runLane(laneArgs(lane), { 'scope-resume': agentRunning(lane, liveClaim) })
  const commandLine = agentCalls['scope-resume'].prompt.split('\n').at(-1)
  assert.match(commandLine, new RegExp(`^atelier_relay\\.py [0-9a-f]{40} '${lane.worktree}' 'scope' '7' '${BRANCH}' 'scope-resume-${lane.tip}' [0-9a-f]{8}$`))
  assert.ok(commandLine.length < 400, `a relay command of ${commandLine.length} characters`)
})

test('the Codex schema text holds no single quote, so the shell passes it as one argument', async () => {
  const { agentCalls } = await runLane({ ...resumedLane, risk: 'material' }, { 'r0-review': APPROVE })
  assert.match(agentCalls['r0-gate'].prompt, /printf %s '[^']+' > \S+-schema\.json/)
})

// A fix batch merges origin/main on top of the lane tip, so HEAD at the scope check is a merge whose first parent is the tip.
const mergeIntoWorktree = (lane, ref) => lane.git(lane.worktree, 'merge', ref, '-m', 'merge', '--no-ff')

test('a clean merge of origin/main on top of the tip passes the scope check and the lane goes on from it, fresh and repeated', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('main-file')
  lane.git(lane.worktree, 'fetch', 'origin')
  mergeIntoWorktree(lane, 'origin/main')
  const head = headOf(lane)
  for (const run of ['fresh', 'repeated']) {
    const { result, launchedAgents } = await runScopeStep(lane, liveClaim)
    assert.equal(remoteTip(lane), head, run)
    assert.ok(launchedAgents.includes('r0-review'), `${run}: ${launchedAgents.join()} ${result.reason}`)
  }
})

test('a merge of a branch that is not in origin/main still stops the lane at push', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.git(lane.worktree, 'checkout', '-b', 'side', 'main')
  lane.commitIn(lane.worktree, 'side-file')
  lane.git(lane.worktree, 'checkout', BRANCH)
  mergeIntoWorktree(lane, 'side')
  const { result, launchedAgents } = await runScopeStep(lane, liveClaim)
  assert.deepEqual([result.status, result.stage], ['failed', 'push'])
  assert.ok(!launchedAgents.some(label => label.includes('review')))
})

test('a pushed commit that is not a merge on top of the tip still stops the lane at push', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.commitIn(lane.worktree, 'unreported-file')
  const { result } = await runScopeStep(lane, liveClaim)
  assert.deepEqual([result.status, result.stage], ['failed', 'push'])
})

test('a brief whose output starts with non-ASCII puts none of its text on the relay line, and the lane goes on', async (t) => {
  const lane = laneRepository(t)
  const printedLines = []
  const { result, launchedAgents } = await runScopeStep(lane, liveClaim, printedLines, { title: '\u201equoted title' })
  assert.doesNotMatch(printedLines[0], /quoted|u201e/)
  assert.ok(launchedAgents.includes('r0-review'), `${launchedAgents.join()} ${result.reason}`)
})

const runSyncStep = (lane) => runLane(laneArgs(lane), { sync: syncAgentRunning(lane), 'scope-resume': agentRunning(lane, liveClaim) })
const headOf = (lane) => lane.git(lane.worktree, 'rev-parse', 'HEAD')

test('a lane that already contains origin/main with a commit on top, carries its own head to the push', async (t) => {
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
  assert.match(agentCalls['scope-resume'].prompt, new RegExp(` 'scope-resume-${head}' [0-9a-f]{8}$`))
  assert.equal(remoteTip(lane), head)
  assert.equal(headOf(lane), head)
})

test('a clean merge of origin/main makes the merge commit the lane tip, pushed to the remote, fresh and repeated', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('main-file')
  for (const run of ['fresh', 'repeated']) {
    const { agentCalls, launchedAgents } = await runSyncStep(lane)
    const head = headOf(lane)
    assert.equal(lane.git(lane.worktree, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3, `${run}: HEAD is a merge commit`)
    assert.ok(launchedAgents.includes('r0-review'), `${run}: ${launchedAgents.join()}`)
    assert.match(agentCalls['scope-resume'].prompt, new RegExp(` 'scope-resume-${head}' [0-9a-f]{8}$`), run)
    assert.equal(remoteTip(lane), head, run)
  }
})

test('a real conflict the agent aborts reaches a fixer as a mergeable finding naming the path, with the lane head unchanged', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('lane-file', 'main wrote this file too')
  const { agentCalls, launchedAgents } = await runSyncStep(lane)
  assert.deepEqual(launchedAgents.slice(0, 2), ['sync', 'fix-1'])
  assert.match(agentCalls['fix-1'].prompt, /mergeable — the lane conflicts with origin\/main in lane-file\n/)
  assert.equal(headOf(lane), lane.tip)
  assert.equal(lane.git(lane.worktree, 'status', '--porcelain'), '')
})

test('a real conflict only in a ledger the sync could not resolve still escalates at sync', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  lane.advanceMain('lane-file', 'main wrote this file too')
  const { result, launchedAgents } = await runLane({ ...laneArgs(lane), ledgers: ['lane-file'] }, { sync: syncAgentRunning(lane) })
  assert.deepEqual([result.status, result.stage, result.reason], ['escalated', 'sync', 'conflict in lane-file'])
  assert.deepEqual(launchedAgents, ['sync'])
})

test('a scope printer line that carries the sync nonce ends the lane as failed at sync quoting the line', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const scopePrinterAnswer = (prompt) => {
    const syncCommandLine = prompt.split('\n').at(-1)
    const scopeCommandLine = resigned(syncCommandLine.replace(/ 'sync' ('sync-[0-9a-f]+') [0-9a-f]{8}$/, ` 'scope' '7' '${BRANCH}' $1 0`))
    return { printed: runCommandLine(realRelayCommandOf(scopeCommandLine), { cwd: os.tmpdir(), env: { ...lane.env, FAKE_BRIEF_OUTPUT: JSON.stringify({ claim: liveClaim }) } }) }
  }
  const { result, launchedAgents } = await runLane(laneArgs(lane), { sync: scopePrinterAnswer })
  assert.deepEqual([result.status, result.stage], ['failed', 'sync'])
  assert.match(result.reason, /the printed line: \{"crc":/)
  assert.deepEqual(launchedAgents, ['sync', 'sync-reread'])
})

// The fixer does what its prompt says with real git, then runs the relay line it was handed last.
const fixerAgentRunning = (lane, work) => (prompt) => {
  work()
  const printed = runCommandLine(realRelayCommandOf(prompt.split('\n').at(-1)), { cwd: os.tmpdir(), env: lane.env })
  return { mergeResolvedLaneConflict: false, files: ['fix-file'], disputed: [], blocked: false, regression: [], printed }
}
const mergeMain = (lane) => {
  lane.git(lane.worktree, 'fetch', 'origin')
  lane.git(lane.worktree, 'merge', 'origin/main', '-m', 'merge main')
}
const runFixStep = (lane, work) => runLane({ ...laneArgs(lane), fixFirst: [defectWithoutDraft] }, { sync: syncAgentRunning(lane), 'fix-1': fixerAgentRunning(lane, work), 'scope-1': agentRunning(lane, liveClaim) })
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
  ['a merge of main that also holds the fix', mergeCarryingTheFix, /\+the fix inside the merge/],
  ['a fix commit followed by a merge of main', fixThenMerge, /diff --git a\/fix-file/],
  ['a merge of main followed by a fix commit', mergeThenFix, /diff --git a\/fix-file/],
  ['a merge of main amended with an extra lane edit', mergeWithEvilEdit, /\+evil lane edit/],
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

test('a fixer that only merged main fixes nothing for a review finding, and no review starts', async (t) => {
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

test('a good re-read replaces the unreadable line and the lane goes on, with the re-read agent holding only the printer command and the copy options', async () => {
  const run = await syncFails({ 'sync-reread': {} })
  assert.deepEqual(rereadAgents(run), ['sync-reread'])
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

test('the re-read line is the printed line the lane quotes, and the first answer keeps its other fields', async () => {
  const run = await runLane(resumedLane, { sync: JUNK, 'sync-reread': { head: 'abcdef0', main_code: 1, merge_tree_code: 2 } })
  assert.deepEqual([run.result.status, run.result.stage], ['escalated', 'sync'])
  assert.deepEqual(rereadAgents(run), ['sync-reread'])
  const fixed = await runLane({ ...resumedLane, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [], printed: JUNK.printed }, 'fix-1-reread': {} })
  assert.deepEqual(rereadAgents(fixed), ['fix-1-reread'])
  assert.ok(fixed.launchedAgents.includes('scope-1'), fixed.launchedAgents.join())
})

test('a re-read that is unreadable too leaves the first problem and its line standing, and no third read starts', async () => {
  const run = await syncFails({ 'sync-reread': { printed: 'a second bad copy' } })
  assert.deepEqual([run.result.status, run.result.stage], ['failed', 'sync'])
  assert.match(run.result.reason, /is not a relay line/)
  assert.ok(run.result.reason.includes(JUNK.printed), run.result.reason)
  assert.ok(!run.result.reason.includes('a second bad copy'))
  assert.deepEqual(rereadAgents(run), ['sync-reread'])
})

test('a re-read agent that returns no result leaves the first problem standing', async () => {
  const run = await syncFails({ 'sync-reread': null })
  assert.deepEqual([run.result.status, run.result.stage], ['failed', 'sync'])
  assert.ok(run.result.reason.includes(JUNK.printed), run.result.reason)
  assert.deepEqual(rereadAgents(run), ['sync-reread'])
})

test('a readable line starts no re-read', async () => {
  const run = await runLane(resumedLane, {})
  assert.deepEqual(rereadAgents(run), [])
})

const removalOfT = { finding: 1, test: 'removed_test.py', before: 'passed', after: 'passed', resolution: 'removed' }
const runRemovalStep = (lane, work, fixFirst, regression) => runLane({ ...laneArgs(lane), fixFirst }, {
  sync: syncAgentRunning(lane),
  'fix-1': (prompt) => ({ ...fixerAgentRunning(lane, work)(prompt), regression }),
  'scope-1': agentRunning(lane, liveClaim),
})

test('a merge of main that changes the finding path is no removal the fixer made', async (t) => {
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

test('a finding with an empty path ahead of a real one leaves the real one its own diff', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const emptyPath = { ...defectWithoutDraft, where: ':3' }
  const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => lane.commitIn(lane.worktree, 't.py'), [emptyPath, defectWithoutDraft], [{ ...removalOfT, finding: 2 }])
  assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
  assert.match(agentCalls['r1-review'].prompt, / -- t\.py \(/)
})

test('a removal finding whose where carries a parenthetical label leaves the raiser the fixer\'s diff', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const labelled = { ...defectWithoutDraft, where: 't.py:430 (second defaults test)' }
  const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => lane.commitIn(lane.worktree, 't.py'), [labelled], [removalOfT])
  assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
  assert.match(agentCalls['r1-review'].prompt, / -- t\.py \(/)
})

test('a removal whose diff is long reaches the raiser as a command and a size, never as diff text', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => {
    fs.writeFileSync(path.join(lane.worktree, 't.py'), 'x = 1\n'.repeat(2000))
    lane.git(lane.worktree, 'add', 't.py')
    lane.git(lane.worktree, 'commit', '-m', 'long')
  }, [defectWithoutDraft], [removalOfT])
  assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
  const prompt = agentCalls['r1-review'].prompt
  assert.match(prompt, /--remerge-diff [0-9a-f]+\.\.[0-9a-f]+ -- t\.py \(\d{5,} characters\)/)
  assert.ok(!prompt.includes('x = 1'))
})

const removalWheres = [
  ['a where that puts the path before free text after a comma', 't.py, test \'the guard\'', 't.py', /-- t\.py \(/],
  ['a where that puts the path before a spec id after a space', 't.py ABRD-176', 't.py', /-- t\.py \(/],
  ['a where that names a symbol after the path and a colon', 't.py:_name, test \'the guard\'', 't.py', /-- t\.py \(/],
  ['a where that is a bare file name with a symbol after a colon', 't.py:_name', 't.py', /-- t\.py \(/],
  ['a where that is one word without a slash or extension, such as CodeQL, is judged by the fixer\'s whole range', 'CodeQL', 'other.py', /\d+ characters, the whole range, because the finding names no path/],
  ['a where that is a CI check name is judged by the fixer\'s whole range', 'quality / verdict', 'other.py', /\d+ characters, the whole range, because the finding names no path/],
]

for (const [behaviour, where, committed, expected] of removalWheres) {
  test(`${behaviour} reaches the raiser with its removal`, async (t) => {
    const lane = laneRepository(t, { onMain: true })
    const { agentCalls, launchedAgents } = await runRemovalStep(lane, () => lane.commitIn(lane.worktree, committed), [{ ...defectWithoutDraft, where }], [removalOfT])
    assert.ok(launchedAgents.includes('r1-review'), launchedAgents.join())
    assert.match(agentCalls['r1-review'].prompt, expected)
  })
}

test('a removal for a check name fails when the fixer committed nothing', async (t) => {
  const lane = laneRepository(t, { onMain: true })
  const { result } = await runRemovalStep(lane, () => {}, [{ ...defectWithoutDraft, where: 'SonarCloud Code Analysis' }], [removalOfT])
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /SonarCloud Code Analysis.*no diff/)
})

test('the sync and fixer briefs push the lane branch by name and no lane brief has a bare git push', async () => {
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
  test(`the real printer relays the surface count, so ${name}`, async (t) => {
    const lane = laneRepository(t)
    const { agentCalls, result } = await runLane(laneArgs(lane), { 'scope-resume': agentRunning(lane, liveClaim, [], briefExtras), 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(lane.tip) })
    assert.ok(agentCalls['e2e-0'], result.reason)
    assert.equal(designSkill.test(agentCalls['e2e-0'].prompt), told)
  })
}

// Every relay step's line holds no falsy leaf, and a copy that tidies null, false, 0, empty lists and texts away, in the first copy and the re-read, lets the lane go on.
const stepsRun = { ...resumeArgs, foldIn: [tidy] }
const stepFlow = { ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] } }
const bareBegin = (prompt) => ({ printed: acoAnswer('begun', prompt.match(/'([0-9a-f]{32}(?:-\d+)?)'/)[1]) })
const exhaustedRateLimit = { network_error: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)', network_fails: 3, rate_exhausted_calls: 1, rate_reset_in: 900 }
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
  open: (edit) => [{ ...stepsRun, pr: undefined }, { ...stepFlow, open: { edit } }],
  wait: (edit) => [resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip), 'scope-resume': { ...exhaustedRateLimit, edit: (line) => line.includes('"step":"wait"') ? edit(line) : line } }, noWait],
}

for (const [step, runWith] of Object.entries(relayStepRuns)) {
  test(`the ${step} line holds no empty value, and a copy without them goes on to ready-to-land`, async () => {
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
