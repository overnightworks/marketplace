// Drives the landing run of the atelier lane workflow: the head approves a tip by starting the lane with land, pr and that tip, and the run lands it through aco, writes the sentence in the parent and ends landed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLane, resumedLane, resumeTip, MERGE_SHA, goOnLine, noWait, withConstants, waitFor, rereadAgents } from './lane_workflow_harness.mjs'

const PRIMARY_CHECKOUT = { branch: { common_dir: '/repo/.git' } }
const READS = ['land-checkout', 'land', 'aftermath']
// What a landing run that comes after aco merged finds: the worktree is gone, so any git read in it fails.
const WORKTREE_GONE = { branch_code: 128 }
const SENTENCE = new RegExp(`^aco-parent #1 landed on \\d{4}-\\d{2}-\\d{2} with PR #1 \\(${MERGE_SHA.slice(0, 7)}\\); freed: #7 and #8\\.$`)
const SENTENCE_OF_NOTHING_FREED = new RegExp(`with PR #1 \\(${MERGE_SHA.slice(0, 7)}\\); freed: unknown\\.$`)
const weeklyLimit = "You've hit your weekly limit · resets Nov 20"
const resumeOfTheLandingRun = { land: true, pr: resumedLane.pr, tip: resumeTip }

// A landing run in a scratch directory of its own, which holds aco's kept output; a second run in the same directory finds what the first kept.
async function landing(body) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-land-'))
  try {
    return await body({ ...resumedLane, tip: resumeTip, land: true, scratch }, scratch)
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
// The claim aco released with the landing, unless a test says it is still held.
const landingRun = (answers = {}, options = noWait, args = {}) => landing((lane) => runLane({ ...lane, ...args }, { branch: PRIMARY_CHECKOUT.branch, ...answers, aftermath: { claim: null, ...answers.aftermath } }, options))
// Two landing runs of one landing: the first lands from the worktree, the second runs after aco removed it and answers its checkout step as given.
const afterTheMerge = (checkoutAnswer) => landing(async (lane) => [
  await runLane(lane, { branch: PRIMARY_CHECKOUT.branch }, noWait),
  await runLane(lane, { branch: WORKTREE_GONE, ...(checkoutAnswer && { 'land-checkout': checkoutAnswer }) }, noWait),
])
const codeFileOf = (scratch) => path.join(scratch, `land-${resumedLane.pr}-${resumeTip}.code`)

test('a landing run on the passed tip lands it, appends the sentence to the parent and ends landed with the approved tip as the landed head', async () => {
  const { result, landCalls, nowAppended } = await landingRun()
  assert.equal(result.status, 'landed')
  assert.deepEqual(landCalls, [`land ${resumedLane.pr} --head ${resumeTip}`])
  assert.equal(result.approvedTip, resumeTip)
  assert.equal(result.landedHead, resumeTip)
  assert.equal(result.merged, MERGE_SHA)
  assert.equal(nowAppended.length, 1)
  assert.match(nowAppended[0], SENTENCE)
})

test('a landing run whose freed list would pass the one-line cap of the append writes a sentence of at most 512 characters', async () => {
  const freed = Array.from({ length: 200 }, (_, index) => `#${1000 + index}`).join(', ')
  const { nowAppended } = await landingRun({ land: { land_output: `freed: ${freed}\nmerged: ${MERGE_SHA}` } })
  const [, sentence] = nowAppended[0].split(/ (.*)/s)
  assert.ok(sentence.length <= 512, `${sentence.length} characters`)
  assert.match(sentence, /^#1 landed on \d{4}-\d{2}-\d{2} with PR #1 \(5555555\); freed: #1000, .*\.$/)
})

test('a pull request head that is not the passed tip lands nothing and ends awaiting-head with aco\'s sentence', async () => {
  const moved = 'a'.repeat(40)
  const { result, nowAppended } = await landingRun({ land: { pr_head: moved } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'land'])
  assert.match(result.reason, new RegExp(`pull request head ${moved} is not the pinned ${resumeTip}`))
  assert.deepEqual(result.resume, resumeOfTheLandingRun)
  assert.ok(result.requiredHeadActions.some(action => goOnLine.test(action)))
  assert.deepEqual(nowAppended, [])
})

for (const [name, sentence] of [['refuses the pull request', 'ERROR: the pull request has no green check'], ['finds a revise as the last stored verdict', 'ERROR: the last stored verdict of the lane is a revise']]) {
  test(`an aco that ${name} lands nothing, writes nothing and ends awaiting-head with its sentence`, async () => {
    const { result, nowAppended, launchedAgents } = await landingRun({ land: { land_code: 2, land_output: sentence } })
    assert.deepEqual([result.status, result.stage], ['awaiting-head', 'land'])
    assert.ok(result.reason.includes(sentence), result.reason)
    assert.ok(result.reason.includes(`land-${resumedLane.pr}-${resumeTip}.out`), result.reason)
    assert.deepEqual(nowAppended, [])
    assert.deepEqual(launchedAgents, ['land-checkout', 'land'])
  })
}

test('a landing run refused as dirty names the pull run as resume and the arguments it needs', async () => {
  const { result } = await landingRun({ land: { land_code: 2, land_output: 'ERROR: pull request #1 is not mergeable (dirty)' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'land'], result.reason)
  assert.deepEqual(result.resume, { pr: resumedLane.pr, tip: resumeTip, deltaFrom: resumeTip })
  assert.match(result.reason, /risk, routing, generated and ledgers/)
})

test('a refused landing run restarted at the same tip lands once the cause is gone', async () => {
  const [refused, landed] = await landing(async (lane) => [
    await runLane(lane, { branch: PRIMARY_CHECKOUT.branch, land: { land_code: 2, land_output: 'ERROR: CI is red' } }, noWait),
    await runLane(lane, { branch: WORKTREE_GONE }, noWait),
  ])
  assert.equal(refused.result.status, 'awaiting-head')
  assert.equal(landed.result.status, 'landed')
  assert.equal(landed.landCalls.length, 1)
})

test('a landing run begins no run on the claim, stores no record and starts no agent but its relay steps', async () => {
  const { result, laneRecordCalls, launchedAgents, writtenRecords } = await landingRun()
  assert.deepEqual(laneRecordCalls, [])
  assert.deepEqual(writtenRecords, [])
  assert.deepEqual(launchedAgents, READS)
  assert.ok(!('record' in result))
})

for (const [name, prefix] of [['plain', ''], ['printed as an error', 'ERROR: ']]) {
  test(`a merge whose follow-up is incomplete, ${name}, ends landed with aco\'s sentence among the actions, without a resume or an abandon`, async () => {
    const sentence = `${prefix}MERGED pull request #1 as ${MERGE_SHA}; follow-up incomplete: release (the claim is held by another session); re-run aco land 1 --head ${MERGE_SHA}`
    const { result, launchedAgents, nowAppended } = await landingRun({ land: { land_code: 2, land_output: sentence } })
    assert.equal(result.status, 'landed')
    assert.ok(result.requiredHeadActions.some(action => action.includes('follow-up incomplete') && action.includes(`land-${resumedLane.pr}-${resumeTip}.out`)), JSON.stringify(result.requiredHeadActions))
    assert.equal(result.requiredHeadActions.filter(action => action.includes('follow-up incomplete')).length, 1, JSON.stringify(result.requiredHeadActions))
    assert.ok(result.requiredHeadActions.some(action => action.includes(sentence.slice(prefix.length))), JSON.stringify(result.requiredHeadActions))
    assert.ok(!('resume' in result) && !('noResume' in result))
    assert.ok(!result.requiredHeadActions.some(action => /abandon|aco release/.test(action) || goOnLine.test(action)))
    assert.deepEqual(launchedAgents, READS)
    assert.match(nowAppended[0], /freed: unknown\.$/)
  })
}

for (const code of [2, 130]) {
  test(`an aco that exits ${code} after the merge ends landed with its exit code and its sentence first among the actions, without a resume`, async () => {
    const sentence = 'ERROR: pull request #1 merged through quality merge, which exited 2; do what its next: lines say, quality_gate first'
    const { result } = await landingRun({ land: { land_code: code, land_output: ['freed: none', 'next: none', `merged: ${MERGE_SHA}`, sentence].join('\n') } })
    assert.equal(result.status, 'landed')
    assert.ok(result.requiredHeadActions?.[0].includes(`aco land exited ${code} after the merge: ${sentence}`), JSON.stringify(result.requiredHeadActions))
    assert.ok(!('resume' in result))
  })
}

test('a door that was killed and left the gate off ends landed with aco\'s restore-gate line and the kept output that holds the door\'s lines among the actions', async () => {
  const killed = 'quality merge was killed after 1260 s; quality_gate may still be off on o/r; run quality restore-gate o/r'
  const door = ['error: quality_gate MAY STILL BE OFF on o/r', 'next:', '    quality restore-gate o/r']
  const refusal = 'ERROR: pull request #1 merged through quality merge, which was ended by signal 9; do what its next: lines say, quality_gate first'
  await landing(async (lane, scratch) => {
    const { result } = await runLane(lane, { branch: PRIMARY_CHECKOUT.branch, land: { land_code: 2, land_output: [...door, killed, 'freed: none', `merged: ${MERGE_SHA}`, refusal].join('\n') }, aftermath: { claim: null } }, noWait)
    const output = path.join(scratch, `land-${resumedLane.pr}-${resumeTip}.out`)
    assert.equal(result.status, 'landed')
    assert.ok(result.requiredHeadActions.some(action => action.includes(killed)), JSON.stringify(result.requiredHeadActions))
    assert.ok(result.requiredHeadActions.some(action => action.includes('aco land exited 2 after the merge') && action.includes(output)), JSON.stringify(result.requiredHeadActions))
    assert.ok(fs.readFileSync(output, 'utf8').includes(door[0]))
    assert.ok(!('next' in result), JSON.stringify(result.next))
  })
})

test('a landing run that finds the pull request merged and released already, after a refusal that left it merging, ends landed with the merge commit GitHub holds, without a resume', async () => {
  const [refused, landed] = await landing(async (lane) => [
    await runLane(lane, { branch: PRIMARY_CHECKOUT.branch, land: { land_code: 2, land_output: 'ERROR: pull request #1 may still be merging (HTTP 502); re-run aco land 1 --head <sha>' } }, noWait),
    await runLane(lane, { branch: WORKTREE_GONE, land: { land_output: 'LANDED pull request #1 already; nothing left to release' }, aftermath: { claim: null } }, noWait),
  ])
  assert.equal(refused.result.status, 'awaiting-head')
  assert.equal(landed.result.status, 'landed')
  assert.equal(landed.result.merged, MERGE_SHA)
  assert.equal(landed.result.approvedTip, landed.result.landedHead)
  assert.ok(!('resume' in landed.result))
  assert.match(landed.nowAppended[0], SENTENCE_OF_NOTHING_FREED)
})

test('a pull request merged and released already whose merge commit GitHub cannot be asked ends landed with no merge commit and a line among the actions that says so', async () => {
  const { result, nowAppended } = await landingRun({ land: { land_output: 'LANDED pull request #1 already; nothing left to release', merged_head_error: 'HTTP 502' } })
  assert.equal(result.status, 'landed')
  assert.equal(result.merged, null)
  assert.match(nowAppended[0], /with PR #1 \(unknown\); freed: unknown\.$/)
  assert.ok(result.requiredHeadActions.some(action => /head and the merge commit of pull request #1 could not be read.*HTTP 502/.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('a parent write that fails after the merge leaves the run landed with the failure and the sentence among the actions', async () => {
  const error = 'ERROR: the parent is locked by another session'
  const { result, nowAppended } = await landingRun({ aftermath: { now_error: error } })
  assert.equal(result.status, 'landed')
  assert.deepEqual(nowAppended, [])
  assert.ok(result.requiredHeadActions.some(action => action.includes(error) && /#1 landed on .* freed: #7 and #8\./.test(action)), JSON.stringify(result.requiredHeadActions))
})

for (const [name, aftermath] of [['in another repository', { parent_error: 'ERROR: no item aco-parent in this repository', now_error: 'ERROR: no item aco-parent in this repository' }], ['of none', { parent: null }]]) {
  test(`an item with a parent ${name} leaves no write`, async () => {
    const { result, nowAppended } = await landingRun({ aftermath })
    assert.equal(result.status, 'landed')
    assert.deepEqual(nowAppended, [])
    assert.equal((result.requiredHeadActions ?? []).some(action => /#1 landed on/.test(action)), name !== 'of none')
  })
}

test('an item still open after the merge leaves a line among the actions and no write to it', async () => {
  const { result } = await landingRun({ aftermath: { item_state: 'open' } })
  assert.equal(result.status, 'landed')
  assert.ok(result.requiredHeadActions.some(action => /item #1 is still open/.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('a pull request head GitHub cannot be asked after the merge leaves landedHead empty and a line among the actions', async () => {
  const { result } = await landingRun({ land: { merged_head_error: 'HTTP 502' } })
  assert.equal(result.status, 'landed')
  assert.equal(result.landedHead, null)
  assert.ok(result.requiredHeadActions.some(action => /could not be read after the merge.*HTTP 502/.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('a landed head that is not the approved tip says to roll the merge back at once', async () => {
  const other = 'b'.repeat(40)
  const { result } = await landingRun({ land: { merged_head: other } })
  assert.equal(result.landedHead, other)
  assert.ok(result.requiredHeadActions.some(action => action.includes(`merged at ${other}, not the approved tip ${resumeTip}: roll the merge back at once`)), JSON.stringify(result.requiredHeadActions))
})

test('a claim still held after the landing leaves a line among the actions', async () => {
  const { result } = await landingRun({ aftermath: { claim: { role: 'builder' } } })
  assert.ok(result.requiredHeadActions.some(action => /claim of item #1 is still live/.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('an item read that fails after the merge leaves the run landed with the failure and the sentence among the actions', async () => {
  const { result } = await landingRun({ aftermath: { item_show_error: 'ERROR: the store is locked' } })
  assert.equal(result.status, 'landed')
  assert.ok(result.requiredHeadActions.some(action => action.includes('the store is locked') && /#1 landed on/.test(action)), JSON.stringify(result.requiredHeadActions))
})

for (const [name, aftermath, action] of [
  ['claim', { claim: { role: 'builder' }, brief_error: 'ERROR: claim state unreadable' }, /claim of item #1 could not be read.*ERROR: claim state unreadable.*aco status/],
  ['claim after a failed item read', { item_show_error: 'ERROR: the store is locked', brief_error: 'ERROR: claim state unreadable' }, /claim of item #1 could not be read.*ERROR: claim state unreadable.*aco status/],
  ['parent\'s next', { parent_error: 'ERROR: the parent body is unreadable' }, /next of the parent aco-parent could not be read.*ERROR: the parent body is unreadable/],
]) {
  test(`a ${name} that cannot be read after the merge leaves the run landed with aco's error among the actions, never as released or updated`, async () => {
    const { result } = await landingRun({ aftermath })
    assert.equal(result.status, 'landed')
    assert.ok(result.requiredHeadActions?.some(entry => action.test(entry)), JSON.stringify(result.requiredHeadActions))
  })
}

test('an aftermath step whose line cannot be read twice leaves the run landed with the sentence among the actions', async () => {
  const { result, nowAppended } = await landingRun({ aftermath: { printed: 'not a relay line' } })
  assert.equal(result.status, 'landed')
  assert.deepEqual(nowAppended, [])
  assert.ok(result.requiredHeadActions.some(action => /aftermath step.*is not a relay line.*#1 landed on/.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('a parent whose next still names the landed item says so among the actions', async () => {
  const { result } = await landingRun({ aftermath: { parent_next: 'Land #1 and dispatch #9.' } })
  assert.ok(result.requiredHeadActions.some(action => /next of the parent still names #1/.test(action)), JSON.stringify(result.requiredHeadActions))
})

const FOREIGN_PARENT = 'acme/program#9'
// The item's number differs from the pull request's, so a sentence or check that takes one for the other shows.
const CHILD = 5
const childLandingRun = (answers) => landingRun(answers, noWait, { item: CHILD })
const qualifiedSentence = `acme/child#${CHILD} landed on \\d{4}-\\d{2}-\\d{2} with PR acme/child#1 \\(${MERGE_SHA.slice(0, 7)}\\); freed: #7 and #8\\.`

test('a parent in another repository gets the sentence that names the item and the pull request with their repository', async () => {
  const { nowAppended } = await childLandingRun({ aftermath: { parent: FOREIGN_PARENT } })
  assert.equal(nowAppended.length, 1)
  assert.match(nowAppended[0], new RegExp(`^${FOREIGN_PARENT} ${qualifiedSentence}$`))
})

test('a sentence for a parent in another repository keeps the one-line cap by cutting the freed list', async () => {
  const freed = Array.from({ length: 200 }, (_, index) => `#${1000 + index}`).join(', ')
  const { nowAppended } = await childLandingRun({ aftermath: { parent: FOREIGN_PARENT }, land: { land_output: `freed: ${freed}\nmerged: ${MERGE_SHA}` } })
  const [, sentence] = nowAppended[0].split(/ (.*)/s)
  assert.ok(sentence.length <= 512, `${sentence.length} characters`)
  assert.match(sentence, /^acme\/child#5 landed on .* with PR acme\/child#1 \(5555555\); freed: #1000, .*\.$/)
})

for (const [name, parent, parentNext, named] of [
  ['another repository that names the item with its repository', FOREIGN_PARENT, 'Land acme/child#5 and dispatch #9.', 'acme/child#5'],
  ['another repository that names its own item of the same number', FOREIGN_PARENT, 'Land #5 and dispatch #9.', null],
  ['the same repository that names another repository\'s item of the same number', 'aco-parent', 'Land acme/agents#5 and dispatch #9.', null],
]) {
  test(`the next of a parent in ${name} is ${named ? 'reported' : 'not reported'} as still naming the landed item`, async () => {
    const { result } = await childLandingRun({ aftermath: { parent, parent_next: parentNext } })
    const still = (result.requiredHeadActions ?? []).filter(action => action.includes('still names'))
    assert.deepEqual(still, named ? [`the next of the parent still names ${named}: set it to what follows the landing`] : [])
  })
}

for (const [name, aftermath, action] of [
  ['append', { now_error: 'ERROR: the store is locked' }, new RegExp(`not appended to the parent ${FOREIGN_PARENT}.*--now-append '${qualifiedSentence}'`)],
  ['parent read', { parent_error: 'ERROR: the store is locked' }, /check that it no longer names acme\/child#5$/],
  ['item read', { item_show_error: 'ERROR: the store is locked' }, new RegExp(`append to the parent's now: ${qualifiedSentence}$`)],
]) {
  test(`a failed ${name} after the landing hands the head the names with their repository`, async () => {
    const { result } = await childLandingRun({ aftermath: { parent: FOREIGN_PARENT, ...aftermath } })
    assert.ok(result.requiredHeadActions.some(entry => action.test(entry)), JSON.stringify(result.requiredHeadActions))
  })
}

test('a parent in another repository gets no sentence while the lane repository cannot be read, and the head is asked to append it', async () => {
  const { result, nowAppended } = await childLandingRun({ aftermath: { parent: FOREIGN_PARENT }, land: { merged_head_error: 'gh: Not Found (HTTP 404)' } })
  assert.deepEqual(nowAppended, [])
  assert.ok(result.requiredHeadActions.some(action => action.includes(`not appended to the parent ${FOREIGN_PARENT}`) && /with their repository.*#5 landed on .* with PR #1 /.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('a failed item read while the lane repository cannot be read asks the head to name the item with its repository for a parent elsewhere', async () => {
  const { result } = await childLandingRun({ aftermath: { item_show_error: 'ERROR: the store is locked' }, land: { merged_head_error: 'gh: Not Found (HTTP 404)' } })
  assert.ok(result.requiredHeadActions.some(action => /#5 landed on .* with PR #1 .*when the parent sits in another repository.*OWNER\/REPO#<n>/.test(action)), JSON.stringify(result.requiredHeadActions))
})

test('a missing freed line reads unknown in the sentence and the result, never none', async () => {
  const { result, nowAppended } = await landingRun({ land: { land_output: `merged: ${MERGE_SHA}` } })
  assert.equal(result.freed, 'unknown')
  assert.match(nowAppended[0], /freed: unknown\.$/)
})

test('the worktree, hint, trunk, uncovered and reinstall lines of aco reach the result in full, beyond the printed output length', async () => {
  const long = (label) => `${label}: ${'x'.repeat(300)}`
  const lines = ['hint', 'worktree: kept', 'worktree: removed; branch kept', 'trunk', 'uncovered', 'reinstall'].map(long)
  const { result } = await landingRun({ land: { land_output: ['freed: none', 'next: #9', `merged: ${MERGE_SHA}`, ...lines].join('\n') } })
  const reported = JSON.stringify(result)
  for (const line of lines) assert.ok(reported.includes(line), `${line.slice(0, 20)} is relayed in full`)
  assert.equal(result.freed, 'none')
  assert.equal(result.next, '#9')
})

test('the worktree line of a normal landing is no action for the head', async () => {
  const { result } = await landingRun({ land: { land_output: `freed: none\nworktree: removed\nmerged: ${MERGE_SHA}` } })
  assert.equal(result.status, 'landed')
  assert.ok(!('requiredHeadActions' in result), JSON.stringify(result.requiredHeadActions))
})

test('an aco that exits without a merged line or any output ends awaiting-head with a reason that names no cause to remove', async () => {
  const { result } = await landingRun({ land: { land_code: 0, land_output: '' } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'land'])
  assert.match(result.reason, /printed no merged line\. Find out why aco printed no merged line, then start the landing run again/)
  assert.doesNotMatch(result.reason, /cause it names/)
})

test('a relay line of the land step that cannot be read is read again from the kept output and aco land runs once', async () => {
  let garbled = true
  const edit = (printed) => { if (!garbled) return printed; garbled = false; return 'not a relay line' }
  const { result, landCalls, launchedAgents } = await landingRun({ land: { edit } })
  assert.equal(result.status, 'landed')
  assert.equal(landCalls.length, 1)
  assert.deepEqual(rereadAgents({ launchedAgents }), ['land-reread'])
})

test('a refused landing whose relay line cannot be read is read again from the kept refusal and aco land runs once', async () => {
  let garbled = true
  const edit = (printed) => { if (!garbled) return printed; garbled = false; return 'not a relay line' }
  const { result, landCalls, launchedAgents } = await landingRun({ land: { land_code: 2, land_output: 'ERROR: CI is red', edit } })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'land'])
  assert.match(result.reason, /ERROR: CI is red/)
  assert.equal(landCalls.length, 1)
  assert.deepEqual(rereadAgents({ launchedAgents }), ['land-reread'])
})

test('a landing run whose worktree aco removed with the merge lands from the kept checkout, runs no step in the worktree, never lands twice and writes the very sentence the first run wrote', async () => {
  const [first, second] = await afterTheMerge()
  assert.equal(second.result.status, 'landed')
  assert.equal(first.landCalls.length + second.landCalls.length, 1)
  assert.deepEqual(second.launchedAgents, READS)
  assert.deepEqual(second.nowAppended, first.nowAppended)
})

const unreadableCheckout = () => 'not a relay line'
for (const [name, checkout, reason] of [
  ['a checkout step whose line cannot be read', { edit: unreadableCheckout }, /checkout step.*is not a relay line/],
  ['a usage limit during the checkout step', { edit: () => { throw new Error(weeklyLimit) } }, /usage limit/],
]) {
  test(`a landing run after the merge with ${name} ends awaiting-head with the same landing run as the resume, never failed at input`, async () => {
    const [, second] = await afterTheMerge(checkout)
    assert.deepEqual([second.result.status, second.result.stage], ['awaiting-head', 'land'])
    assert.match(second.result.reason, reason)
    assert.deepEqual(second.result.resume, resumeOfTheLandingRun)
    assert.equal(second.landCalls.length, 0)
  })
}

test('a landing run that takes the kept checkout from a lane script older than the installed plugin\'s fails at input and lands nothing', async () => {
  const [, second] = await afterTheMerge({ installed_build: '0123456789abcdef' })
  assert.deepEqual([second.result.status, second.result.stage], ['failed', 'input'])
  assert.match(second.result.reason, /is build 0123456789abcdef/)
  assert.deepEqual(second.launchedAgents, ['land-checkout'])
  assert.equal(second.landCalls.length, 0)
})

test('a land step whose agent returned no result ends awaiting-head with the same landing run and lands nothing', async () => {
  const { result, landCalls } = await landingRun({ land: null })
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'land'])
  assert.match(result.reason, /the land step returned no result/)
  assert.deepEqual(result.resume, resumeOfTheLandingRun)
  assert.equal(landCalls.length, 0)
})

test('a bound that ends before aco answers ends awaiting-head with the same landing run as the resume, never failed, and the next read finds aco\'s answer', async () => {
  const bound = withConstants({ LAND_POLL_SECONDS: 0 })
  await landing(async (lane, scratch) => {
    const first = await runLane(lane, { branch: PRIMARY_CHECKOUT.branch, land: { land_sleep: 1 } }, bound)
    assert.deepEqual([first.result.status, first.result.stage], ['awaiting-head', 'land'])
    assert.deepEqual(first.result.resume, resumeOfTheLandingRun)
    await waitFor(() => fs.existsSync(codeFileOf(scratch)), 10)
    const second = await runLane(lane, { branch: WORKTREE_GONE }, bound)
    assert.equal(second.result.status, 'landed')
    assert.equal(second.landCalls.length, 0)
  })
})

test('a usage limit during the landing ends awaiting-head with the same landing run, and the run that follows prints the kept output without landing again', async () => {
  const limited = () => { throw new Error(weeklyLimit) }
  const [stopped, landed] = await landing(async (lane) => [
    await runLane(lane, { branch: PRIMARY_CHECKOUT.branch, land: { edit: limited } }, noWait),
    await runLane(lane, { branch: WORKTREE_GONE }, noWait),
  ])
  assert.deepEqual([stopped.result.status, stopped.result.stage], ['awaiting-head', 'land'])
  assert.match(stopped.result.reason, /usage limit/)
  assert.deepEqual(stopped.result.resume, resumeOfTheLandingRun)
  assert.equal(stopped.landCalls.length, 1)
  assert.equal(landed.landCalls.length, 0)
  assert.equal(landed.result.status, 'landed')
})

test('a landing run without a readable primary checkout fails at input before the land step', async () => {
  const { result, launchedAgents } = await landingRun({ branch: { common_dir: '' } })
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.deepEqual(launchedAgents, ['land-checkout'])
})

test('a landing run runs aco land in a primary checkout whose path is longer than the printed output length', async () => {
  const primary = `/${'repositories/'.repeat(10)}repo`
  const { launchedPrompts } = await landingRun({ branch: { common_dir: `${primary}/.git` } })
  const landCommand = launchedPrompts.map(prompt => prompt.split('\n').at(-1)).find(line => line.includes(" 'land' "))
  assert.ok(landCommand.includes(`'${primary}'`), landCommand)
})

for (const [name, extra] of [
  ['build', { build: 'a brief', pr: undefined, tip: undefined }],
  ['fixFirst', { fixFirst: [{ where: 'a.py:1', kind: 'defect', text: 't', rule: 'r', evidence: 'e' }] }],
  ['foldIn', { foldIn: [{ where: 'a.py:1', text: 't', owner: 'distributor' }] }],
  ['deltaFrom', { deltaFrom: 'abcdef0' }],
  ['answers', { answers: ['settled'] }],
  ['no pr', { pr: undefined }],
  ['a pr that is not a number', { pr: '1x' }],
  ['a pr of zero', { pr: 0 }],
  ['no tip', { tip: undefined }],
  ['a tip that is not the full sha', { tip: 'abcdef0' }],
  ['a land that is not true', { land: 'yes' }],
]) {
  test(`land with ${name} fails at input before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumedLane, tip: resumeTip, land: true, ...extra }, {})
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.deepEqual(launchedAgents, [])
  })
}
