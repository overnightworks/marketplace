// Drives the routing line a lane result carries: its grammar, the findings it counts and the inputs it refuses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { laneRecordLine, runLane, APPROVE, PASS, resumeFixedTip, greenCi, finding, webauthReplay, answersWith, resumeTip, defectWithoutDraft, resumeFix, resumeArgs, reachesTheEnd, secondFix } from './lane_workflow_harness.mjs'

test('routingLine: a lane with no fix round names none for fix and no blocking findings', async () => {
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.equal(result.status, 'ready-to-land')
  assert.equal(result.routingLine, 'Routing: build sonnet/medium; fix none; review sonnet/high; test sonnet/medium; gate none; land haiku/low. Fix rounds: 0. Blocking: none')
})

test('routingLine: a lane with a fix round names the fixer, the count and each blocking finding with the stage that raised it', async () => {
  const replay = webauthReplay
  const answers = answersWith(replay, { kind: 'test-gap', mutation: true })
  answers['e2e-0'] = { verdict: 'FAIL', blocking: [finding('probe: login redirect', 'the redirect loses the state')], followups: [] }
  const { result } = await runLane(replay.args, answers)
  const rounds = result.spent.total
  assert.ok(rounds > 0)
  assert.match(result.routingLine, /^Routing: build sonnet\/high; fix sonnet\/high; review \S+\/\w+; test sonnet\/high; gate gpt-6-astra\/high; land haiku\/low\. /)
  assert.ok(result.routingLine.includes(`Fix rounds: ${rounds}.`))
  assert.ok(result.routingLine.includes('src/webauth/oidc.py:315 → gate'))
  assert.ok(result.routingLine.includes('probe: login redirect → test'))
  assert.equal(result.routingLine.split('\n').length, 1)
})

test('routingLine: findings sharing a printed location and stage print in the counted form and distinct locations stay distinct', async () => {
  const where = ['a.py:3 (first defect)', 'a.py:3 (second defect)', 'a.py:3-9 (third)', 'päth/ü.py:3 (fourth)', `${'x'.repeat(200)} one`, `${'x'.repeat(200)} two`]
  const raised = where.map(w => ({ ...finding(w, 'd'), kind: 'docs' }))
  const { result } = await runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': { verdict: 'REVISE', blocking: raised, followups: [] }, 'fix-2': secondFix, 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(secondFix.head) })
  const entries = result.routingLine.split('Blocking: ')[1].split('; ')
  assert.ok(entries.includes('3× a.py:3 → review'), result.routingLine)
  assert.ok(entries.includes('päth/ü.py:3 → review'), result.routingLine)
  assert.equal(blockingCount(result.routingLine), where.length)
})

test('routingLine: a range, a parenthesised reference and a trailing comma each reduce to path and line', async () => {
  const raised = ['a.py:77-80 range', 'see (b.py:5) here', 'c.py:9, then more'].map(w => ({ ...finding(w, 'd'), kind: 'docs' }))
  const { result } = await runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': { verdict: 'REVISE', blocking: raised, followups: [] }, 'fix-2': secondFix, 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(secondFix.head) })
  assert.match(result.routingLine, /Blocking: a\.py:77 → review; b\.py:5 → review; c\.py:9 → review$/)
})

const blockingCount = (line) => line.split('Blocking: ')[1].split('; ').filter(part => part.split('→').length === 2)
  .reduce((sum, part) => sum + Number(/^(\d+)× /.exec(part)?.[1] ?? 1), 0)

test('routingLine: a lane with no findings prints one line that fits the LANREC grammar and 512 characters', async () => {
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.match(result.routingLine, laneRecordLine)
  assert.ok(result.routingLine.length <= 512)
})

test('routingLine: a fix batch that ran as mechanical names the mechanical model for fix', async () => {
  const docsFinding = { ...finding('y.py:2', 'a docs defect'), kind: 'docs' }
  const { result } = await runLane({ ...resumeArgs, fixFirst: [docsFinding] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  assert.equal(result.status, 'ready-to-land')
  assert.match(result.routingLine, /; fix haiku\/low; /)
  assert.match(result.routingLine, laneRecordLine)
})

for (const findings of [1, 12, 25, 40, 50]) {
  test(`routingLine: ${findings} blocking findings with long free-text locations keep the line within 512 characters and the count`, async () => {
    const raised = Array.from({ length: findings }, (_, n) => ({ ...finding(`probe ${n}: ${'the login redirect loses the state '.repeat(6)}`, 'a defect'), kind: 'docs' }))
    const { result } = await runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': { verdict: 'REVISE', blocking: raised, followups: [] }, 'fix-2': secondFix, 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(secondFix.head) })
    assert.ok(result.routingLine.length <= 512, String(result.routingLine.length))
    assert.match(result.routingLine, laneRecordLine)
    assert.equal(blockingCount(result.routingLine), findings)
  })
}

const revisedWith = (blocking) => runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': { verdict: 'REVISE', blocking, followups: [] }, 'fix-2': secondFix, 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(secondFix.head) })

test('routingLine: findings whose locations drop to nothing print one counted bare entry that holds the whole count', async () => {
  const raised = Array.from({ length: 80 }, (_, n) => ({ ...finding(`${String.fromCodePoint(0x4e00 + n)} probe`, 'a defect'), kind: 'docs' }))
  const { result } = await revisedWith(raised)
  assert.ok(result.routingLine.length <= 512)
  assert.match(result.routingLine, /Blocking: 80× → review$/)
  assert.equal(blockingCount(result.routingLine), 80)
})

test('routingLine: findings whose long locations shorten to the same text print as one counted entry with the longest location that fits', async () => {
  const raised = Array.from({ length: 30 }, (_, n) => ({ ...finding(`${'x'.repeat(70)}${n}`, 'a defect'), kind: 'docs' }))
  const { result } = await revisedWith(raised)
  assert.ok(result.routingLine.length <= 512)
  assert.match(result.routingLine, laneRecordLine)
  assert.match(result.routingLine, new RegExp(`Blocking: 30× ${'x'.repeat(60)} → review$`))
  assert.equal(blockingCount(result.routingLine), 30)
})

test('routingLine: a group of more than 999 identical findings splits into counted entries aco reads in full', async () => {
  const raised = Array.from({ length: 1001 }, (_, n) => ({ ...finding('a.py:5', `defect ${n}`), kind: 'docs' }))
  const { result } = await revisedWith(raised)
  assert.match(result.routingLine, /Blocking: 999× a\.py:5 → review; 2× a\.py:5 → review$/)
  assert.equal(blockingCount(result.routingLine), 1001)
})

test('routingLine: distinct findings that share one location each count', async () => {
  const raised = Array.from({ length: 30 }, (_, n) => ({ ...finding('a.py:5', `defect ${n}`), kind: 'docs' }))
  const { result } = await revisedWith(raised)
  assert.match(result.routingLine, /Blocking: 30× a\.py:5 → review$/)
  assert.equal(blockingCount(result.routingLine), 30)
})

test('routingLine: a finding that comes back in a later round counts once', async () => {
  const raised = [{ ...finding('a.py:5', 'defect'), kind: 'docs' }]
  const { result } = await runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': { verdict: 'REVISE', blocking: raised, followups: [] }, 'fix-2': secondFix, 'r2-review': { verdict: 'REVISE', blocking: raised, followups: [] }, 'fix-3': secondFix, 'r3-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeFixedTip) })
  assert.equal(blockingCount(result.routingLine), 1, result.routingLine)
})

for (const leading of ['0× zero', '5× five', '999×', 'none yet', 'none']) {
  test(`routingLine: a location that starts with ${JSON.stringify(leading)} cannot change the count aco reads`, async () => {
    const raised = [{ ...finding(leading, 'a defect'), kind: 'docs' }, { ...finding('b.py:2', 'a defect'), kind: 'docs' }]
    const { result } = await revisedWith(raised)
    const entries = result.routingLine.split('Blocking: ')[1].split('; ')
    assert.equal(entries.length, 2, result.routingLine)
    assert.ok(entries.every(entry => !/^(?:\d+×|none)/.test(entry)), result.routingLine)
    assert.equal(blockingCount(result.routingLine), 2)
  })
}

test('routingLine: a long location with a path and a line prints only the path and the line', async () => {
  const raised = [{ ...finding('src/a/b.py:77 and then a long sentence about it', 'a defect'), kind: 'docs' }]
  const { result } = await runLane({ ...resumeArgs, fixFirst: [{ ...defectWithoutDraft }] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': { verdict: 'REVISE', blocking: raised, followups: [] }, 'fix-2': secondFix, 'r2-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(secondFix.head) })
  assert.match(result.routingLine, /Blocking: src\/a\/b\.py:77 → review$/)
})

test('routingLine: an experiment tag becomes its own sentence before Blocking', async () => {
  const { result } = await runLane({ ...resumeArgs, experiment: 'haiku-fixer-2' }, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.match(result.routingLine, /Fix rounds: 0\. Experiment: haiku-fixer-2\. Blocking: none$/)
})

for (const experiment of ['Haiku', 'a b', '', 'x'.repeat(41), 'a;b']) {
  test(`routingLine: refuses the experiment ${JSON.stringify(experiment)} at input before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, experiment })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.deepEqual(launchedAgents, [])
  })
}

for (const [what, deltaFrom, batch] of [
  ['the full sha', resumeTip, {}],
  ['a short sha', resumeTip.slice(0, 12), {}],
  ['the full sha with empty fixFirst and foldIn', resumeTip, { fixFirst: [], foldIn: [] }],
  ['a short sha with empty fixFirst and foldIn', resumeTip.slice(0, 7), { fixFirst: [], foldIn: [] }],
]) {
  test(`deltaFrom equal to the tip as ${what} ends failed at input before any agent runs, naming both resumes`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, ...batch, deltaFrom })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, /without deltaFrom for a full review/)
    assert.match(result.reason, /commit before the commits no reviewer has seen/)
    assert.match(result.reason, /fixFirst or foldIn/)
    assert.deepEqual(launchedAgents, [])
  })
}

for (const deltaFrom of ['not a sha', 'ABCDEF0', 'abcdef', `${resumeTip}0`]) {
  test(`deltaFrom ${JSON.stringify(deltaFrom)} that is no lowercase 7 to 40 hex sha ends failed at input before any agent runs`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, deltaFrom })
    assert.deepEqual([result.status, result.stage, result.reason], ['failed', 'input', 'deltaFrom is not a sha'])
    assert.deepEqual(launchedAgents, [])
  })
}
