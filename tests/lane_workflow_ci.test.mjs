// The lane workflow reports CI green only from the printed check values of the tip, never from the CI agent's word.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testerLabels, runLane, resumeTip, resumeFixedTip, partReplaced, signedWith, resumeArgs, resumeFix, roundTip, roundRed, roundFix, reviewedRoundFix, roundReviews, heldTester, PASS, APPROVE, greenCi, satisfied, unchangedFix, tidy, redOnHead, run, redJob, tip, lane, reachesCi, required, check, ciAnswer, driveCi, tolerates, briefStates } from './lane_workflow_harness.mjs'

const unproven = [
  ['a pending check', [check(required, 'pass'), check('Python: tests', 'pending')], /Python: tests/],
  ['a red check among several passing ones', [check(required, 'pass'), check('a', 'pass'), check('b', 'fail'), check('c', 'pass')], /b/],
  ['a red check together with a pending one', [check(required, 'pass'), check('b', 'fail'), check('c', 'pending')], /b/],
  ['a cancelled check', [check(required, 'pass'), check('b', 'cancel')], /b/],
  ['a required check listed as pending', [check(required, 'pending')], /quality \/ verdict/],
  ['a required check listed as skipping', [check(required, 'skipping')], /quality \/ verdict/],
  ['a red check and a required check missing', [check('Python: tests', 'fail')], /Python: tests[\s\S]*quality \/ verdict/],
  ['a red check and a required check pending', [check('b', 'fail'), check(required, 'pending')], /"b"[\s\S]*quality \/ verdict/],
  ['an empty listing', [], /no checks/i],
]
for (const [what, checks, reason] of unproven) {
  test(`${what} fails the lane at ci although the agent says green`, async () => {
    const { result, launchedAgents } = await driveCi(ciAnswer(checks))
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, reason)
    assert.equal(result.history.at(-1).by, 'ci-0')
    assert.equal(result.history.at(-1).verdict, 'RED')
    assert.ok(!launchedAgents.includes('fix-2'))
  })
}

test('ci-relay-line: a printed rules exit code fails the lane at ci naming the exit and the printed error and launches no fixer', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { rules_code: 1, rules_error: 'HTTP 403: forbidden' })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /exited 1: HTTP 403: forbidden/)
  assert.equal(result.history.at(-1).by, 'ci-0')
  assert.equal(result.history.at(-1).verdict, 'RED')
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-relay-line: a watcher answer carrying requiredChecksError null reaches ready-to-land when the printed line proves green', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pass')], { requiredChecksError: 'null' }))
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('ci-relay-line: the head the watcher answers does not count, the printed head does', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { pr_head: 'd0d0d0d' })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /d0d0d0d/)
})

test('ci-relay-line: the checks the watcher copies do not count, the printed listing does', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { checks: [check(required, 'pass'), check('Python: tests', 'fail')] })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /Python: tests/)
})

test('ci-relay-line: a failed read of the pull request fails the lane at ci naming its exit and error', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { view_code: 1, view_error: 'no pull requests found' })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /gh api pulls exited 1: no pull requests found/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-relay-line: a nonzero gh pr checks exit leaves a green watcher unproven, naming the exit and the printed error', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { checks_code: 1, checks_error: "no checks reported on the 'b' branch" })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /gh pr checks exited 1: no checks reported on the 'b' branch/)
})

test('ci-relay-line: a nonzero gh pr checks exit with a red watcher still reaches a fixer with its quoted entries', async () => {
  const failing = [{ where: 'Python: tests', kind: 'defect', text: 'fails', rule: 'CI check Python: tests', evidence: 'boom' }]
  const { agentCalls } = await driveCi(ciAnswer([], { green: false, failing }), lane, { checks_code: 1, checks_error: 'no checks reported' })
  assert.match(agentCalls['fix-2'].prompt, /Python: tests/)
})

for (const [what, mishandling] of [['an edited line', { edit: (line) => line.replace('"count":', '"count":9') }], ['a wrong nonce', { nonce: 'ci-0-other' }]]) {
  test(`ci-relay-line: ${what} fails the lane at ci and the watcher's word is not used instead`, async () => {
    const { result } = await driveCi(ciAnswer([check(required, 'pass')]), lane, mishandling)
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /relay line/)
  })
}

test('ci-relay-line: with repo set the printer is told the repository, without it the worktree repository', async () => {
  const withRepo = await driveCi(ciAnswer([check(required, 'pass')]), { ...lane, repo: 'o/n' })
  const without = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.match(withRepo.agentCalls['ci-read-0'].prompt, / 'ci' '1' 'o\/n' '' 'ci-0-/)
  assert.match(without.agentCalls['ci-read-0'].prompt, / 'ci' '1' '' '' 'ci-0-/)
})

const proven = [
  ['a clean listing', [check(required, 'pass'), check('a', 'pass')]],
  ['a skipping check', [check(required, 'pass'), check('a', 'skipping')]],
]
for (const [what, checks] of proven) {
  test(`${what} reaches ready-to-land`, async () => {
    const { result } = await driveCi(ciAnswer(checks))
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.equal(result.history.at(-1).verdict, 'GREEN')
  })
}

test('a conflicting pull request answered with empty arrays and green false still goes to a fixer', async () => {
  const failing = [{ where: 'mergeable', kind: 'defect', text: 'conflicts', rule: 'GitHub runs no CI on a conflicting pull request', evidence: 'CONFLICTING' }]
  const { launchedAgents } = await driveCi({ head: tip, green: false, failing, checks: [], requiredChecks: [], baseChecks: [] })
  assert.ok(launchedAgents.includes('fix-2'))
})

test('green false with a failing finding still goes to a fixer', async () => {
  const failing = [{ where: 'Python: tests', kind: 'defect', text: 'fails', rule: 'CI check Python: tests', evidence: 'boom' }]
  const { launchedAgents } = await driveCi(ciAnswer([check('Python: tests', 'fail')], { green: false, failing }))
  assert.ok(launchedAgents.includes('fix-2'))
})

test('a red watcher answer without findings reaches the fixer with one finding per failed check of the printed listing', async () => {
  const failed = ['quality / check', 'quality / sonar', 'quality / verdict']
  const { agentCalls } = await driveCi(ciAnswer(failed.map(name => check(name, 'fail')), { green: false, failing: [] }))
  for (const name of failed) assert.match(agentCalls['fix-2'].prompt, new RegExp(`CI check ${name}`))
})

test('ci-relay-line: the CI brief keeps the registration wait, the re-watch rule and the rules read for pacing only, and returns no listing', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]), { ...lane, repo: 'o/n' })
  const brief = agentCalls['ci-0'].prompt
  assert.match(brief, /repos\/o\/n\/rules\/branches/)
  assert.match(brief, / -R o\/n/)
  assert.doesNotMatch(brief, /cd '\/w'/)
  assert.match(brief, /neither what you read nor its error is returned or judged/)
  assert.match(brief, /watch again; re-watching shares the cap/)
  assert.doesNotMatch(brief, /requiredChecksError|baseChecks|into checks|as head/)
})

test('without repo the CI brief runs the rules read in the worktree', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.match(agentCalls['ci-0'].prompt, /cd '\/w' && gh api repos\/\{owner\}\/\{repo\}\/rules\/branches/)
})

const drivePassingCi = (answers, options) => runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'ci-0': ciAnswer([check(required, 'pass')]), ...answers }, options)
// A signed line whose changed paths are no list, so the reading of the CI values throws on it.
const unreadableChanged = { edit: signedWith(values => ({ ...values, changed_index: 1 })) }

for (const [what, answers, options, reason] of [
  ['the CI watcher', {}, { transform: partReplaced('laneCi', "throw new Error('the child exploded')") }, /the child exploded/],
  ['the reading of the CI values', { 'ci-read-0': unreadableChanged }, {}, /relay line ended in lane-relay with TypeError: .*changed_index/],
]) {
  test(`a CI part that throws in ${what} fails the lane at ci naming the error and no printed line`, async () => {
    const { result } = await drivePassingCi(answers, options)
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, reason)
    assert.doesNotMatch(result.reason, /the printed line/)
  })
}

const redCi = (names, baseChecks) => ciAnswer([check(required, 'pass'), ...names.map(name => check(name, 'fail'))], { green: false, failing: names.map(redOnHead), ...(baseChecks ? { baseChecks } : {}) })

test('ci-shared-red: a check red on head and on the base launches no fixer and goes to the head naming it', async () => {
  const { result, launchedAgents } = await driveCi(redCi(['quality / hygiene'], [run('quality / hygiene', 'failure')]))
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /quality \/ hygiene/)
  assert.match(result.reason, /fixFirst/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-shared-red: a check red on head but green on the base still gets its fixer', async () => {
  const { launchedAgents } = await driveCi(redCi(['quality / hygiene'], [run('quality / hygiene', 'success')]))
  assert.ok(launchedAgents.includes('fix-2'))
})

test('ci-shared-red: a shared red together with a red of the lane own sends only the own red to the fixer and does not stop the lane', async () => {
  const { result, agentCalls } = await driveCi(redCi(['quality / hygiene', 'Python: tests'], [run('quality / hygiene', 'failure'), run('Python: tests', 'success')]))
  assert.notEqual(result.status, 'awaiting-head')
  assert.match(agentCalls['fix-2'].prompt, /Python: tests/)
  assert.doesNotMatch(agentCalls['fix-2'].prompt, /quality \/ hygiene/)
})

test('ci-shared-red: findings quoted as path:line under a shared check stay out of the fixer while another check own findings go in', async () => {
  const sonarFinding = { where: 'src/a.py:4', kind: 'defect', text: 'duplicated lines', rule: 'python:S1192', evidence: 'sonar src/a.py:4' }
  const sharedJob = { ...redJob('quality / sonar', 'Run sonar'), findings: [sonarFinding] }
  const ownJob = redJob('quality / check', 'Run check', ['11', '23'])
  const baseChecks = [run('quality / sonar', 'failure'), run('quality / check', 'success')]
  const answer = ciAnswer([check(required, 'pass'), check('quality / sonar', 'fail'), check('quality / check', 'fail')], { green: false, failing: [sonarFinding, ...ownJob.findings], red: [sharedJob, ownJob], baseChecks })
  const { agentCalls } = await driveCi(answer)
  assert.match(agentCalls['fix-2'].prompt, /quality \/ check/)
  assert.doesNotMatch(agentCalls['fix-2'].prompt, /src\/a\.py:4/)
})

test('ci-derived-red: a red check the watcher returns without a finding of its own stays out of the fixer and the tip stays red', async () => {
  const testJob = redJob('Python: tests', 'Run the python tests')
  const derivedJob = { ...redJob('quality / sonar', 'Download the coverage', ['11', '23']), findings: [] }
  const answer = ciAnswer([check(required, 'pass'), check(testJob.name, 'fail'), check(derivedJob.name, 'fail')], { green: false, failing: testJob.findings, red: [testJob, derivedJob] })
  const { result, agentCalls } = await driveCi(answer)
  assert.match(agentCalls['fix-2'].prompt, /Python: tests/)
  assert.doesNotMatch(agentCalls['fix-2'].prompt, /quality \/ sonar/)
  assert.equal(result.history.find(entry => entry.by === 'ci-0').verdict, 'RED')
})

test('ci-run-list: a run listing that fails for another reason than the network ends the lane at ci naming the exit and the error', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { runlist_code: 4, runlist_error: 'HTTP 403: rate limit' })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /workflow runs.*gh run list exited 4: HTTP 403: rate limit/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-changed-list: a changed-file listing that fails for another reason than the network ends the lane at ci naming the exit and the error', async () => {
  const { result, launchedAgents } = await driveCi(ciAnswer([check(required, 'pass')]), lane, { changed_code: 4, changed_error: 'HTTP 403: rate limit' })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /changed files.*gh api exited 4: HTTP 403: rate limit/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-run-wait: the ci brief tells the watcher to read the head workflow runs and keep watching while one is open', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.match(agentCalls['ci-0'].prompt, /gh run list --commit/)
  assert.match(agentCalls['ci-0'].prompt, /while any run is not completed, watch again/)
})

for (const [what, baseChecks] of [['an empty baseChecks', []], ['no baseChecks', undefined], ['a base run of the same name still pending', [run('quality / hygiene', null)]], ['a name missing on the base', [run('other', 'failure')]]]) {
  test(`ci-shared-red: ${what} runs CI fixing as before`, async () => {
    const { launchedAgents } = await driveCi(redCi(['quality / hygiene'], baseChecks))
    assert.ok(launchedAgents.includes('fix-2'))
  })
}

test('ci-shared-red: a base check whose latest completed run passed is no shared red, even when an earlier run failed', async () => {
  const { launchedAgents } = await driveCi(redCi(['quality / hygiene'], [run('quality / hygiene', 'failure', '2026-11-13T10:00:00Z'), run('quality / hygiene', 'success', '2026-11-13T11:00:00Z')]))
  assert.ok(launchedAgents.includes('fix-2'))
})

test('ci-shared-red: a base check whose latest completed run failed is shared red, whatever the order of the listing', async () => {
  const { result, launchedAgents } = await driveCi(redCi(['quality / hygiene'], [run('quality / hygiene', 'failure', '2026-11-13T11:00:00Z'), run('quality / hygiene', 'success', '2026-11-13T10:00:00Z')]))
  assert.equal(result.status, 'awaiting-head')
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-shared-red: two runs completed at the same second: the higher id is the latest', async () => {
  const failed = run('quality / hygiene', 'failure')
  const passed = run('quality / hygiene', 'success')
  const { launchedAgents } = await driveCi(redCi(['quality / hygiene'], [passed, failed]))
  assert.ok(launchedAgents.includes('fix-2'))
})

test('ci-shared-red: a shared red with a blocking end-to-end finding gives the fixer only the end-to-end finding', async () => {
  const e2eFinding = { where: 'flow.py:3', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }
  const answers = { ...reachesCi, 'e2e-0': { verdict: 'FAIL', blocking: [e2eFinding], followups: [] }, 'ci-0': redCi(['quality / hygiene'], [run('quality / hygiene', 'failure')]) }
  const { agentCalls } = await runLane({ ...lane, foldIn: [tidy] }, answers)
  const brief = agentCalls['fix-2'].prompt
  assert.match(brief, /flow\.py:3/)
  assert.doesNotMatch(brief, /quality \/ hygiene/)
})

test('ci-shared-red: base runs spread over several pages are all searched for the failure', async () => {
  const { result } = await driveCi(redCi(['quality / hygiene'], [run('a', 'success'), run('b', 'success'), run('quality / hygiene', 'failure')]))
  assert.equal(result.status, 'awaiting-head')
})

const registrationLoopOf = (brief) => brief.match(/for i in \$\(seq 1 5\); do .*?; done/)[0]

for (const [what, args] of [['without repo', lane], ['with repo', { ...lane, repo: 'o/n' }]]) {
  test(`ci-registration-wait: ${what} the registration wait stands after the conflicting-PR sentence and before the watch`, async () => {
    const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]), args)
    const brief = agentCalls['ci-0'].prompt
    const at = brief.indexOf('for i in $(seq 1 5); do')
    const loop = registrationLoopOf(brief)
    assert.match(loop, /gh pr checks 1( -R o\/n)? --json name --jq length/)
    assert.equal(loop.includes('-R o/n'), Boolean(args.repo))
    if (!args.repo) assert.ok(brief.slice(0, at).endsWith("`cd '/w' && "), 'the loop runs in the worktree')
    assert.ok(at > brief.indexOf('CONFLICTING'), 'the wait follows the conflicting-PR sentence')
    assert.ok(at < brief.indexOf('--watch'), 'the wait precedes the watch')
    assert.match(brief, /at most 4 commands in all \(about 20 minutes after the push\)/)
    assert.doesNotMatch(brief, /no CI checks ran on the head commit/)
  })
}

const runRegistrationLoop = (neverRegisters, scratch, mergeable = 'MERGEABLE') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registration-loop-'))
  const counter = path.join(dir, 'calls')
  const checksCount = neverRegisters ? 'echo 0' : `[ "$(wc -l < '${counter}')" -ge 3 ] && echo 2 || exit 1`
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n[ "$2" = view ] && { echo ${mergeable}; exit 0; }\necho x >> '${counter}'\n${checksCount}\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const result = spawnSync('bash', ['-c', scratch], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' })
  const tries = fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0
  return { status: result.status, tries, printed: result.stdout.trim() }
}

test('ci-registration-wait: the loop ends at the first positive check count', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.deepEqual(runRegistrationLoop(false, registrationLoopOf(agentCalls['ci-0'].prompt)), { status: 0, tries: 3, printed: '' })
})

test('ci-registration-wait: the loop stops after 5 tries with status 0 when no check ever registers', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.deepEqual(runRegistrationLoop(true, registrationLoopOf(agentCalls['ci-0'].prompt)), { status: 0, tries: 5, printed: '' })
})

for (const [mergeable, behaviour, expected] of [
  ['CONFLICTING', 'ends the wait at the first poll with CONFLICTING printed', { status: 0, tries: 0, printed: 'CONFLICTING' }],
  ['UNKNOWN', 'keeps the wait going for all 5 tries', { status: 0, tries: 5, printed: '' }],
]) {
  test(`ci-registration-wait: a ${mergeable} pull request ${behaviour}`, async () => {
    const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
    assert.deepEqual(runRegistrationLoop(true, registrationLoopOf(agentCalls['ci-0'].prompt), mergeable), expected)
  })
}

test('ci-registration-wait: the watcher is told to return the mergeable entry when the wait prints CONFLICTING', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.match(agentCalls['ci-0'].prompt, /When it prints CONFLICTING.*return the conflict entry above/)
})

const lockBusy = { verdict: 'failed', lockBusy: true, blocking: [], followups: [] }
const loadWaits = [
  ['green', ciAnswer([check(required, 'pass')]), /green/],
  ['unreadable', { problem: 'lane-ci failed: boom' }, /not readable/],
]
for (const [what, ci, state] of loadWaits) {
  test(`load-wait: the load staying high twice with CI ${what} go to the head at test and launch no fixer`, async () => {
    const { result, launchedAgents } = await runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'e2e-0': lockBusy, 'e2e-1': lockBusy, 'ci-0': ci, 'ci-1': ci })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'test'])
    assert.match(result.reason, /^load wait:/)
    assert.match(result.reason, state)
    assert.match(result.reason, /pr and tip/)
    assert.ok(!launchedAgents.some(agent => agent.startsWith('fix-2')))
  })
}

const cell = (result) => ({ cell: `a ${result} cell`, result, command: 'node run.mjs', exit: result === 'held' ? '0' : '1' })
const testerAnswer = (cells) => ({ ...reachesCi['e2e-0'], cells })
const withoutHeldCell = [
  ['no cells at all', []],
  ['only cells that were not driven', [cell('not driven'), cell('not driven')]],
  ['only failed cells', [cell('failed')]],
]
for (const [what, cells] of withoutHeldCell) {
  test(`a tester PASS with ${what} fails the lane at test`, async () => {
    const { result } = await runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'e2e-0': testerAnswer(cells), 'ci-0': ciAnswer([check(required, 'pass')]) })
    assert.deepEqual([result.status, result.stage], ['failed', 'test'])
    assert.match(result.reason, /a PASS without driven cells/)
  })
}

test('the cells of a tester PASS reach the result history, held, failed and not driven alike', async () => {
  const cells = [cell('held'), cell('failed'), cell('not driven')]
  const { result } = await runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'e2e-0': testerAnswer(cells), 'ci-0': ciAnswer([check(required, 'pass')]) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(result.history.find(entry => entry.by === 'e2e-0').cells, cells)
})

// The fixer starts at once when CI is red; the tester is awaited only when CI has nothing of its own to fix.
const ciWatches = (launchedAgents) => launchedAgents.filter(label => /^ci-\d+$/.test(label))

test('ci-fixer-at-once: CI red for several rounds starts a fixer each round and issues exactly one tester call', tolerates, async () => {
  const tester = heldTester()
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': tester.answer,
    'ci-0': roundRed(0), 'ci-1': roundRed(1), 'ci-2': roundRed(2), 'ci-3': roundRed(3, () => tester.resolve(PASS)), 'ci-4': greenCi(roundTip(4)),
    'fix-1': reviewedRoundFix(1), 'fix-2': reviewedRoundFix(2), 'fix-3': reviewedRoundFix(3), 'fix-4': reviewedRoundFix(4),
  }
  const { result, launchedAgents } = await runLane({ ...resumeArgs, budgets: { ci: 5 } }, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  assert.deepEqual(launchedAgents.filter(label => /^fix-\d+$/.test(label)), ['fix-1', 'fix-2', 'fix-3', 'fix-4'])
})

test('ci-fixer-at-once: a tester answering with blocking findings after two CI-only fix rounds puts them into the next fix batch', tolerates, async () => {
  const tester = heldTester()
  const late = { where: 'flow.py:9', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }
  const answers = {
    'r0-review': APPROVE, 'e2e-0': tester.answer, 'e2e-1': PASS,
    'ci-0': roundRed(0), 'ci-1': roundRed(1), 'ci-2': roundRed(2, () => tester.resolve({ verdict: 'FAIL', blocking: [late], followups: [] })), 'ci-3': greenCi(roundTip(3)),
    'fix-1': roundFix(1), 'fix-2': roundFix(2), 'fix-3': { ...resumeFix, head: roundTip(3), parents: [roundTip(2)], files: ['tests/flow.py'], regression: [{ finding: 1, test: 't.py::t', before: 'failed', after: 'passed' }] },
    'r1-review': APPROVE, 'r2-review': APPROVE, 'r3-review': APPROVE, 'ci-4': greenCi(roundTip(3)),
  }
  const { agentCalls, launchedAgents, result } = await runLane(resumeArgs, answers)
  assert.doesNotMatch(agentCalls['fix-1'].prompt, /flow\.py:9/)
  assert.doesNotMatch(agentCalls['fix-2'].prompt, /flow\.py:9/)
  assert.match(agentCalls['fix-3'].prompt, /flow\.py:9/)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
})

const lateFinding = { where: 'flow.py:9', kind: 'defect', text: 'the flow loses data', rule: 'no data loss', evidence: 'repro' }
const lateFix = { ...resumeFix, head: roundTip(3), parents: [roundTip(2)], files: ['tests/flow.py'], regression: [{ finding: 1, test: 't.py::t', before: 'failed', after: 'passed' }] }

test('ci-budget-key: a fix round with red CI that carries a tester finding charges the ci budget', tolerates, async () => {
  const tester = heldTester()
  const answers = {
    'r0-review': APPROVE, 'e2e-0': tester.answer, 'e2e-1': PASS,
    'ci-0': roundRed(0), 'ci-1': roundRed(1), 'ci-2': roundRed(2, () => tester.resolve({ verdict: 'FAIL', blocking: [lateFinding], followups: [] })), 'ci-3': greenCi(roundTip(3)),
    'fix-1': roundFix(1), 'fix-2': roundFix(2), 'fix-3': lateFix,
    'r1-review': APPROVE, 'r2-review': APPROVE, 'r3-review': APPROVE, 'ci-4': greenCi(roundTip(3)),
  }
  const { result } = await runLane({ ...resumeArgs, budgets: { ci: 5 } }, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.spent.ci, 3)
  assert.equal(result.spent.test, 0)
})

test('ci-budget-key: a fix round with green CI that carries only a tester finding charges the test budget', tolerates, async () => {
  const answers = {
    'r0-review': APPROVE, 'e2e-0': { verdict: 'FAIL', blocking: [lateFinding], followups: [] }, 'e2e-1': PASS,
    'ci-0': greenCi(resumeArgs.tip), 'fix-1': { ...lateFix, parents: [resumeArgs.tip] }, 'r1-review': APPROVE, 'ci-1': greenCi(roundTip(3)),
  }
  const { result } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.spent.test, 1)
  assert.equal(result.spent.ci, 0)
})

// The tester raises lateFinding on the tip it started on, after a CI fix has moved the lane to roundTip(1); the second fixer finds it met and commits nothing.
const testerFailed = { verdict: 'FAIL', blocking: [lateFinding], followups: [] }
const metByTheCiFix = (finding = 1) => satisfied(lateFinding, 'tests/flow.py already passes at the tip', finding)
const nothingToDo = (resolved) => ({ ...unchangedFix, head: roundTip(1), resolved })
const testerAnswersAfterTheCiFix = ({ raised = testerFailed, ciAtAnswer = greenCi(roundTip(1)), resolved = [metByTheCiFix()], regression = [], retest = PASS } = {}) => {
  const tester = heldTester()
  return runLane(resumeArgs, {
    'r0-review': APPROVE, 'e2e-0': tester.answer, 'e2e-1': retest,
    'ci-0': roundRed(0), 'ci-1': ciAtAnswer, 'ci-2': greenCi(roundTip(1)), 'ci-3': greenCi(roundTip(1)),
    'fix-1': reviewedRoundFix(1), 'r1-review': () => { tester.resolve(raised); return APPROVE }, 'fix-2': { ...nothingToDo(resolved), regression }, 'fix-3': nothingToDo(resolved),
  })
}

const testerFailedWithDraft = { ...testerFailed, blocking: [{ ...lateFinding, testDraft: '/s/flow_test.py' }] }
const draftRun = (after) => [{ finding: 1, test: 'tests/flow.py::t', before: 'passed', after }]

for (const [what, shape] of [
  ['without a test draft', {}],
  ['with a test draft', { raised: testerFailedWithDraft }],
  ['with a test draft, shown met by running it,', { raised: testerFailedWithDraft, regression: draftRun('passed') }],
]) {
  test(`a tester finding ${what} that a CI fix already met sends the current tip to a new tester`, tolerates, async () => {
    const { result, launchedAgents, agentCalls } = await testerAnswersAfterTheCiFix(shape)
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
    assert.ok(!launchedAgents.includes('r2-review'))
    assert.match(agentCalls['e2e-1'].prompt, /flow\.py:9/)
    assert.equal(result.tip, roundTip(1))
  })
}

test('a fixer claim that a tester finding is met does not land the lane when the new tester raises it again', tolerates, async () => {
  const { result } = await testerAnswersAfterTheCiFix({ retest: testerFailed })
  assert.deepEqual([result.status, result.reason], ['unresolved', 'a finding came back unchanged after its fix'])
})

for (const [what, shape] of [
  ['the tester finding lacks evidence', { resolved: [satisfied(lateFinding, ' ', 1)] }],
  ['a CI finding of the current tip is in the batch', { ciAtAnswer: roundRed(1), resolved: [metByTheCiFix(1), metByTheCiFix(2)] }],
]) {
  test(`an unchanged tip still fails when ${what}, although the tester started on an earlier tip`, tolerates, async () => {
    const { result, launchedAgents } = await testerAnswersAfterTheCiFix(shape)
    assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
    assert.match(result.reason, /the fixer changed nothing/)
    assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  })
}

test('a tester finding claimed met whose test failed on the current tip still fails', tolerates, async () => {
  const { result } = await testerAnswersAfterTheCiFix({ raised: testerFailedWithDraft, regression: draftRun('failed') })
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /did not pass after its fix/)
})

test('an unchanged tip still fails when the tester started on the current tip', tolerates, async () => {
  const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': testerFailed, 'ci-0': greenCi(resumeArgs.tip), 'fix-1': { ...unchangedFix, resolved: [metByTheCiFix()] } })
  assert.deepEqual([result.status, result.stage], ['failed', 'fix'])
  assert.match(result.reason, /the fixer changed nothing/)
})

test('ci-budget-key: a fix round with red CI but no failing entry and no tester finding charges the ci budget', tolerates, async () => {
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': PASS,
    'ci-0': ciAnswer([check('lint', 'fail')], { head: resumeArgs.tip, green: false }), 'fix-1': reviewedRoundFix(1), 'r1-review': APPROVE, 'ci-1': greenCi(roundTip(1)),
  }
  const { result } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.spent.ci, 1)
  assert.equal(result.spent.test, 0)
})

test('ci-fixer-at-once: CI green with a tester PASS holding a cell ends ready-to-land after one tester and one CI watch', tolerates, async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeArgs.tip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual([testerLabels(launchedAgents), ciWatches(launchedAgents)], [['e2e-0'], ['ci-0']])
})

test('ci-fixer-at-once: a lock-busy tester is retried inline without another CI watch', tolerates, async () => {
  const { result, launchedAgents } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': lockBusy, 'e2e-1': PASS, 'ci-0': greenCi(resumeArgs.tip), 'ci-1': greenCi(resumeArgs.tip) })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
  assert.deepEqual(ciWatches(launchedAgents), ['ci-0'])
})

test('ci-fixer-at-once: a tester PASS on a tip a later fix changed in production starts a new tester before ready-to-land', tolerates, async () => {
  const tester = heldTester()
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': tester.answer, 'e2e-1': PASS,
    'ci-0': roundRed(0), 'ci-1': roundRed(1, () => tester.resolve(PASS)), 'ci-2': greenCi(roundTip(2)),
    'fix-1': { ...resumeFix, head: roundTip(1), files: ['src/x.py'], regression: [] }, 'r1-review': APPROVE, 'fix-2': reviewedRoundFix(2),
  }
  const { result, launchedAgents } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
  assert.equal(result.tip, roundTip(2))
})

const fixRangeText = (from) => `git diff ${from}..HEAD`
const testerRounds = [
  ['a second round after a tester FAIL carries the first round start and the finding place', () => ({
    'e2e-0': { verdict: 'FAIL', blocking: [lateFinding], followups: [] }, 'e2e-1': PASS,
    'ci-0': greenCi(resumeArgs.tip), 'fix-1': { ...lateFix, parents: [resumeArgs.tip] }, 'r1-review': APPROVE, 'ci-1': greenCi(roundTip(3)),
  }), [fixRangeText(resumeArgs.tip), 'flow.py:9']],
  ['a second round after a tester PASS and a production fix carries the range and no findings', () => ({
    ...roundReviews, 'e2e-0': PASS, 'e2e-1': PASS,
    'ci-0': roundRed(0), 'ci-1': greenCi(roundTip(1)),
    'fix-1': { ...resumeFix, head: roundTip(1), files: ['src/x.py'], regression: [] }, 'r1-review': APPROVE,
  }), [fixRangeText(resumeArgs.tip), 'none']],
]
for (const [what, answers, expected] of testerRounds) {
  test(`tester-delta: ${what}`, tolerates, async () => {
    const { agentCalls, result } = await runLane(resumeArgs, { 'r0-review': APPROVE, ...answers() })
    assert.equal(result.status, 'ready-to-land', result.reason)
    for (const text of expected) assert.ok(agentCalls['e2e-1'].prompt.includes(text), `the second tester prompt lacks ${text}`)
    await briefStates(agentCalls['e2e-1'].prompt, 'TESTER_FIX_RECHECK_SCOPE_RULE')
  })
}

test('tester-delta: a CI fix that moves the tip while the first tester runs leaves the range at the tip that round started on', tolerates, async () => {
  const tester = heldTester()
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': tester.answer, 'e2e-1': PASS,
    'ci-0': roundRed(0), 'ci-1': () => { tester.resolve(PASS); return greenCi(roundTip(1)) }, 'ci-2': greenCi(roundTip(1)),
    'ci-read-1': { pr_head: roundTip(1), checks: greenCi(roundTip(1)).checks, required: ['quality / verdict'] }, 'fix-1': { ...resumeFix, head: roundTip(1), files: ['src/x.py'], regression: [] },
  }
  const { agentCalls, result } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(agentCalls['e2e-1'].prompt.includes(fixRangeText(resumeArgs.tip)), 'the second tester prompt lacks the first round start')
})

test('tester-delta: a CI-only fix after a tester PASS lists no findings in the range', tolerates, async () => {
  const { agentCalls } = await runLane(resumeArgs, { 'r0-review': APPROVE, ...testerRounds[1][1]() })
  assert.doesNotMatch(agentCalls['e2e-1'].prompt, /\n1\. /)
})

test('tester-delta: the first round and a lock-busy retry of it carry no range', tolerates, async () => {
  const { agentCalls } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': lockBusy, 'e2e-1': PASS, 'ci-0': greenCi(resumeArgs.tip), 'ci-1': greenCi(resumeArgs.tip) })
  for (const label of ['e2e-0', 'e2e-1']) assert.doesNotMatch(agentCalls[label].prompt, /git diff \S+\.\.HEAD/)
})

test('ci-fixer-at-once: a lock-busy tester does not hold a red CI back from the fixer', tolerates, async () => {
  const retry = heldTester()
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': lockBusy, 'e2e-1': retry.answer,
    'ci-0': roundRed(0), 'ci-1': () => { retry.resolve(PASS); return greenCi(roundTip(1)) }, 'ci-read-1': { pr_head: roundTip(1), checks: greenCi(roundTip(1)).checks, required: ['quality / verdict'] }, 'fix-1': reviewedRoundFix(1),
  }
  const { result, launchedAgents } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(launchedAgents.includes('fix-1'))
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
})

test('ci-fixer-at-once: a retry that is lock-busy again while CI is red again goes to the head with the red check named', tolerates, async () => {
  const answers = { 'r0-review': APPROVE, 'e2e-0': lockBusy, 'e2e-1': lockBusy, 'ci-0': roundRed(0), 'ci-1': roundRed(1), 'fix-1': roundFix(1), 'r1-review': APPROVE }
  const { result, launchedAgents } = await runLane(resumeArgs, answers)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'test'])
  assert.match(result.reason, /red[\s\S]*t\.py:1/)
  assert.ok(launchedAgents.includes('fix-1'))
  assert.ok(!launchedAgents.includes('fix-2'))
})

test('ci-fixer-at-once: a follow-up of a tester that settles after a fix moved the tip is raised before the returned tip', tolerates, async () => {
  const tester = heldTester()
  const followup = { where: 'late.py:1', text: 'tidy it', kind: 'follow-up' }
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': tester.answer,
    'ci-0': roundRed(0), 'ci-1': () => { tester.resolve({ ...PASS, followups: [followup] }); return greenCi(roundTip(1)) },
    'ci-read-1': { pr_head: roundTip(1), checks: greenCi(roundTip(1)).checks, required: ['quality / verdict'] }, 'fix-1': reviewedRoundFix(1),
  }
  const { result } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(result.raisedBeforeTip.map(f => f.where), ['late.py:1'])
})

test('ci-rate-limit-wait: the watcher brief tells the watcher to wait and repeat a gh command the rate limit refused', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]), lane)
  await briefStates(agentCalls['ci-0'].prompt, 'RATE_LIMIT_RETRY_RULE')
})

const orphanedEntry = { where: 'quality/baseline.toml', kind: 'defect', text: 'orphaned clone entry for src/personas/ownership.py', rule: 'quality clone', evidence: 'orphaned baseline entry' }
const baselineRemoval = (touched_paths) => ({ ...resumeFix, regression: [{ finding: 1, test: 'quality/baseline.toml', before: 'passed', after: 'passed', resolution: 'removed' }], touched_paths })
const driveOrphanedEntry = (touched_paths) => runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { head: resumeTip, green: false, failing: [orphanedEntry] }, 'r1-review': APPROVE, 'fix-1': baselineRemoval(touched_paths), 'ci-1': greenCi(resumeFixedTip) })

test('ci-orphaned-entry: the watcher brief puts an orphaned baseline or allowlist entry under the baseline file and the code path in the text', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  await briefStates(agentCalls['ci-0'].prompt, 'STALE_BASELINE_ENTRY_RULE')
})

test('ci-quality-red-lines: the watcher brief takes a quality check\'s blocking findings only from ! or ✗ lines under an area its summary does not call clean', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  const brief = agentCalls['ci-0'].prompt
  await briefStates(brief, 'QUALITY_LOG_AREA_RULE')
})

test('ci-orphaned-entry: a fixer that removes the entry of a baseline-file finding and answers removed passes the removal check', async () => {
  const { result } = await driveOrphanedEntry(['quality/baseline.toml'])
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('a CI read that answers nothing fails the lane at ci naming the missing read', async () => {
  const { result } = await driveCi(greenCi(tip), lane, undefined, { 'ci-read-0': null })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /ended without reading the CI values/)
})

for (const [what, ci, read, reason] of [
  ['a read that failed', ciAnswer([check(required, 'pass')], { head: resumeTip }), { 'ci-read-0': { rules_code: 1, rules_error: 'HTTP 403: forbidden' } }, /HTTP 403: forbidden/],
  ['a green verdict the check listing does not prove', ciAnswer([check(required, 'pass'), check('b', 'fail')], { head: resumeTip }), {}, /the check listing does not prove it/],
]) {
  test(`a stop for ${what} carries the findings of a tester that had already failed`, async () => {
    const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': testerFailed, 'ci-0': ci, ...read })
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'], result.reason)
    assert.match(result.reason, reason)
    assert.deepEqual([result.testerAtStop?.verdict, result.testerAtStop?.blocking[0].text], ['FAIL', lateFinding.text])
  })
}
