// Drives the atelier lane workflow script through a pull run (pr, tip and deltaFrom = tip without a batch), which brings an approved lane up to date with main, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, storedOwnRun, storedTestRun, APPROVE, PASS, greenCi, resumedLane, resumeArgs, resumeFix, resumeTip, olderTip, mergedOnlyTip, mainMovedTip, resumeFixedTip, secondFix, finding, noWait } from './lane_workflow_harness.mjs'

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
]

const unreadableStore = [['stored runs that cannot be read', { show_code: 2, show_error: 'bad shape' }]]

for (const [what, begin] of [...withoutStoredPass.map(([what, stored]) => [what, { stored_runs: stored }]), ...unreadableStore]) {
  test(`pull run: a mechanical merge with ${what} runs the tester`, async () => {
    const run = await runLane(pullRun, { sync: mergeOfMain(), ...answers, begin })
    assert.equal(run.result.status, 'ready-to-land', run.result.reason)
    assert.deepEqual([launched(run, 'fix-'), launched(run, 'e2e-')], [[], ['e2e-0']])
  })
}

const otherMerges = [
  ['a merge that also changes another path', mergeOfMain({ merge_paths: ['uv.lock', 'src/a.py'] })],
  ['an extra commit on the tip', mergeOfMain({ parents: [olderTip, mainMovedTip] })],
  ['a second parent outside origin/main', mergeOfMain({ second_parent_code: 1 })],
]

for (const [what, sync] of otherMerges) {
  test(`pull run: ${what} runs the tester`, async () => {
    const run = await runLane(pullRun, { sync, ...answers })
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
