// Drives the atelier lane workflow script through a pull run (pr, tip and deltaFrom = tip without a batch), which brings an approved lane up to date with main, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, resumedLane, resumeArgs, resumeFix, resumeTip, mergedOnlyTip, mainMovedTip, noWait } from './lane_workflow_harness.mjs'

const pullRun = { ...resumeArgs, deltaFrom: resumeTip, generated: { 'uv.lock': 'uv lock' }, ledgers: ['LEDGER.md'] }
// What the sync leaves when it finishes the merge itself, whether git merged cleanly or its generated and ledger rules resolved the conflict.
const finishedMerge = { head: mergedOnlyTip, parents: [resumeTip, mainMovedTip] }
const answers = { 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(mergedOnlyTip) }
const launched = (run, prefix) => run.launchedAgents.filter(label => label.startsWith(prefix))

test('pull run: a merge the sync finishes starts no fixer, and review, tester and CI judge it up to ready-to-land at the merge commit', async () => {
  const run = await runLane(pullRun, { sync: finishedMerge, ...answers })
  assert.deepEqual([run.result.status, run.result.tip], ['ready-to-land', mergedOnlyTip], run.result.reason)
  assert.deepEqual([launched(run, 'fix-'), launched(run, 'e2e-'), launched(run, 'ci-0')], [[], ['e2e-0'], ['ci-0']])
  const range = run.agentCalls['r0-review'].prompt
  assert.ok(range.includes(`git log -p --first-parent --remerge-diff ${resumeTip}..HEAD`), range)
  assert.doesNotMatch(range, /They answer/)
})

test('pull run: a source conflict goes to a fixer before any review', async () => {
  const conflict = { main_code: 1, merge_tree: ['ab'.repeat(20), 'src/a.py'].join('\n'), merge_tree_code: 1 }
  const resolved = { ...resumeFix, head: mergedOnlyTip, parents: [resumeTip, mainMovedTip], mergeResolvedLaneConflict: true, files: ['src/a.py'], regression: [], merge_tree: conflict.merge_tree, merge_tree_code: 1, merge_paths: ['src/a.py'] }
  const run = await runLane(pullRun, { sync: conflict, 'fix-1': resolved, ...answers, 'r1-review': APPROVE })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.deepEqual(run.launchedAgents.slice(0, 2), ['sync', 'fix-1'])
  assert.deepEqual(launched(run, 'e2e-'), ['e2e-0'])
})

test('pull run: main already in the tip ends awaiting-head with the landing run as resume and starts no reviewer', async () => {
  const run = await runLane(pullRun, answers)
  assert.deepEqual([run.result.status, run.result.stage], ['awaiting-head', 'sync'], run.result.reason)
  assert.match(run.result.reason, /nothing to pull/)
  assert.deepEqual(run.result.resume, { pr: resumedLane.pr, tip: resumeTip, land: true })
  assert.deepEqual(run.launchedAgents, ['sync'])
})

test('pull run: on a material lane the gate judges the merge', async () => {
  const run = await runLane({ ...pullRun, risk: 'material' }, { sync: finishedMerge, 'r0-gate': { ...APPROVE, codexExit: 0 }, ...answers })
  assert.equal(run.result.status, 'ready-to-land', run.result.reason)
  assert.ok(run.agentCalls['r0-gate'].prompt.includes(`${resumeTip}..HEAD`))
})

test('pull run: a stop before the merge is reviewed resumes the pull run', async () => {
  const run = await runLane(pullRun, { sync: finishedMerge, ...answers, 'scope-resume': { network_stdout: JSON.stringify({ reason: 'unreachable' }), network_error: 'aco: forge unreachable', network_fails: 'always' } }, noWait)
  assert.deepEqual([run.result.status, run.result.stage], ['awaiting-head', 'scope'], run.result.reason)
  assert.deepEqual(run.result.resume, { pr: resumedLane.pr, tip: resumeTip, deltaFrom: resumeTip })
})

test('pull run: a numeric tip naming the string deltaFrom is not refused as an empty delta', async () => {
  const run = await runLane({ ...pullRun, tip: 1234567, deltaFrom: '1234567' }, { sync: null })
  assert.notEqual(run.result.stage, 'input', run.result.reason)
  assert.equal(run.launchedAgents[0], 'sync')
})
