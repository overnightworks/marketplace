// Drives the atelier lane workflow script through the sync, push and claim scope rules with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { runLane, APPROVE, PASS, greenCi, finding, agentProvidersReplay, tidy, satisfied, unchangedFix, webauthReplay, answersWith, resumeTip, resumeFixedTip, defectWithoutDraft, resumeFix, resumeArgs, built, mergedOnlyTip, conflictsWithMain, mergeOnlyFix, reachesTheEnd, builtLane, briefStates, webauthTips, contradictoryCourier, bodyLane, courierBriefOf, reviseOnce } from './lane_workflow_harness.mjs'
import { scratchFacts } from '../plugins/atelier/lane/scratch.js'

const redCi = { head: resumeFixedTip, green: false, failing: [{ ...finding('ci', 'quality / verdict is red'), kind: 'defect' }], checks: [{ name: 'quality / verdict', bucket: 'fail' }], requiredChecks: ['quality / verdict'] }
const otherCommit = 'e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5'
const aFixFor = { ...resumeFix, regression: [] }

test('a live claim after a fixer goes to review unchanged', async () => {
  const { launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': aFixFor })
  assert.deepEqual(launchedAgents.slice(1, 4), ['fix-1', 'scope-1', 'r1-review'])
})

test('a resume carrying fixFirst over inherited outside commits runs no scope check before the batch, and the check after it decides', async () => {
  const { result, launchedAgents } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': aFixFor, ...reachesTheEnd, 'ci-0': greenCi(resumeFixedTip) })
  assert.ok(!launchedAgents.includes('scope-resume'))
  assert.deepEqual(launchedAgents.slice(0, 4), ['sync', 'fix-1', 'scope-1', 'r1-review'])
  assert.equal(result.status, 'ready-to-land', result.reason)
})

const stopsWithoutClaim = [
  ['the builder', builtLane, { build: built, 'scope-0': { claim: null } }, 'scope-0'],
  ['a fixer', { ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [] }, 'scope-1': { claim: null } }, 'scope-1'],
]

for (const [step, args, answers, scopeLabel] of stopsWithoutClaim) {
  test(`a null claim after ${step} stops the lane with a reason before any review`, async () => {
    const { result, launchedAgents } = await runLane(args, answers)
    assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
    assert.match(result.reason, /no live claim/)
    assert.equal(launchedAgents.at(-1), scopeLabel)
    assert.ok(!launchedAgents.some(label => label.includes('review')))
  })
}

const carriedFindings = [{ path: 'src/cli.py', change: 'pass the new argument', reason: 'it calls the changed signature' }]

test('a build together with pr and tip is refused at input', async () => {
  const { result, launchedAgents } = await runLane({ ...builtLane, pr: 2, tip: resumeTip })
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.deepEqual(launchedAgents, [])
})

test('resuming with carried findings gives the review and the gate the whole lane', async () => {
  const fixFirst = carriedFindings.map(({ path, change, reason }) => ({ ...finding(path, change), evidence: reason, kind: 'defect' }))
  const answers = { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': APPROVE, 'r1-gate': { ...APPROVE, codexExit: 0 }, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) }
  const { result, agentCalls } = await runLane({ ...resumeArgs, risk: 'material', fixFirst }, answers)
  assert.equal(result.status, 'ready-to-land')
  for (const label of ['r1-review', 'r1-gate']) assert.ok(agentCalls[label].prompt.includes('the whole lane: git diff origin/main...HEAD'), label)
})

test('every git command the sync agent is handed carries the worktree', async () => {
  const { agentCalls } = await runLane(resumeArgs)
  const prompt = agentCalls.sync.prompt.slice(agentCalls.sync.prompt.indexOf('Bring the lane up to date'))
  for (const command of ['git fetch origin', 'git merge-base --is-ancestor origin/main HEAD', 'git merge origin/main', "git push origin 'b'", 'git merge --abort', 'git status --porcelain']) {
    assert.ok(prompt.includes(command.replace('git ', "git -C '/w' ")), `${command}: ${prompt}`)
  }
  assert.doesNotMatch(prompt, /\bgit (?!-C '\/w' )/)
})

test('the ledger conflict path pushes from the worktree too', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, ledgers: ['LEDGER.md'] })
  const ledgerSentence = agentCalls.sync.prompt.match(/Conflicts only in the append-only ledgers:[^.]*\./)[0]
  assert.ok(ledgerSentence.includes("git -C '/w' push origin 'b'"), ledgerSentence)
})

test('the CI watcher enters the worktree when repo is unset and names the repo when it is set', async () => {
  const reachCi = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
  const unset = await runLane(resumeArgs, reachCi)
  const watcherPrompt = unset.agentCalls['ci-0'].prompt
  for (const command of [/gh pr view/, /timeout \d+ gh pr checks \d+ --watch/, /gh run view/]) {
    assert.match(watcherPrompt, new RegExp(`cd '/w' && ${command.source}`))
  }
  assert.doesNotMatch(watcherPrompt, /--fail-fast/)
  assert.doesNotMatch(watcherPrompt, /gh run rerun/)
  const set = await runLane({ ...resumeArgs, repo: 'owner/name' }, reachCi)
  assert.match(set.agentCalls['ci-0'].prompt, /gh pr view \d+ -R owner\/name/)
  assert.match(set.agentCalls['ci-0'].prompt, /timeout \d+ gh pr checks \d+ -R owner\/name --watch/)
  assert.doesNotMatch(set.agentCalls['ci-0'].prompt, /cd '\/w'/)
})

test('the CI watch polls no faster than the contract allows and ends before the Bash call that carries it', async () => {
  const { agentCalls } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) })
  const watch = agentCalls['ci-0'].prompt.match(/timeout (\d+) gh pr checks [^`]*--watch --interval (\d+)` \(Bash timeout (\d+) ms\)/)
  const [timeoutSeconds, intervalSeconds, bashLimitMilliseconds] = watch.slice(1).map(Number)
  const contractMonitorPollSeconds = 90
  assert.ok(intervalSeconds >= contractMonitorPollSeconds, `polls every ${intervalSeconds} s`)
  assert.ok(timeoutSeconds * 1000 < bashLimitMilliseconds, `${timeoutSeconds} s is not below ${bashLimitMilliseconds} ms`)
})

test('the sync prompt separates the no-op sentence from the merge sentence', async () => {
  const { agentCalls } = await runLane(resumeArgs)
  assert.ok(agentCalls.sync.prompt.includes('change nothing. Otherwise'), agentCalls.sync.prompt)
})

test('the builder and fixer keep a drive in their own directory and the tester prepares first, wraps only the drive in probe-run and drives only what CI does not prove', async () => {
  const replay = webauthReplay
  const args = { ...replay.args, scratch: '/drive-scratch', repo: 'owner/name' }
  const { agentCalls } = await runLane(args, answersWith(replay, { kind: 'test-gap', mutation: true }))
  for (const label of ['build', 'fix-1']) assert.match(agentCalls[label].prompt, /pidfiles and evidence in that directory/)
  await briefStates(agentCalls['e2e-0'].prompt, 'TESTER_CI_PROOF_RULE', 'TESTER_PREPARE_RULE', 'TESTER_PROBE_BUSY_RULE')
})

const writingAgents = [
  ['the builder, the fixer, the reviewer and the tester', () => runLane({ ...webauthReplay.args, scratch: '/drive-scratch' }, answersWith(webauthReplay, { kind: 'test-gap', mutation: true })), ['build', 'fix-1', 'r0-review', 'e2e-0']],
  ['the gate courier and its re-read', () => runLane({ ...bodyLane, risk: 'material', scratch: '/drive-scratch' }, { 'r0-review': APPROVE, 'r0-gate': contradictoryCourier }), ['r0-gate', 'r0-gate-reread']],
]

for (const [name, run, labels] of writingAgents) {
  test(`an agent that can write a temporary file works and cleans up only in a directory of its own: ${name}`, async () => {
    const { agentCalls } = await run()
    for (const label of labels) assert.ok(agentCalls[label].prompt.includes(scratchFacts('/drive-scratch')), label)
  })
}

test('a reviewer in a read-only sandbox, which can write nothing, gets no order about a directory of its own', async () => {
  const { agentCalls } = await runLane({ ...bodyLane, risk: 'material', scratch: '/drive-scratch' }, { 'r0-review': APPROVE })
  assert.ok(!courierBriefOf(agentCalls['r0-gate'].prompt).brief.includes(scratchFacts('/drive-scratch')))
})

test('the tester brief reads a CI test only from the check runs of the tested tip', async () => {
  const replay = webauthReplay
  const args = { ...replay.args, scratch: '/drive-scratch', repo: 'owner/name' }
  const { agentCalls } = await runLane(args, answersWith(replay, { kind: 'test-gap', mutation: true }))
  assert.ok(agentCalls['e2e-0'].prompt.includes(`gh api repos/owner/name/commits/${webauthTips.secondFix}/check-runs --paginate`))
})

const stepsThatMustPush = [
  ['the builder', builtLane, { build: built }, 'scope-0', resumeTip],
  ['an accepted fix batch', { ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [] } }, 'scope-1', resumeFixedTip],
  ['a fix batch that only merged main', { ...resumeArgs, fixFirst: [conflictsWithMain] }, { 'fix-1': mergeOnlyFix }, 'scope-1', mergedOnlyTip],
]

test('the printer pushes the lane branch by name and never forces it', () => {
  const printer = fs.readFileSync(new URL('../plugins/atelier/lane/printer.py', import.meta.url), 'utf8')
  assert.deepEqual(printer.match(/"git", "push"[^)]*\)/g), ['"git", "push", "origin", branch)'])
})

const scopeCommand = /^atelier_relay\.py [0-9a-f]{40} '\/w' 'scope' '1' 'b' '[\w-]+' [0-9a-f]{8}$/

for (const [step, args, answers, scopeLabel, stepTip] of stepsThatMustPush) {
  test(`after ${step} the scope agent is handed one launcher command line, never a forced push`, async () => {
    const { agentCalls } = await runLane(args, answers)
    const prompt = agentCalls[scopeLabel].prompt
    assert.match(prompt.split('\n').at(-1), scopeCommand)
    assert.match(prompt, new RegExp(` '${scopeLabel}-${stepTip}' [0-9a-f]{8}$`))
    assert.doesNotMatch(prompt, /--force| -f\b|\bgit push origin '?\+/)
  })

  for (const [spelling, remote] of [['the full tip', stepTip], ['an abbreviation of the tip', stepTip.slice(0, 7)]]) {
    test(`a remote that prints ${spelling} after ${step} goes on past the push unchanged`, async () => {
      const { result, launchedAgents } = await runLane(args, { ...answers, [scopeLabel]: { remote_tip: remote } })
      assert.notEqual(result.stage, 'push')
      assert.ok(launchedAgents.indexOf(scopeLabel) < launchedAgents.length - 1, launchedAgents.join())
    })
  }

  const pushOutcomesThatCannotCarryTheTip = [
    ['a rejected push', '! [rejected] b -> b (non-fast-forward)', { push_error: '! [rejected] b -> b (non-fast-forward)' }],
    ['a push that failed with only its error output', "fatal: unable to access 'https://example.invalid/r.git'", { push_error: "fatal: unable to access 'https://example.invalid/r.git'" }],
    ['another commit on the remote', 'ffffffffffffffffffffffffffffffffffffffff', { remote_tip: 'ffffffffffffffffffffffffffffffffffffffff' }],
    ['nothing on the remote', '', { remote_tip: '' }],
  ]
  for (const [outcome, printed, answer] of pushOutcomesThatCannotCarryTheTip) {
    test(`${outcome} after ${step} stops the lane at push naming the tip and what came back, before any review`, async () => {
      const { result, launchedAgents } = await runLane(args, { ...answers, [scopeLabel]: answer })
      assert.deepEqual([result.status, result.stage], ['failed', 'push'])
      assert.ok(result.reason.includes(stepTip), result.reason)
      assert.ok(result.reason.includes(printed), result.reason)
      assert.ok(!launchedAgents.some(label => label.includes('review')))
    })
  }
}

test('a worktree detached at a descendant of the lane branch is re-attached by the scope step and the lane goes on to review', async () => {
  const { result, launchedAgents } = await runLane(builtLane, { build: built, 'scope-0': { branch: '', remote_tip: built.tip } })
  assert.notEqual(result.stage, 'push')
  assert.ok(launchedAgents.includes('r0-review'), launchedAgents.join())
  assert.ok(result.history.some(entry => entry.by === 'scope' && entry.reattached), JSON.stringify(result.history))
})

const pushRejected = '! [rejected] b -> b (non-fast-forward)'
for (const [state, answer, named] of [
  ['detached away from the lane branch', { branch: '', descends_code: 1 }, /HEAD is detached at .* does not descend from the local b/],
  ['that cannot be re-attached', { branch: '', attach_code: 1 }, /re-attaching b failed: git checkout -B exited 1/],
  ['on another branch', { branch: 'other' }, /branch other is checked out/],
  ['with the lane branch behind origin', { behind_code: 0, remote_tip: otherCommit, push_error: pushRejected }, /local b at .* is behind origin\/b at e5e5/],
]) {
  test(`a worktree ${state} stops the scope step naming it, with nothing pushed and before any review`, async () => {
    const { result, launchedAgents, pushed } = await runLane(builtLane, { build: built, 'scope-0': { remote_tip: built.tip, ...answer } })
    assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
    assert.match(result.reason, named)
    assert.equal(pushed, false)
    assert.ok(!launchedAgents.some(label => label.includes('review')))
  })
}

const aBuiltLaneWith = (scopeAnswer) => runLane(builtLane, { build: built, 'scope-0': scopeAnswer })
const stopsBeforeAnyReview = (result, launchedAgents, stage, rereads = ['scope-0-reread']) => {
  assert.deepEqual([result.status, result.stage], ['failed', stage])
  assert.deepEqual(launchedAgents, ['build', 'scope-0', ...rereads])
}

test('the scope agent returns one printed line and nothing the model derives', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  const schema = agentCalls['scope-0'].options.schema
  assert.deepEqual([schema.required, Object.keys(schema.properties), schema.properties.printed.type], [['printed'], ['printed'], 'string'])
})

test('the scope agent is handed a printer that takes the lane worktree', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  assert.match(agentCalls['scope-0'].prompt.split('\n').at(-1), /^atelier_relay\.py [0-9a-f]{40} '\/w' /)
})

const editedLines = [
  ['the agent omitted the claimed value', line => line.replace(/"claimed":true,/, '')],
  ['the agent answered "" for the claimed value', line => line.replace('"claimed":true', '"claimed":""')],
  ['the agent answered false for the claimed value', line => line.replace('"claimed":true', '"claimed":false')],
  ['the exit status of the remote command was edited', line => line.replace('"remote":{"out"', '"remote":{"code":1,"out"')],
]

for (const [edit, edited] of editedLines) {
  test(`${edit} fails the CRC check and quotes the line`, async () => {
    let printed
    const { result, launchedAgents } = await aBuiltLaneWith({ edit: line => (printed = edited(line)) })
    assert.notEqual(printed, undefined)
    stopsBeforeAnyReview(result, launchedAgents, 'scope')
    assert.match(result.reason, /CRC/)
    assert.ok(result.reason.includes(printed), result.reason)
  })
}

const nonceMismatches = [
  ['another label', 'scope-resume-', ''],
  ['another tip', 'scope-0-', 'ffffffffffffffffffffffffffffffffffffffff'],
]

for (const [difference, labelPart, tipPart] of nonceMismatches) {
  test(`a well-formed line printed for ${difference} fails the nonce check and quotes the line`, async () => {
    const nonce = `${labelPart}${tipPart || built.tip}`
    const { result, launchedAgents } = await aBuiltLaneWith({ nonce })
    stopsBeforeAnyReview(result, launchedAgents, 'scope')
    assert.match(result.reason, /nonce/)
    assert.ok(result.reason.includes(nonce), result.reason)
  })
}

test('a line the sync printer printed for the scope nonce fails at scope and quotes the line', async () => {
  const { result, launchedAgents } = await aBuiltLaneWith({ printerMode: 'sync' })
  stopsBeforeAnyReview(result, launchedAgents, 'scope')
  assert.match(result.reason, /carries the step sync, not scope/)
  assert.match(result.reason, /the printed line: \{"crc"/)
})

const linesThatAreNotRelayLines = [
  ['an empty answer', ''],
  ['aco error output', 'ERROR: no claim store'],
  ['a bare path list', '["board.py"]'],
  ['a line with an uppercase crc', '{"crc":"ABCDEF01","v":{}}'],
  ['a line with a short crc', '{"crc":"abcdef0","v":{}}'],
]

for (const [description, printed] of linesThatAreNotRelayLines) {
  test(`${description} stops the lane at scope before any review`, async () => {
    const { result, launchedAgents } = await aBuiltLaneWith({ printed })
    stopsBeforeAnyReview(result, launchedAgents, 'scope')
    assert.match(result.reason, /relay line/)
    assert.ok(result.reason.includes(printed), result.reason)
  })
}

test('a scope step that returns no result stops the lane at scope', async () => {
  const { result, launchedAgents } = await aBuiltLaneWith(null)
  stopsBeforeAnyReview(result, launchedAgents, 'scope', [])
  assert.match(result.reason, /returned no result/)
})

const failedBriefs = [
  ['aco brief that printed no answer', { brief_error: 'aco: no claim store here' }],
  ['aco brief that also printed a valid answer', { brief_error: 'aco: warning, store locked' }],
]

for (const [command, answer] of failedBriefs) {
  test(`a failed ${command} stops the lane at scope naming its error output, before any review`, async () => {
    const { result, launchedAgents } = await aBuiltLaneWith({ remote_tip: built.tip, ...answer })
    stopsBeforeAnyReview(result, launchedAgents, 'scope', [])
    assert.ok(result.reason.includes(answer.brief_error), result.reason)
  })
}

test('the sync prompt does not carry the drive facts', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, scratch: '/drive-scratch' })
  assert.doesNotMatch(agentCalls.sync.prompt, /drive-scratch/)
})

const syncedTip = 'd0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0'
const reachesTheEndAt = (tip) => ({ ...reachesTheEnd, 'r0-review': APPROVE, 'ci-0': greenCi(tip) })

const mainCommit = 'f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6'

for (const [what, parents, writesHistory] of [['moved the branch', [otherCommit], true], ['merged main onto the held tip', [resumeTip, mainCommit], false]]) {
  test(`a resume whose sync ${what} reviews and reports the relayed tip, and ${writesHistory ? 'names both tips' : 'writes no'} history`, async () => {
    const answers = { ...reachesTheEndAt(syncedTip), sync: { head: syncedTip, parents } }
    const { result, launchedAgents } = await runLane(resumeArgs, answers)
    assert.ok(launchedAgents.includes('r0-review'), launchedAgents.join())
    assert.equal(result.tip, syncedTip)
    const moved = result.history.find(entry => entry.by === 'sync')
    assert.deepEqual(moved && [moved.after, moved.from, moved.tip], writesHistory ? [0, resumeTip, syncedTip] : undefined)
  })
}

test('a scope step after a review fixer that returns no result fails the lane at scope and names no deltaFrom', async () => {
  const { result } = await runLane(resumeArgs, { 'r0-review': reviseOnce, 'fix-1': aFixFor, 'scope-1': null })
  assert.deepEqual([result.status, result.stage], ['failed', 'scope'])
  assert.equal(result.deltaFrom, undefined)
})

test('a clean sync overtaken by a moving origin/main merges again and goes on', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { sync: { main_code: 1 }, 'sync-2': { main_code: 1 }, 'sync-3': {} })
  assert.deepEqual(launchedAgents.slice(0, 3), ['sync', 'sync-2', 'sync-3'])
  assert.notEqual(result.stage, 'sync')
})

test('trunk still ahead after the last try escalates at sync saying origin/main kept moving', async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { sync: { main_code: 1 }, 'sync-2': { main_code: 1 }, 'sync-3': { main_code: 1 } })
  assert.deepEqual([result.status, result.stage], ['escalated', 'sync'])
  assert.match(result.reason, /origin\/main kept moving/)
  assert.deepEqual(launchedAgents, ['sync', 'sync-2', 'sync-3'])
})

test('a sync with a note is not run again', async () => {
  const { launchedAgents } = await runLane(resumeArgs, { sync: { main_code: 1, note: 'push rejected' } })
  assert.deepEqual(launchedAgents, ['sync'])
})

test('an up-to-date lane keeps its tip and writes no history', async () => {
  const { result } = await runLane(resumeArgs, reachesTheEndAt(resumeTip))
  assert.equal(result.tip, resumeTip)
  assert.equal(result.history.some(entry => entry.by === 'sync'), false)
})

const relayFailures = [
  ['the agent returned no result', null, undefined],
  ['a head edited to the merge base fails the CRC check', { edit: (line) => line.replace(resumeTip, mainCommit) }, /fails its CRC check/],
  ['a line carrying another nonce', { nonce: `sync-${otherCommit}` }, /carries the nonce sync-e5e5/],
  ['the agent printed no line', { printed: 'fatal: not a git repository' }, /is not a relay line/],
  ['git rev-parse HEAD failed', { head_code: 128 }, /reports a failed git command/, 'readable'],
  ['git rev-parse HEAD failed while origin/main is ahead', { head_code: 128, main_code: 1 }, /reports a failed git command/, 'readable'],
  ['the main check failed with 128', { main_code: 128 }, /reports a failed git command/, 'readable'],
]

for (const [what, scenario, reasonPattern, lineIs] of relayFailures) {
  test(`a sync where ${what} fails the lane at sync`, async () => {
    const { result, launchedAgents } = await runLane(resumeArgs, { sync: scenario })
    assert.deepEqual([result.status, result.stage], ['failed', 'sync'])
    if (scenario) {
      assert.match(result.reason, reasonPattern)
      assert.ok(result.reason.includes('the printed line: '), result.reason)
    }
    assert.deepEqual(launchedAgents, scenario && lineIs !== 'readable' ? ['sync', 'sync-reread'] : ['sync'])
  })
}

test('a sync failure quotes the line the agent printed', async () => {
  const printed = 'fatal: not a git repository'
  const { result } = await runLane(resumeArgs, { sync: { printed } })
  assert.ok(result.reason.endsWith(`the printed line: ${printed}`), result.reason)
})

for (const [what, note, reason] of [['with a note', 'conflict in board.py', 'conflict in board.py'], ['without a note', undefined, `the lane tip ${resumeTip} does not contain origin/main, and the sync named no cause`]]) {
  test(`a sync whose lane does not contain origin/main escalates at sync ${what}`, async () => {
    const { result, launchedAgents } = await runLane(resumeArgs, { sync: { main_code: 1, merge_tree_code: 2, note } })
    assert.deepEqual([result.status, result.stage, result.reason], ['escalated', 'sync', reason])
    assert.deepEqual(launchedAgents, ['sync'])
  })
}

test('the sync agent is handed one relay command line and answers only the printed line and a note', async () => {
  const { agentCalls } = await runLane(resumeArgs)
  const { prompt, options } = agentCalls.sync
  assert.match(prompt.split('\n').at(-1), new RegExp(`^atelier_relay\\.py [0-9a-f]{40} '/w' 'sync' 'sync-${resumeTip}' [0-9a-f]{8}$`))
  assert.deepEqual(Object.keys(options.schema.properties), ['printed', 'note'])
  assert.deepEqual(options.schema.required, ['printed'])
  assert.doesNotMatch(prompt, /stoppedOnConflict|merged true/)
})

const generated = { 'quality/baseline.toml': 'uv run quality baseline write .' }
const generatedSentence = /A conflict in a generated file is not resolved by hand: take either side, resolve the other conflicts, then run its command from the worktree on the merged tree, `git add` its path, and commit the merge once\./

for (const [what, generatedArg] of [['an array', ['quality/baseline.toml']], ['an empty command', { 'quality/baseline.toml': '' }], ['a non-string command', { 'quality/baseline.toml': 7 }]]) {
  test(`generated-input: generated given as ${what} fails at input`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, generated: generatedArg })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.deepEqual(launchedAgents, [])
  })
}

test('generated-sync: the sync prompt tells the agent to regenerate a generated file on the merged tree and keeps -C on every git command', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, generated })
  const prompt = agentCalls.sync.prompt
  assert.match(prompt, generatedSentence)
  assert.ok(prompt.includes('quality/baseline.toml: uv run quality baseline write .'), prompt)
  assert.doesNotMatch(prompt.slice(prompt.indexOf('Bring the lane up to date')), /\bgit (?!-C '\/w' )/)
})

test('generated-facts: the builder and the fixer prompts carry the generated sentence and the command', async () => {
  const { agentCalls: builderCalls } = await runLane({ ...builtLane, generated }, { build: built })
  const { agentCalls: fixerCalls } = await runLane({ ...resumeArgs, generated, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  for (const prompt of [builderCalls.build.prompt, fixerCalls['fix-1'].prompt]) {
    assert.match(prompt, generatedSentence)
    assert.ok(prompt.includes('uv run quality baseline write .'), prompt)
  }
})

test('generated-failure: the sync prompt tells the agent to abort and put the output in note when the command fails, and a lane without main escalates at sync with that note', async () => {
  const note = 'uv run quality baseline write . exited 1: boom'
  const { agentCalls, result } = await runLane({ ...resumeArgs, generated }, { sync: { main_code: 1, note } })
  assert.match(agentCalls.sync.prompt, /command fails, or its path is still unmerged after `git -C '\/w' add`[^.]*merge --abort[^.]*output in note/)
  assert.deepEqual([result.status, result.stage, result.reason], ['escalated', 'sync', note])
})

test('generated-stages: the sync prompt tells the agent to git add the generated path itself and aborts only when the command fails or the path stays unmerged', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, generated })
  const prompt = agentCalls.sync.prompt
  assert.match(prompt, /as the lane facts say, run each generated file's command, then `[^`]*add` its path yourself \(the command need not stage it\), commit the merge, run `[^`]*push[\s\S]*Only when a command fails, or its path is still unmerged after `[^`]*add`, run `[^`]*merge --abort/)
})

test('generated-absent: without generated no prompt mentions generated files', async () => {
  const { agentCalls } = await runLane(resumeArgs)
  assert.doesNotMatch(agentCalls.sync.prompt, /generated/)
})

test('reread-report-path: a re-read that fails again still names the report path the review carried', async () => {
  const reportPath = '/scratch/r0-gate-out.json'
  const { result } = await runLane(agentProvidersReplay.args, { ...agentProvidersReplay.answers, 'r0-gate': { ...contradictoryCourier, reportPath }, 'r0-gate-reread': contradictoryCourier })
  assert.deepEqual([result.status, result.stage], ['failed', 'review'])
  assert.ok(result.reason.includes(reportPath), result.reason)
})

test('resume-wording: the shared-red stop names a new run with pr and tip, not a resume', async () => {
  const check = (name, bucket) => ({ name, bucket })
  const sharedRed = 'quality / hygiene'
  const red = {
    head: resumeTip, green: false, requiredChecks: ['quality / verdict'],
    checks: [check('quality / verdict', 'pass'), check(sharedRed, 'fail')],
    failing: [{ where: sharedRed, kind: 'defect', text: `${sharedRed} fails`, rule: `CI check ${sharedRed}`, evidence: 'boom' }],
    baseChecks: [{ id: 1, name: sharedRed, status: 'completed', conclusion: 'failure' }],
  }
  const { result } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': red })
  assert.match(result.reason, /new run with pr and tip/)
  assert.match(result.reason, /add fixFirst/)
  assert.doesNotMatch(result.reason, /resume with/)
})

test('the builder and fixer prompts say the lane-shared: line of aco brief lists the files inside the scope', async () => {
  const { agentCalls: builderCalls } = await runLane(builtLane, { build: built })
  const { agentCalls: fixerCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  for (const prompt of [builderCalls.build.prompt, fixerCalls['fix-1'].prompt]) assert.match(prompt, /`aco brief <item>` prints it on its `lane-shared:` line/)
})

test('the sync prompt keeps every git -C command inside a backticked span', async () => {
  const variants = [resumeArgs, { ...resumeArgs, ledgers: ['LEDGER.md'] }, { ...resumeArgs, generated: { 'out.json': 'make out' } }]
  for (const args of variants) {
    const { agentCalls } = await runLane(args)
    const prose = agentCalls.sync.prompt.slice(agentCalls.sync.prompt.indexOf('Bring the lane up to date')).replace(/`[^`]*`/g, '')
    assert.doesNotMatch(prose, /git -C/, prose)
  }
})

test('the builder and the fixer prompts tell them to edit a path outside the claim, list it, and leave exclusive values alone', async () => {
  const { agentCalls: builderCalls } = await runLane(builtLane, { build: built })
  const { agentCalls: fixerCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  for (const prompt of [builderCalls.build.prompt, fixerCalls['fix-1'].prompt]) {
    await briefStates(prompt, 'scopeFacts')
    assert.match(prompt, /Never touch a value another lane holds exclusively/)
    assert.doesNotMatch(prompt, /edit nothing there/)
  }
})

test('the builder, fixer and reviewer prompts forbid checking out a commit', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix })
  const { agentCalls: builderCalls } = await runLane(builtLane, { build: built })
  for (const prompt of [builderCalls.build.prompt, agentCalls['fix-1'].prompt, agentCalls['r1-review'].prompt]) assert.match(prompt, /Never check out a commit/)
})
