// The ready-to-land result names the paths aco check reports as outside the claim on the final tip, with the one action; aco alone decides the claim.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, APPROVE, PASS, greenCi, resumeArgs, resumeTip } from './lane_workflow_harness.mjs'

const outside = 'docs/x.md, src/y.py and 2 more'
const ciOf = (checkOutput) => ({ 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip), 'ci-read-0': { check_output: checkOutput } })
const actionsOf = async (checkOutput) => (await runLane(resumeArgs, ciOf(checkOutput))).result

test('uncovered paths: a final tip with paths outside the claim is ready-to-land and names them with the revert-or-land action', async () => {
  const result = await actionsOf(`uncovered: ${outside}\noverlaps issue #55 on docs/x.md`)
  assert.equal(result.status, 'ready-to-land', result.reason)
  const named = result.requiredHeadActions.filter(action => action.includes(outside))
  assert.equal(named.length, 1, result.requiredHeadActions.join('\n'))
  assert.match(named[0], /[Rr]evert each path that does not belong to the item and land the rest/)
  assert.doesNotMatch(named[0], /overlaps issue/)
})

test('uncovered paths: a final tip aco check names none for has no such action', async () => {
  const result = await actionsOf('')
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(result.requiredHeadActions.filter(action => /outside the claim/.test(action)).length, 0)
})

test('uncovered paths: a failed aco check read is ready-to-land and asks the head to run aco check before landing', async () => {
  const result = (await runLane(resumeArgs, { ...ciOf(''), 'ci-read-0': { check_error: 'aco unavailable' } })).result
  assert.equal(result.status, 'ready-to-land', result.reason)
  const named = result.requiredHeadActions.filter(action => /aco check read failed/.test(action))
  assert.equal(named.length, 1, result.requiredHeadActions.join('\n'))
  assert.match(named[0], new RegExp(`aco check ${result.pr}`))
})
