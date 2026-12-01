// The lane workflow reports CI green only from the printed check values of the tip, never from the CI agent's word.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, FAKE_GH, FAKE_QUALITY, noWait, resumeTip, resumeFixedTip, partReplaced, runCommandLine, installFake, resumeArgs, resumeFix, roundTip, roundRed, roundFix, reviewedRoundFix, roundReviews, heldTester, PASS, APPROVE, greenCi, tidy, redOnHead, run, redJob, tip, lane, reachesCi, required, check, ciAnswer, driveCi, tolerates } from './lane_workflow_harness.mjs'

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
  test(`AC-ci-listing-proof: ${what} fails the lane at ci although the agent says green`, async () => {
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
  assert.match(withRepo.agentCalls['ci-read-0'].prompt, / ci 1 'o\/n' '' 'ci-0-/)
  assert.match(without.agentCalls['ci-read-0'].prompt, / ci 1 '' '' 'ci-0-/)
})

const proven = [
  ['a clean listing', [check(required, 'pass'), check('a', 'pass')]],
  ['a skipping check', [check(required, 'pass'), check('a', 'skipping')]],
]
for (const [what, checks] of proven) {
  test(`AC-ci-listing-proof: ${what} reaches ready-to-land`, async () => {
    const { result } = await driveCi(ciAnswer(checks))
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.equal(result.history.at(-1).verdict, 'GREEN')
  })
}

test('AC-ci-listing-proof: a conflicting pull request answered with empty arrays and green false still goes to a fixer', async () => {
  const failing = [{ where: 'mergeable', kind: 'defect', text: 'conflicts', rule: 'GitHub runs no CI on a conflicting pull request', evidence: 'CONFLICTING' }]
  const { launchedAgents } = await driveCi({ head: tip, green: false, failing, checks: [], requiredChecks: [], baseChecks: [] })
  assert.ok(launchedAgents.includes('fix-2'))
})

test('AC-ci-listing-proof: green false with a failing finding still goes to a fixer', async () => {
  const failing = [{ where: 'Python: tests', kind: 'defect', text: 'fails', rule: 'CI check Python: tests', evidence: 'boom' }]
  const { launchedAgents } = await driveCi(ciAnswer([check('Python: tests', 'fail')], { green: false, failing }))
  assert.ok(launchedAgents.includes('fix-2'))
})

test('AC-ci-listing-proof: a red watcher answer without findings reaches the fixer with one finding per failed check of the printed listing', async () => {
  const failed = ['quality / check', 'quality / sonar', 'quality / verdict']
  const { agentCalls } = await driveCi(ciAnswer(failed.map(name => check(name, 'fail')), { green: false, failing: [] }))
  for (const name of failed) assert.match(agentCalls['fix-2'].prompt, new RegExp(`CI check ${name}`))
})

test('AC-ci-listing-proof: green false with all checks passing does not become ready-to-land', async () => {
  const { result } = await driveCi(ciAnswer([check(required, 'pass')], { green: false }))
  assert.notEqual(result.status, 'ready-to-land')
  assert.equal(result.history.at(-1).verdict, 'RED')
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

test('AC-ci-listing-proof: without repo the CI brief runs the rules read in the worktree', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.match(agentCalls['ci-0'].prompt, /cd '\/w' && gh api repos\/\{owner\}\/\{repo\}\/rules\/branches/)
})

const drivePassingCi = (options) => runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'ci-0': ciAnswer([check(required, 'pass')]) }, options)

test('a CI part that throws fails the lane at ci naming the error', async () => {
  const { result } = await drivePassingCi({ transform: partReplaced('laneCi', "throw new Error('the child exploded')") })
  assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
  assert.match(result.reason, /the child exploded/)
})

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
    assert.match(brief, /no CI checks ran on the head commit/)
  })
}

const runRegistrationLoop = (neverRegisters, scratch) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registration-loop-'))
  const counter = path.join(dir, 'calls')
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho x >> '${counter}'\n${neverRegisters ? 'echo 0' : `[ "$(wc -l < '${counter}')" -ge 3 ] && echo 2 || exit 1`}\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const result = spawnSync('bash', ['-c', scratch], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' })
  return { status: result.status, tries: fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length }
}

test('ci-registration-wait: the loop ends at the first positive check count', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.deepEqual(runRegistrationLoop(false, registrationLoopOf(agentCalls['ci-0'].prompt)), { status: 0, tries: 3 })
})

test('ci-registration-wait: the loop stops after 5 tries with status 0 when no check ever registers', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.deepEqual(runRegistrationLoop(true, registrationLoopOf(agentCalls['ci-0'].prompt)), { status: 0, tries: 5 })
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

// A lane whose verdict, and perhaps Sonar, is red: the printer reads the verdict job log through a fake gh and asks quality's merge door a dry run through a fake quality.
const verdictLink = 'https://github.com/o/n/actions/runs/11/job/22'
const loosenLine = (text) => `verdict\tUNKNOWN STEP\t2026-11-08T04:00:00.0000000Z \u001b[31m${text}\u001b[0m`
const declaredOnly = loosenLine('! red · only declared loosenings · only the door merges it · 3s')
const sonar = 'quality / sonar'
const harnessGhWithRunLog = (t, { logLines, logCode = 0, logError }) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-ci-gh-'))
  t.after(() => fs.rmSync(bin, { recursive: true }))
  fs.writeFileSync(path.join(bin, 'log'), logLines.join('\n'))
  installFake(bin, 'gh', FAKE_GH)
  installFake(bin, 'quality', FAKE_QUALITY)
  return { bin, calls: path.join(bin, 'gh.run-view'), doorCalls: path.join(bin, 'quality.door'), logCode, logError }
}
// The argument lists the fake quality was called with, one per dry run.
const doorCalls = (gh) => fs.existsSync(gh.doorCalls) ? fs.readFileSync(gh.doorCalls, 'utf8').trim().split('\n') : []
// The printer's other gh reads (rules, changed files, runs) answer an empty list.
const emptyGhReads = { FAKE_RULES: '[]', FAKE_RULES_CODE: 0, FAKE_FILES: '[]', FAKE_CHANGED_CODE: 0, FAKE_RUNLIST: '[]', FAKE_RUNLIST_CODE: 0, FAKE_BASE_RUNS: '[]' }
const printerEnvironment = ({ bin, logCode = 0, logError }, checks, head, baseRuns, door) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_PR_HEAD: head, FAKE_VIEW_CODE: 0, FAKE_CHECKS: JSON.stringify(checks), FAKE_CHECKS_CODE: 0, ...emptyGhReads, FAKE_BASE_RUNS: JSON.stringify(baseRuns.map(baseRun => ({ check_runs: [baseRun] }))), FAKE_RUN_LOG: path.join(bin, 'log'), FAKE_RUN_VIEW_CODE: logCode, ...(logError !== undefined && { FAKE_RUN_VIEW_ERROR: logError }), FAKE_DOOR_CODE: door.code ?? 1, FAKE_DOOR_ERROR: door.error ?? '', FAKE_DOOR_SLEEP: door.sleep ?? '' })
const printLine = (prompt, environment) => runCommandLine(prompt.split('\n').at(-1).replace(/^cd '[^']*' && /, ''), { cwd: os.tmpdir(), env: environment })
// The ci-read answer of a scenario; the dry run exits as `door` says, refused (1) by default.
const printingWith = (gh, checks, head = tip, baseRuns = [], door = {}) => (prompt) => ({ printed: printLine(prompt, printerEnvironment(gh, checks, head, baseRuns, door)) })
const redVerdict = [{ name: required, bucket: 'fail', link: verdictLink }, { name: 'Python: tests', bucket: 'pass', link: 'https://github.com/o/n/actions/runs/11/job/23' }]
const redSonar = [...redVerdict, { name: sonar, bucket: 'fail', link: 'https://github.com/o/n/actions/runs/11/job/25' }]
const verdictFailing = [{ where: required, kind: 'defect', text: 'red', rule: 'CI check quality / verdict', evidence: 'red' }]
const sonarFailing = [...verdictFailing, { where: sonar, kind: 'defect', text: 'a sonar finding', rule: 'CI check quality / sonar', evidence: 'red' }]
const verdictRedCi = ciAnswer([], { green: false, failing: verdictFailing })
const sonarRedCi = ciAnswer([], { green: false, failing: sonarFailing })
const closingLine = (text) => loosenLine(`! red · ${text} · 3s`)
// The verdict, and Sonar, are red on the base tip too: only the closing line of the verdict log tells whether the lane's own diff adds a cause that exists on a pull request alone.
const verdictRedOnBase = [run(required, 'failure')]
const redOnBase = [run(required, 'failure'), run(sonar, 'failure')]
const ciFixer = 'fix-2'
const driveDoor = async (t, { log = [declaredOnly], logCode, checks = redVerdict, ci = verdictRedCi, baseRuns, door }) => {
  const gh = harnessGhWithRunLog(t, { logLines: log, logCode })
  return { gh, ...await driveCi(ci, lane, printingWith(gh, checks, tip, baseRuns, door)) }
}
const doorRefusals = [[1, 'error: base behind'], [2, `error: no pull request ${tip}`], [127, '']]

for (const [what, checks, ci] of [['the verdict and Sonar red', redSonar, sonarRedCi], ['the verdict red alone', redVerdict, verdictRedCi]]) {
  test(`ci-door-dry-run: an accepted dry run with ${what} ends ready-to-land with the door action, no fixer and a DOOR history entry without findings`, async (t) => {
    const { result, launchedAgents, gh } = await driveDoor(t, { checks, ci, door: { code: 0 } })
    assert.equal(result.status, 'ready-to-land', result.reason)
    assert.match(result.requiredHeadActions.join('\n'), /merge door/)
    assert.ok(!launchedAgents.includes(ciFixer))
    assert.deepEqual(doorCalls(gh), [`merge o/n#${lane.pr} --head ${tip} --dry-run`])
    const entry = result.history.find(({ by }) => by === 'ci-0')
    assert.deepEqual([entry.verdict, entry.blocking], ['DOOR', []])
  })
}

test('ci-door-dry-run: an accepted dry run ends ready-to-land also when the verdict is red on main too', async (t) => {
  const { result, launchedAgents } = await driveDoor(t, { baseRuns: verdictRedOnBase, door: { code: 0 } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.ok(!launchedAgents.includes(ciFixer))
})

test('ci-door-dry-run: an accepted dry run ignores a verdict job log that cannot be read', async (t) => {
  const { result } = await driveDoor(t, { log: [], logCode: 1, baseRuns: verdictRedOnBase, door: { code: 0 } })
  assert.equal(result.status, 'ready-to-land', result.reason)
})

for (const [code, error] of doorRefusals) {
  test(`ci-door-dry-run: a dry run that exits ${code} with a Sonar red from the pull request's own findings starts a fixer`, async (t) => {
    const { launchedAgents } = await driveDoor(t, { checks: redSonar, ci: sonarRedCi, door: { code, error } })
    assert.ok(launchedAgents.includes(ciFixer))
  })
}

test('ci-door-dry-run: a refused dry run with a Sonar red shared with main ends awaiting-head as red on main too and starts no fixer', async (t) => {
  const { result, launchedAgents } = await driveDoor(t, { log: [closingLine('1 of 3 mandatory jobs failed')], checks: redSonar, ci: sonarRedCi, baseRuns: redOnBase, door: { code: 1 } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /red on main too/)
  assert.ok(!launchedAgents.includes(ciFixer))
})

for (const [code, error] of doorRefusals) {
  test(`ci-door-dry-run: a dry run that exits ${code} with no Sonar red and only declared loosenings ends awaiting-head at ci with the door's line and the pin move, and starts no fixer`, async (t) => {
    const { result, launchedAgents } = await driveDoor(t, { door: { code, error } })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.equal(typeof result.noResume, 'string')
    assert.match(result.reason, new RegExp(`\\(exit ${code}\\b`))
    assert.ok(result.reason.includes(error))
    assert.match(result.reason, /quality v0\.29\.0/)
    assert.ok(!launchedAgents.includes(ciFixer))
  })
}

for (const [code, error] of doorRefusals) {
  test(`ci-door-dry-run: a dry run that exits ${code} with the verdict red on main too and only declared loosenings ends at the door's line and the pin move, not as red on main too`, async (t) => {
    const { result, launchedAgents } = await driveDoor(t, { baseRuns: verdictRedOnBase, door: { code, error } })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.equal(typeof result.noResume, 'string')
    assert.match(result.reason, new RegExp(`\\(exit ${code}\\b`))
    assert.ok(result.reason.includes(error))
    assert.match(result.reason, /quality v0\.29\.0/)
    assert.doesNotMatch(result.reason, /red on main too/)
    assert.ok(!launchedAgents.includes(ciFixer))
  })
}

const ownCauses = [
  ['a verdict log without the loosenings line', { log: [loosenLine('! red · 2 findings · 3s')] }],
  ['a verdict log with an undeclared loosening', { log: [closingLine('1 of 3 mandatory jobs failed · 1 undeclared loosening')] }],
  ['a verdict log whose read failed', { log: [], logCode: 1 }],
  ['a mixed red closing line with a separate reason line holding only declared loosenings', { log: [loosenLine('reason: only declared loosenings'), closingLine('1 undeclared loosening · 2 declared loosenings')] }],
]
for (const [what, scenario] of ownCauses) {
  for (const [code, error] of doorRefusals.slice(0, 2)) {
    test(`ci-door-dry-run: a dry run that exits ${code} with no Sonar red and ${what} still goes to a fixer`, async (t) => {
      const { launchedAgents } = await driveDoor(t, { ...scenario, door: { code, error } })
      assert.ok(launchedAgents.includes(ciFixer))
    })
  }
}

const noDryRun = [
  ['another red check next to the verdict', [...redVerdict, { name: 'Python: tests', bucket: 'fail', link: 'https://github.com/o/n/actions/runs/11/job/24' }]],
  ['a verdict that is red without a job link', [{ name: required, bucket: 'fail', link: '' }]],
  ['a Sonar check that is still pending', [...redVerdict, { name: sonar, bucket: 'pending', link: '' }]],
  ['another red check next to the verdict and Sonar', [...redSonar, { name: 'Python: tests', bucket: 'fail', link: 'https://github.com/o/n/actions/runs/11/job/24' }]],
]
for (const [what, checks] of noDryRun) {
  test(`ci-door-dry-run: ${what} runs no dry run`, async (t) => {
    const { gh } = await driveDoor(t, { checks, door: { code: 0 } })
    assert.deepEqual(doorCalls(gh), [])
  })
}

test('ci-door-dry-run: a passing verdict check runs no dry run and reads no log', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
  const checks = [{ name: required, bucket: 'pass', link: verdictLink }, { name: 'Python: tests', bucket: 'fail', link: 'https://github.com/o/n/actions/runs/11/job/23' }]
  const { launchedAgents } = await driveCi(ciAnswer([], { green: false, failing: verdictFailing }), lane, printingWith(gh, checks, tip, [], { code: 0 }))
  assert.ok(launchedAgents.includes(ciFixer))
  assert.deepEqual(doorCalls(gh), [])
  assert.ok(!fs.existsSync(gh.calls))
})

const unreachableDoors = [
  ['fails with a network error', { code: 1, error: 'Could not resolve host: api.github.com' }, noWait.transform],
  ['is cut by the printer\'s bound', { code: 0, sleep: 30 }, (source) => noWait.transform(source).replace('max(5,min(60,', 'max(1,min(1, ')],
]
for (const [what, door, transform] of unreachableDoors) {
  test(`ci-door-dry-run: a dry run that ${what} ends awaiting-head at ci as unreachable and starts no fixer`, tolerates, async (t) => {
    const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
    const { result, launchedAgents } = await runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'ci-0': verdictRedCi, 'ci-read-0': printingWith(gh, redVerdict, tip, [], door) }, { transform })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
    assert.match(result.reason, /unreachable[\s\S]*door/)
    assert.ok(!launchedAgents.includes(ciFixer))
  })
}

test('ci-door-dry-run: the relay line carries the dry run\'s exit code and error line, and neither its stdout rows nor escape bytes', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
  const { agentCalls } = await driveCi(verdictRedCi, lane, printingWith(gh, redVerdict))
  const door = { code: 1, error: '\u001b[31merror: base behind\u001b[0m' }
  const line = printLine(agentCalls['ci-read-0'].prompt, printerEnvironment(gh, redVerdict, tip, [], door))
  assert.deepEqual(JSON.parse(line).v.door, { code: 1, err: 'error: base behind' })
  assert.doesNotMatch(line, /stdout row|UNKNOWN STEP|u001b/)
})

test('ci-door-dry-run: a blocking end-to-end finding sends the lane to the fixer although the dry run accepts the red', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
  const blocked = { verdict: 'FAIL', blocking: [{ where: 'x', text: 't', rule: 'r', evidence: 'e', kind: 'defect' }], followups: [], cells: [{ cell: 'c', result: 'failed', command: 'run', exit: '1' }] }
  const { launchedAgents } = await runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'e2e-0': blocked, 'ci-0': verdictRedCi, 'ci-read-0': printingWith(gh, redVerdict, tip, [], { code: 0 }) })
  assert.ok(launchedAgents.includes(ciFixer))
})

test('ci-door-dry-run: a tester still running when the dry run accepts the red is awaited before the lane ends', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
  const tester = heldTester()
  const lateFollowup = { where: 'late.py:1', text: 'tidy it', kind: 'follow-up' }
  const answers = { ...reachesCi, 'e2e-0': tester.answer, 'ci-0': () => { tester.resolve({ ...PASS, followups: [lateFollowup] }); return verdictRedCi }, 'ci-read-0': printingWith(gh, redVerdict, tip, [], { code: 0 }) }
  const { result } = await runLane({ ...lane, foldIn: [tidy] }, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(result.followups.map(f => f.where), ['late.py:1'])
})

for (const [what, door, ending] of [['accepts the red', { code: 0 }, 'ready-to-land'], ['refuses a red of declared loosenings', { code: 1, error: 'error: base behind' }, 'awaiting-head']]) {
  test(`ci-door-dry-run: a tester PASS on an older production tip does not end the lane before a tester ran on the current tip when the dry run ${what}`, tolerates, async (t) => {
    const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
    const tester = heldTester()
    const doorCi = (round) => ({ head: roundTip(round), green: false, failing: verdictFailing, checks: redVerdict })
    const answers = {
      'r0-review': APPROVE, 'e2e-0': tester.answer, 'e2e-1': PASS,
      'ci-0': roundRed(0), 'ci-1': () => { tester.resolve(PASS); return doorCi(1) }, 'ci-2': doorCi(1),
      'ci-read-1': printingWith(gh, redVerdict, roundTip(1), [], door), 'ci-read-2': printingWith(gh, redVerdict, roundTip(1), [], door),
      'fix-1': { ...resumeFix, head: roundTip(1), files: ['src/x.py'], regression: [] }, 'r1-review': APPROVE,
    }
    const { result, launchedAgents } = await runLane(resumeArgs, answers)
    assert.equal(result.status, ending)
    assert.deepEqual(testerLabels(launchedAgents), ['e2e-0', 'e2e-1'])
  })
}

test('ci-door-dry-run: a fixer round after a Sonar red the dry run refused is followed by a new dry run at the new tip', tolerates, async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
  const answers = {
    'r0-review': APPROVE, 'e2e-0': PASS, 'e2e-1': PASS, 'r1-review': APPROVE,
    'ci-0': { ...sonarRedCi, head: tip }, 'ci-1': { ...sonarRedCi, head: roundTip(1) },
    'ci-read-0': printingWith(gh, redSonar, tip, [], { code: 1 }), 'ci-read-1': printingWith(gh, redSonar, roundTip(1), [], { code: 0 }),
    'fix-1': { ...resumeFix, head: roundTip(1), files: ['src/x.py'], regression: [] },
  }
  const { result } = await runLane(resumeArgs, answers)
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.deepEqual(doorCalls(gh), [`merge o/n#${lane.pr} --head ${tip} --dry-run`, `merge o/n#${lane.pr} --head ${roundTip(1)} --dry-run`])
})

test('ci-shared-gate: a verdict red on main too whose closing line counts an undeclared loosening goes to a fixer naming the finding', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [closingLine('1 of 3 mandatory jobs failed · 1 undeclared loosening')] })
  const failing = [{ where: required, kind: 'defect', text: 'job limit baseline removed', rule: 'CI check quality / verdict', evidence: 'job limit baseline removed' }]
  const { agentCalls } = await driveCi(ciAnswer([], { green: false, failing }), lane, printingWith(gh, redVerdict, tip, verdictRedOnBase))
  assert.match(agentCalls['fix-2'].prompt, /job limit baseline removed/)
})

test('ci-shared-gate: a verdict red on main too with no pull-request-only count ends awaiting-head as shared and launches no fixer', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [closingLine('1 of 3 mandatory jobs failed')] })
  const { result, launchedAgents } = await driveCi(verdictRedCi, lane, printingWith(gh, redVerdict, tip, verdictRedOnBase))
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.match(result.reason, /quality \/ verdict/)
  assert.ok(!launchedAgents.includes('fix-2'))
})

const unreadVerdictLogs = [
  ['whose job log read fails with an error text', { logLines: [], logCode: 1 }, redVerdict, /logs expired/],
  ['whose job log read fails without an error text', { logLines: [], logCode: 1, logError: '' }, redVerdict, /gh run view exited 1/],
  ['whose red check has no job link', { logLines: [] }, [{ name: required, bucket: 'fail', link: '' }], /it has no job link/],
]
for (const [what, log, checks, reason] of unreadVerdictLogs) {
  test(`ci-shared-gate: a verdict red on main too ${what} fails the lane at ci naming the log read`, async (t) => {
    const gh = harnessGhWithRunLog(t, log)
    const { result, launchedAgents } = await driveCi(verdictRedCi, lane, printingWith(gh, checks, tip, verdictRedOnBase))
    assert.deepEqual([result.status, result.stage], ['failed', 'ci'])
    assert.match(result.reason, /job log could not be read/)
    assert.match(result.reason, reason)
    assert.ok(!launchedAgents.includes('fix-2'))
  })
}

// The fixer starts at once when CI is red; the tester is awaited only when CI has nothing of its own to fix.
const testerLabels = (launchedAgents) => launchedAgents.filter(label => /^e2e-\d+$/.test(label))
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

test('ci-budget-key: a fix round with red CI but no failing entry and no tester finding charges the ci budget', tolerates, async () => {
  const answers = {
    ...roundReviews,
    'r0-review': APPROVE, 'e2e-0': PASS,
    'ci-0': { head: resumeArgs.tip, green: false, failing: [] }, 'fix-1': reviewedRoundFix(1), 'r1-review': APPROVE, 'ci-1': greenCi(roundTip(1)),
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
    assert.match(agentCalls['e2e-1'].prompt, /Mark a new finding against the lane's whole diff, `git diff origin\/main\.\.\.HEAD`/)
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
  assert.match(agentCalls['ci-0'].prompt, /refused with "API rate limit"[^`]*wait[^`]*repeat[^`]*instead of reporting a red or missing check/)
})

const orphanedEntry = { where: 'quality/baseline.toml', kind: 'defect', text: 'orphaned clone entry for src/personas/ownership.py', rule: 'quality clone', evidence: 'orphaned baseline entry' }
const baselineRemoval = (touched_paths) => ({ ...resumeFix, regression: [{ finding: 1, test: 'quality/baseline.toml', before: 'passed', after: 'passed', resolution: 'removed' }], touched_paths })
const driveOrphanedEntry = (touched_paths) => runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': { head: resumeTip, green: false, failing: [orphanedEntry] }, 'r1-review': APPROVE, 'fix-1': baselineRemoval(touched_paths), 'ci-1': greenCi(resumeFixedTip) })

test('ci-orphaned-entry: the watcher brief puts an orphaned baseline or allowlist entry under the baseline file and the code path in the text', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  assert.match(agentCalls['ci-0'].prompt, /orphaned or stale entry of a baseline or allowlist file[^.]*where = that file and names the code path[^.]*in text/)
})

test('ci-quality-red-lines: the watcher brief takes a quality check\'s blocking findings only from ! or ✗ lines under an area its summary does not call clean', async () => {
  const { agentCalls } = await driveCi(ciAnswer([check(required, 'pass')]))
  const brief = agentCalls['ci-0'].prompt
  assert.match(brief, /only from lines marked `!` or `✗` under an area its summary does not call clean/)
  assert.match(brief, /never from a `·`, `open` or `allowed` entry or from any line under an area marked `✓ \.\.\. clean`/)
  assert.match(brief, /`! debt 1 finding` beside `✓ code clean` listing `· src\/y\.py:122 \.\.\. open`[^.]*exactly one finding/)
})

test('ci-orphaned-entry: a fixer that removes the entry of a baseline-file finding and answers removed passes the removal check', async () => {
  const { result } = await driveOrphanedEntry(['quality/baseline.toml'])
  assert.equal(result.status, 'ready-to-land', result.reason)
})
