// Drives the atelier lane workflow script through a pull run (pr, tip and deltaFrom = tip without a batch), which brings an approved lane up to date with main, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, storedOwnRun, storedRunsOf, storedTestRun, heldTester, roundRed, reviewedRoundFix, roundTip, APPROVE, PASS, greenCi, resumedLane, resumeArgs, resumeFix, resumeTip, olderTip, mergedOnlyTip, mainMovedTip, resumeFixedTip, secondFix, finding, noWait } from './lane_workflow_harness.mjs'

const pullRun = { ...resumeArgs, deltaFrom: resumeTip, generated: { 'uv.lock': 'uv lock' }, ledgers: ['LEDGER.md'] }
const mergeOfMain = (overrides = {}) => ({ head: mergedOnlyTip, parents: [resumeTip, mainMovedTip], ...overrides })
const testedAtTip = { begin: { stored_runs: [storedTestRun(resumeTip), storedOwnRun()] } }
const answers = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(mergedOnlyTip), ...testedAtTip }
const launched = (run, prefix) => run.launchedAgents.filter(label => label.startsWith(prefix))
const mechanicalMerges = [
  ['a clean merge of main', []],
  ['a merge that resolves only a generated file', ['uv.lock']],
  ['a merge that resolves only a ledger', ['LEDGER.md']],
]

for (const [what, mergePaths] of mechanicalMerges) {
  test(`pull run: ${what} starts no fixer and no tester, and review and CI judge the delta`, async () => {
    const run = await runLane(pullRun, { sync: mergeOfMain({ merge_paths: mergePaths }), ...answers })
    assert.deepEqual([run.result.status, run.result.tip], ['ready-to-land', mergedOnlyTip], run.result.reason)
    assert.deepEqual([...launched(run, 'fix-'), ...launched(run, 'e2e-')], [])
    assert.deepEqual(launched(run, 'ci-0').length, 1)
    const range = run.agentCalls['r0-review'].prompt
    assert.ok(range.includes(`git log -p --first-parent --remerge-diff ${resumeTip}..HEAD`), range)
  })
}

const withoutStoredPass = [
  ['no stored run', [storedOwnRun()]],
  ['a stored run at the tip that ran no tester', [storedTestRun(resumeTip, { ran: ['review'] }), storedOwnRun()]],
  ['a stored tester run at another tip', [storedTestRun(olderTip), storedOwnRun()]],
  ['a stored tester run with a blocking finding', [storedTestRun(resumeTip, { blocking: 1 }), storedOwnRun()]],
  ['a stored tester run with no figure of blocking findings', [storedTestRun(resumeTip, { blocking: null }), storedOwnRun()]],
  ['a later stored run at the tip with tester findings', [storedTestRun(resumeTip), storedTestRun(resumeTip, { blocking: 1 }), storedOwnRun()]],
]

const unreadableStore = [['stored runs that cannot be read', { show_code: 2, show_error: 'bad shape' }]]

for (const [what, begin] of [...withoutStoredPass.map(([what, stored]) => [what, { stored_runs: stored }]), ...unreadableStore]) {
  test(`pull run: a mechanical merge with ${what} runs the tester`, async () => {
    const run = await runLane(pullRun, { sync: mergeOfMain(), ...answers, begin })
    assert.equal(run.result.status, 'ready-to-land', run.result.reason)
    assert.deepEqual([launched(run, 'fix-'), launched(run, 'e2e-')], [[], ['e2e-0']])
  })
}

// One path more than a relay line lists, every one a ledger, so only the cut keeps the merge from being mechanical.
const moreLedgersThanListed = Array.from({ length: 51 }, (_, index) => `ledger-${index}.md`)
const otherMerges = [
  ['a merge whose changed paths cannot be read', mergeOfMain({ merge_log_code: 128 })],
  ['a merge whose changed paths are cut at the printed limit', mergeOfMain({ merge_paths: moreLedgersThanListed }), { ledgers: moreLedgersThanListed }],
  ['a merge that also changes another path', mergeOfMain({ merge_paths: ['uv.lock', 'src/a.py'] })],
  ['an extra commit on the tip', mergeOfMain({ parents: [olderTip, mainMovedTip] })],
  ['a second parent outside origin/main', mergeOfMain({ second_parent_code: 1 })],
]

for (const [what, sync, args] of otherMerges) {
  test(`pull run: ${what} runs the tester`, async () => {
    const run = await runLane({ ...pullRun, ...args }, { sync, ...answers })
    assert.equal(run.result.status, 'ready-to-land', run.result.reason)
    assert.deepEqual(launched(run, 'e2e-'), ['e2e-0'])
  })
}

test('pull run: a source conflict goes to a fixer and the tester runs', async () => {
  const conflict = { main_code: 1, merge_tree: ['ab'.repeat(20), 'src/a.py'].join('\n'), merge_tree_code: 1 }
  const resolved = { ...resumeFix, head: mergedOnlyTip, parents: [resumeTip, mainMovedTip], mergeResolvedLaneConflict: true, files: ['src/a.py'], regression: [], merge_tree: conflict.merge_tree, merge_tree_code: 1, merge_paths: ['src/a.py'] }
  const run = await runLane(pullRun, { sync: conflict, 'fix-1': resolved, ...answers, 'r1-review': APPROVE })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual([launched(run, 'fix-'), launched(run, 'e2e-')], [['fix-1'], ['e2e-0']])
})

test('pull run: main already in the tip ends awaiting-head with the landing run as resume and starts no reviewer', async () => {
  const run = await runLane(pullRun, answers)
  assert.deepEqual([run.result.status, run.result.stage], ['awaiting-head', 'sync'], run.result.reason)
  assert.match(run.result.reason, /nothing to pull/)
  assert.deepEqual(run.result.resume, { pr: resumedLane.pr, tip: resumeTip, land: true })
  assert.deepEqual(run.launchedAgents, ['sync'])
})

test('pull run: on a material lane the gate judges the merge', async () => {
  const run = await runLane({ ...pullRun, risk: 'material' }, { sync: mergeOfMain(), 'r0-gate': { ...APPROVE, codexExit: 0 }, ...answers })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.ok(run.agentCalls['r0-gate'].prompt.includes(`${resumeTip}..HEAD`))
  assert.deepEqual(launched(run, 'e2e-'), [])
})

test('pull run: a review finding whose fix touches production runs the tester the merge alone would skip', async () => {
  const revise = { verdict: 'REVISE', blocking: [finding('src/a.py:2', 'a defect')], followups: [] }
  const fix = { ...secondFix, head: resumeFixedTip, parents: [mergedOnlyTip], files: ['src/a.py'], regression: [{ finding: 1, test: 't', before: 'failed', after: 'passed' }] }
  const run = await runLane(pullRun, { sync: mergeOfMain(), ...answers, 'r0-review': revise, 'fix-1': fix, 'r1-review': APPROVE, 'ci-0': greenCi(resumeFixedTip) })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(launched(run, 'e2e-'), ['e2e-0'])
})

test('pull run: a stop before the merge is reviewed resumes the pull run', async () => {
  const run = await runLane(pullRun, { sync: mergeOfMain(), ...answers, 'scope-resume': { network_stdout: JSON.stringify({ reason: 'unreachable' }), network_error: 'aco: forge unreachable', network_fails: 'always' } }, noWait)
  assert.deepEqual([run.result.status, run.result.stage], ['awaiting-head', 'scope'], run.result.reason)
  assert.deepEqual(run.result.resume, { pr: resumedLane.pr, tip: resumeTip, deltaFrom: resumeTip })
})

const testerWithoutVerdict = [
  ['the load wait stopped both tries', { 'e2e-0': { verdict: 'failed', lockBusy: true, blocking: [], followups: [] }, 'e2e-1': { verdict: 'failed', lockBusy: true, blocking: [], followups: [] } }],
  ['the tester failed', { 'e2e-0': { verdict: 'failed', blocking: [], followups: [], cells: [] } }],
  ['the tester refused its tree', { 'e2e-0': { verdict: 'failed', refusal: 'dirty tree', blocking: [], followups: [], cells: [] } }],
]

for (const [what, tester] of testerWithoutVerdict) {
  test(`pull run: after an earlier run in which ${what}, a mechanical merge runs the tester`, async () => {
    const first = await runLane(resumeArgs, { 'r0-review': APPROVE, ...tester, 'ci-0': greenCi(resumeTip), 'ci-1': greenCi(resumeTip) }, noWait)
    const begin = { stored_runs: [...storedRunsOf(first), storedOwnRun()] }
    const run = await runLane(pullRun, { sync: mergeOfMain(), ...answers, begin })
    assert.deepEqual([run.result.status, launched(run, 'e2e-')], ['ready-to-land', ['e2e-0']], run.result.reason)
  })
}

test('pull run: a tester pass judged on a tip a fix has since left is stored as a pass at the tested tip only, and no begun run stays without a record', async () => {
  const tester = heldTester()
  const approveAndAnswerTheTester = () => { tester.resolve({ ...PASS, testedTip: resumeTip }); return APPROVE }
  const run = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': tester.answer, 'ci-0': roundRed(0), 'fix-1': reviewedRoundFix(1), 'r1-review': approveAndAnswerTheTester, 'ci-1': greenCi(roundTip(1)) })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  const passes = storedRunsOf(run).filter(stored => stored.ran.includes('test') && stored.record.blocking.test === 0)
  assert.deepEqual(passes.map(stored => stored.end_tip), [resumeTip])
  assert.equal(run.laneRecordCalls.filter(call => call[1] === 'begin').length, run.laneRecordCalls.filter(call => call[1] === 'add').length)
})

const approval = (stage, sha) => ({ stage, verdict: 'approve', sha })
const storedApprovals = (...verdicts) => ({ ...storedTestRun(resumeTip), record: { version: 1, verdicts, blocking: { test: 0 } } })
const material = { ...pullRun, risk: 'material' }
const gated = { 'r0-gate': { ...APPROVE, codexExit: 0 } }
const unapprovedTips = [
  ['no stored run', pullRun, { stored_runs: [storedOwnRun()] }, /no stored review approval/],
  ['only an approval of another tip', pullRun, { stored_runs: [storedApprovals(approval('review', olderTip)), storedOwnRun()] }, /no stored review approval/],
  ['stored runs that cannot be read', pullRun, { show_code: 2, show_error: 'bad shape' }, /no stored review approval/],
  ['a material lane without the gate approval', material, { stored_runs: [storedApprovals(approval('review', resumeTip)), storedOwnRun()] }, /no stored gate approval/],
]
const approvalActions = (run) => run.result.requiredHeadActions.filter(action => /no stored .* approval/.test(action))

for (const [what, args, begin, named] of unapprovedTips) {
  test(`pull run: with ${what} at tip, the ready-to-land result says the approved tip has no stored approval`, async () => {
    const run = await runLane(args, { sync: mergeOfMain(), ...answers, ...gated, begin })
    assert.equal(run.result.status, 'ready-to-land', run.result.reason)
    assert.equal(approvalActions(run).length, 1, JSON.stringify(run.result.requiredHeadActions))
    assert.match(approvalActions(run)[0], named)
  })
}

test('pull run: a tip with every approval its risk requires adds no action about approvals', async () => {
  const begin = { stored_runs: [storedApprovals(approval('review', resumeTip), approval('gate', resumeTip)), storedOwnRun()] }
  const run = await runLane(material, { sync: mergeOfMain(), ...answers, ...gated, begin })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(approvalActions(run), [])
})

const conflictedIn = (path) => ({ remerge_tree: ['ab'.repeat(20), path].join('\n'), remerge_code: 1 })

test('pull run: a conflict resolved in the merge of a ledger alone, with no edit git shows, starts no tester', async () => {
  const run = await runLane(pullRun, { sync: mergeOfMain(conflictedIn('LEDGER.md')), ...answers })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(launched(run, 'e2e-'), [])
})

test('pull run: a merge that resolves a conflict in another file without an edit git shows runs the tester', async () => {
  const run = await runLane(pullRun, { sync: mergeOfMain(conflictedIn('src/a.py')), ...answers })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(launched(run, 'e2e-'), ['e2e-0'])
})
