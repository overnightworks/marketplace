import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumeArgs, roundTip, defectWithoutDraft, reviewedRoundFix, roundReviews, check, required, ciAnswer, APPROVE, PASS, greenCi } from './lane_workflow_harness.mjs'

// The host cuts a lane result at about this many characters.
const HOST_CUT = 8000
const longRed = (round) => () => ({ head: roundTip(round), green: false, failing: [{ ...defectWithoutDraft, where: `ci.py:${round} ${'long '.repeat(1700)}` }] })
const longHistory = {
  ...roundReviews, 'r0-review': APPROVE, 'e2e-0': PASS, 'ci-0': longRed(0), 'ci-1': longRed(1), 'ci-2': greenCi(roundTip(2)),
  'fix-1': reviewedRoundFix(1), 'fix-2': { ...reviewedRoundFix(2), parents: [roundTip(1)] },
}

const stillPending = ciAnswer([check(required, 'pending')], { green: false, head: roundTip(1) })

for (const [name, answers, actionFields] of [
  ['ready-to-land', longHistory, ['status', 'requiredHeadActions']],
  ['awaiting-head', { ...longHistory, 'ci-1': stillPending, 'ci-2': stillPending }, ['status', 'reason', 'requiredHeadActions', 'resume']],
]) {
  test(`result-order: a ${name} result with a long history keeps its action fields in the first ${HOST_CUT} characters and history last`, async () => {
    const { result } = await runLane(resumeArgs, answers)
    assert.equal(result.status, name, result.reason)
    const serialized = JSON.stringify(result)
    assert.ok(serialized.length > HOST_CUT, 'the history is long enough for the host to cut the result')
    const kept = serialized.slice(0, HOST_CUT)
    for (const field of actionFields) assert.ok(kept.includes(`"${field}":`), `${field} lies past the cut`)
    assert.equal(Object.keys(result).at(-1), 'history')
  })
}
