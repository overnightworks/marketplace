// Drives the atelier lane workflow script through an escalated fix round whose fixer already fixed part of its batch, and a fixer that finds every carried finding met or settled, with a stub agent runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, finding, resumeTip, olderTip, resumeFix, resumeArgs, unchangedFix, satisfied, reachesTheEnd, docsFinding, defectWithoutDraft, proofOf } from './lane_workflow_harness.mjs'

const second = { ...finding('u.py:1', 'another rule is broken'), kind: 'defect' }
const batch = [defectWithoutDraft, second]
const blockedFix = (extra) => ({ ...resumeFix, printed: '', blocked: true, blockedReason: 'out of turns', ...extra })

test('a blocked fixer that reported some findings fixed resumes with only the findings it left open', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: batch, deltaFrom: olderTip }, { 'fix-1': blockedFix({ regression: [proofOf(1)] }) })
  assert.deepEqual([result.status, result.stage], ['escalated', 'fix'])
  assert.deepEqual([result.resume.fixFirst, result.resume.deltaFrom], [[second], olderTip])
})

test('a blocked fixer that reported every finding fixed resumes with no batch at the delta its round started from', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: batch, deltaFrom: olderTip }, { 'fix-1': blockedFix({ regression: [proofOf(1), proofOf(2)] }) })
  assert.equal(result.resume.fixFirst, undefined)
  assert.equal(result.resume.deltaFrom, olderTip)
})

test('an escalated fix names the body-settled run in its actions', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: batch }, { 'fix-1': blockedFix() })
  const settled = result.requiredHeadActions.find(action => /settle/.test(action))
  assert.match(settled, /deltaFrom \(equal to the tip\)/)
  assert.match(settled, /fixFirst.*only the settled findings/)
  assert.match(settled, /answers/)
})

test('a carried fix at an unchanged tip with every finding met at the tip or settled in a body reaches review', async () => {
  const fixed = { ...unchangedFix, resolved: [satisfied(defectWithoutDraft, 'u.py already pins it', 1)], outside: [{ finding: 2, where: 'PR body' }] }
  const { result } = await runLane({ ...resumeArgs, fixFirst: batch, deltaFrom: resumeTip, answers: 'settled in the item body' }, { 'fix-1': fixed, ...reachesTheEnd })
  assert.equal(result.status, 'ready-to-land')
})

test('a removal with no diff that the fixer also lists as resolved with evidence at an unchanged carried tip reaches review', async () => {
  const fixed = { ...unchangedFix, regression: [proofOf(1, { resolution: 'removed' })], resolved: [satisfied(docsFinding, 'README.md no longer has the word', 1)] }
  const { result } = await runLane({ ...resumeArgs, fixFirst: [docsFinding], deltaFrom: resumeTip }, { 'fix-1': fixed, ...reachesTheEnd })
  assert.equal(result.status, 'ready-to-land')
})

const resumeOf = async (fixed) => (await runLane({ ...resumeArgs, fixFirst: batch, deltaFrom: olderTip }, { 'fix-1': blockedFix(fixed) })).result.resume.fixFirst

const proofCases = [
  ['a proof that failed leaves the finding open', { regression: [proofOf(1, { after: 'failed' }), proofOf(2)] }, [defectWithoutDraft]],
  ['a removal whose test failed leaves the finding open', { regression: [proofOf(1, { after: 'failed', resolution: 'removed' }), proofOf(2)] }, [defectWithoutDraft]],
  ['a not-run proof without a reason leaves the finding open', { regression: [proofOf(1, { after: 'not run' }), proofOf(2)] }, [defectWithoutDraft]],
  ['a not-run proof with a reason counts the finding fixed', { regression: [proofOf(1, { after: 'not run', notRun: 'no room on this machine' }), proofOf(2)] }, undefined],
  ['a removal counts the finding fixed', { regression: [proofOf(1, { before: 'not run', after: 'not run', resolution: 'removed' }), proofOf(2)] }, undefined],
  ['a resolved entry with evidence counts the finding fixed', { resolved: [satisfied(defectWithoutDraft, 'u.py already pins it', 1), satisfied(second, 'u.py already pins it', 2)] }, undefined],
]
for (const [name, fixed, left] of proofCases) {
  test(`a blocked fixer's resume: ${name}`, async () => {
    assert.deepEqual(await resumeOf(fixed), left)
  })
}

test('a blocked fixer whose resolved entry has no evidence leaves the finding in the resume', async () => {
  const { result } = await runLane({ ...resumeArgs, fixFirst: batch, deltaFrom: olderTip }, { 'fix-1': blockedFix({ resolved: [{ finding: 1, text: 'met', where: 'x', evidence: '' }] }) })
  assert.deepEqual(result.resume.fixFirst, batch)
})
