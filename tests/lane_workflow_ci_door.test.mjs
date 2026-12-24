// The CI step asks quality's door for a dry run when the verdict is red, and the lane ends or goes on by what the door answers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testerLabels, runLane, FAKE_GH, FAKE_QUALITY, noWait, NO_WAIT, withConstants, relayCommandOf, runCommandLine, installFake, resumeArgs, resumeFix, roundTip, roundRed, heldTester, resumeTip, unchangedFix, PASS, APPROVE, tidy, run, tip, lane, reachesCi, required, check, ciAnswer, driveCi, tolerates, loggedLines, doorEnvironment, verdictLink, verdictFailing, loosenLine, declaredOnly } from './lane_workflow_harness.mjs'

// A lane whose verdict, and perhaps Sonar, is red: the printer reads the verdict job log through a fake gh and asks quality's merge door a dry run through a fake quality.
const sonar = 'quality / sonar'
const harnessGhWithRunLog = (t, { logLines, logCode = 0, logError }) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-ci-gh-'))
  t.after(() => fs.rmSync(bin, { recursive: true }))
  fs.writeFileSync(path.join(bin, 'log'), logLines.join('\n'))
  installFake(bin, 'gh', FAKE_GH)
  installFake(bin, 'quality', FAKE_QUALITY)
  return { bin, calls: path.join(bin, 'gh.run-view'), logCode, logError }
}
// The argument lists the fake quality was called with, one per dry run.
const doorCalls = (gh) => loggedLines(gh.bin, 'quality.door')
// The printer's other gh reads (rules, changed files, runs) answer an empty list.
const emptyGhReads = { FAKE_RULES: '[]', FAKE_RULES_CODE: 0, FAKE_FILES: '[]', FAKE_CHANGED_CODE: 0, FAKE_RUNLIST: '[]', FAKE_RUNLIST_CODE: 0, FAKE_BASE_RUNS: '[]' }
const printerEnvironment = ({ bin, logCode = 0, logError }, checks, head, baseRuns, door) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_PR_HEAD: head, FAKE_VIEW_CODE: 0, FAKE_CHECKS: JSON.stringify(checks), FAKE_CHECKS_CODE: 0, ...emptyGhReads, FAKE_BASE_RUNS: JSON.stringify(baseRuns.map(baseRun => ({ check_runs: [baseRun] }))), FAKE_RUN_LOG: path.join(bin, 'log'), FAKE_RUN_VIEW_CODE: logCode, ...(logError !== undefined && { FAKE_RUN_VIEW_ERROR: logError }), ...doorEnvironment(door), FAKE_DOOR_SLEEP: door.sleep ?? '' })
const printLine = (prompt, environment, printerTransform) => runCommandLine(relayCommandOf(prompt.split('\n').at(-1), printerTransform), { cwd: os.tmpdir(), env: environment })
// The ci-read answer of a scenario; the dry run exits as `door` says, refused (1) by default.
const printingWith = (gh, checks, head = tip, baseRuns = [], door = {}, printerTransform) => (prompt) => ({ printed: printLine(prompt, printerEnvironment(gh, checks, head, baseRuns, door), printerTransform) })
const redVerdict = [{ name: required, bucket: 'fail', link: verdictLink }, { name: 'Python: tests', bucket: 'pass', link: 'https://github.com/o/n/actions/runs/11/job/23' }]
const redSonar = [...redVerdict, { name: sonar, bucket: 'fail', link: 'https://github.com/o/n/actions/runs/11/job/25' }]
const sonarFailing = [...verdictFailing, { where: sonar, kind: 'defect', text: 'a sonar finding', rule: 'CI check quality / sonar', evidence: 'red' }]
const verdictRedCi = ciAnswer([], { green: false, failing: verdictFailing })
const sonarRedCi = ciAnswer([], { green: false, failing: sonarFailing })
const closingLine = (text) => loosenLine(`! red · ${text} · 3s`)
// The verdict, and Sonar, are red on the base tip too: only the closing line of the verdict log tells whether the lane's own diff adds a cause that exists on a pull request alone.
const verdictRedOnBase = [run(required, 'failure')]
const redOnBase = [run(required, 'failure'), run(sonar, 'failure')]
const ciFixer = 'fix-2'
const driveDoor = async (t, { log = [declaredOnly], logCode, checks = redVerdict, ci = verdictRedCi, baseRuns, door, args = lane, more }) => {
  const gh = harnessGhWithRunLog(t, { logLines: log, logCode })
  return { gh, ...await driveCi(ci, args, printingWith(gh, checks, tip, baseRuns, door), more) }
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

for (const [base, baseRuns] of [['', undefined], [' with the verdict red on main too', verdictRedOnBase]]) {
  for (const [code, error] of doorRefusals) {
    test(`ci-door-dry-run: a dry run that exits ${code} with no Sonar red${base} and only declared loosenings ends awaiting-head at ci with the door's line and the pin move, not as red on main too, and starts no fixer`, async (t) => {
      const { result, launchedAgents } = await driveDoor(t, { baseRuns, door: { code, error } })
      assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
      assert.equal(typeof result.noResume, 'string')
      assert.match(result.reason, new RegExp(`\\(exit ${code}\\b`))
      assert.ok(result.reason.includes(error))
      assert.match(result.reason, /quality v0\.29\.0/)
      assert.match(result.reason, /land by starting the landing run/)
      assert.doesNotMatch(result.reason, /red on main too/)
      assert.ok(!launchedAgents.includes(ciFixer))
    })
  }
}

test('ci-door-dry-run: with e2eAfterCi an accepted dry run starts the tester, whose brief names the red checks with their ids or none', async (t) => {
  const redCheck = (runId, jobId) => ({ name: required, link: verdictLink, runId, jobId, failingStep: null, findings: verdictFailing })
  const red = [redCheck('11', ''), redCheck('', '22')]
  const { result, agentCalls } = await driveDoor(t, { ci: { ...verdictRedCi, red }, door: { code: 0 }, args: { ...lane, e2eAfterCi: true }, more: { 'e2e-0': PASS } })
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.match(agentCalls['e2e-0'].prompt, new RegExp(`Red checks: "${required}" \\(run 11, job none\\), "${required}" \\(run none, job 22\\)`))
})

test('ci-door-dry-run: with e2eAfterCi a refused dry run ends awaiting-head at ci and starts no tester and no fixer', async (t) => {
  const { result, launchedAgents } = await driveDoor(t, { door: { code: 1, error: 'error: base behind' }, args: { ...lane, e2eAfterCi: true } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'])
  assert.deepEqual(testerLabels(launchedAgents), [])
  assert.ok(!launchedAgents.includes(ciFixer))
  assert.doesNotMatch(result.reason, /landing run/)
  assert.match(result.reason, new RegExp(`start a new run with pr ${lane.pr} and tip ${tip}`))
})

test('ci-door-dry-run: a refused dry run names no landing when the tester failed at the tip and the fix answered in the pull request text only', async (t) => {
  const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
  const redAtTip = { ...verdictRedCi, head: resumeTip, checks: redVerdict }
  const readAtTip = (door) => printingWith(gh, redVerdict, resumeTip, [], door)
  const testerFails = { verdict: 'FAIL', blocking: [{ where: 'x', kind: 'defect', text: 't', rule: 'r', evidence: 'e' }], followups: [] }
  const answers = {
    'r0-review': APPROVE, 'ci-0': redAtTip, 'ci-read-0': readAtTip({ code: 0 }), 'e2e-0': testerFails,
    'fix-1': { ...unchangedFix, outside: [{ finding: 1, where: 'PR body' }] }, 'r1-review': APPROVE,
    'ci-1': redAtTip, 'ci-read-1': readAtTip({ code: 1, error: 'error: base behind' }),
  }
  const { result, launchedAgents } = await runLane({ ...resumeArgs, e2eAfterCi: true }, answers)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'ci'], result.reason)
  assert.deepEqual(testerLabels(launchedAgents), ['e2e-0'])
  assert.doesNotMatch(result.reason, /landing run/)
  assert.match(result.reason, new RegExp(`start a new run with pr ${resumeArgs.pr} and tip ${resumeTip}`))
})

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
  ['fails with a network error', { code: 1, error: 'Could not resolve host: api.github.com' }, noWait],
  ['is cut by the printer\'s bound', { code: 0, sleep: 30 }, withConstants({ ...NO_WAIT, CALL_TIMEOUT_SECONDS: 1, CALL_TIMEOUT_FLOOR_SECONDS: 1 })],
]
for (const [what, door, printerBound] of unreachableDoors) {
  test(`ci-door-dry-run: a dry run that ${what} ends awaiting-head at ci as unreachable and starts no fixer`, tolerates, async (t) => {
    const gh = harnessGhWithRunLog(t, { logLines: [declaredOnly] })
    const { result, launchedAgents } = await runLane({ ...lane, foldIn: [tidy] }, { ...reachesCi, 'ci-0': verdictRedCi, 'ci-read-0': printingWith(gh, redVerdict, tip, [], door, printerBound.printerTransform) }, printerBound)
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
