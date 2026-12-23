// Drives the atelier lane workflow script through its inputs with a stub agent runner, so no subagent ever starts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { reachesToCi, laneSource, keepsBundleLength, runLane, storedLane, partReplaced, courierBriefOf, resumedLane, APPROVE, PASS, greenCi, finding, webauthTips, webauthReplay, agentProvidersReplay, answersWith, resumeTip, olderTip, tidy, defectWithoutDraft, resumeFix, resumeArgs, unchangedFix, satisfied, reachesTheEnd, secondFix, mergedOnlyTip, conflictsWithMain, mergeOnlyFix, delegatedLineOfContract, noWait, briefStates, failedCourier, contradictoryCourier } from './lane_workflow_harness.mjs'

const misspelledChoices = [
  ['risk', 'Material'], ['risk', 'MATERIAL'], ['risk', 'high'],
  ['reviewer', 'Codex'], ['reviewer', 'terra'],
]

for (const [name, value] of misspelledChoices) {
  test(`refuses ${name} ${JSON.stringify(value)} before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumedLane, [name]: value })
    assert.equal(result.status, 'failed')
    assert.equal(result.stage, 'input')
    assert.deepEqual(launchedAgents, [])
  })
}

const refusedInputs = [
  ['an item missing', { ...resumedLane, item: undefined }, /missing args: item/],
  ['a pr without its tip', { ...resumedLane, tip: undefined }, /with pr, pass tip/],
  ['neither build nor tip', { ...resumedLane, pr: undefined, tip: undefined }, /pass build \(a brief\), tip, or pr \+ tip/],
  ['productionPaths that is no path list', { ...resumedLane, productionPaths: 'src/' }, /productionPaths must be a list/],
  ['ledgers that is no path list', { ...resumedLane, ledgers: [''] }, /ledgers must be a list/],
  ['a repo that is no owner/name', { ...resumedLane, repo: 'owner' }, /repo must be owner\/name/],
  ['a numeric experiment', { ...resumeArgs, experiment: 7 }, /experiment must be 1 to 40 lowercase letters, digits or hyphens/],
  ...[
    ['item', null, /missing args: item/],
    ['risk', null, /risk must be/],
    ['reviewer', null, /reviewer must be/],
    ['operatorWord', null, /operatorWord must be/],
    ['e2eAfterCi', null, /e2eAfterCi must be/],
    ['e2eNone', null, /e2eNone must be/],
    ['ledgers', null, /ledgers must be/],
    ['generated', null, /generated must map/],
    ['repo', 5, /repo must be/],
    ['routing', null, /routing must be an object/],
    ['routing', { mechanical: null }, /routing for mechanical must be/],
  ].map(([name, value, reason]) => [`a malformed ${name} ${JSON.stringify(value)}, which run settings derive from,`, { ...resumedLane, [name]: value }, reason]),
  ['malformed budgets, which have no refusal of their own, beside another fault', { ...resumedLane, budgets: null, ledgers: 5 }, /ledgers must be/],
  ['a numeric tip and deltaFrom, which the pull run is read from, beside another fault', { ...resumeArgs, tip: 1234567, deltaFrom: 1234567, ledgers: 5 }, /ledgers must be/],
  // A JSON object with its own toString key has no string form, so a coercion of it throws.
  ...[
    ['the item', { ...resumeArgs, item: { toString: 1 } }, /item must be a GitHub issue number/],
    ['the repo', { ...resumeArgs, repo: { toString: 1 } }, /repo must be owner\/name/],
    ['the tip', { ...resumeArgs, tip: { toString: 1 } }, /^tip is not a sha$/],
    ['the deltaFrom', { ...resumeArgs, deltaFrom: { toString: 1 } }, /^deltaFrom is not a sha$/],
    ['the repo of a pr without its tip', { ...resumedLane, tip: undefined, repo: { toString: 1 } }, /with pr, pass tip/],
    ['the deltaFrom of a pr without its tip', { ...resumedLane, tip: undefined, deltaFrom: { toString: 1 } }, /with pr, pass tip/],
    ['a routed model', { ...resumeArgs, routing: { build: { model: { toString: 1 } } } }, /routing for build names an unknown model/],
    ['a routed effort', { ...resumeArgs, routing: { build: { effort: [{ toString: 1 }] } } }, /routing for build sets effort/],
    ['the pr of a landing run', { ...resumeArgs, land: true, pr: { toString: 1 } }, /land needs pr/],
  ].map(([what, lane, reason]) => [`an object without a string form as ${what}`, lane, reason]),
  ...['Haiku', 'a b', '', 'x'.repeat(41), 'a;b'].map(experiment => [`the experiment ${JSON.stringify(experiment)}`, { ...resumeArgs, experiment }, /experiment must be 1 to 40 lowercase letters, digits or hyphens/]),
  ...['not a sha', 'ABCDEF0', 'abcdef', `${resumeTip}0`, 1234567, [resumeTip]].map(deltaFrom => [`the deltaFrom ${JSON.stringify(deltaFrom)}, no lowercase 7 to 40 hex sha,`, { ...resumeArgs, deltaFrom }, /^deltaFrom is not a sha$/]),
  ...[
    ['a number without a deltaFrom', 1234567, {}],
    ['a number beside a string deltaFrom', 1234567, { deltaFrom: 'abcdef1' }],
    ['a number beside the equal string deltaFrom', 1234567, { deltaFrom: '1234567' }],
    ['a list', [resumeTip], {}],
  ].map(([what, tip, more]) => [`a tip that is ${what}, no string,`, { ...resumeArgs, ...more, tip }, /^tip is not a sha$/]),
  ['a numeric tip beside a deltaFrom that is no sha, which is named first,', { ...resumeArgs, tip: 1234567, deltaFrom: 'xyz' }, /^deltaFrom is not a sha$/],
  ['a numeric tip beside the equal string deltaFrom on a lane without a pull request, which names the empty delta first,', { ...resumeArgs, pr: undefined, tip: 1234567, deltaFrom: '1234567' }, /^deltaFrom is the tip, so the delta is empty/],
  ...[
    ['the full sha', resumeTip, {}],
    ['a short sha', resumeTip.slice(0, 12), {}],
    ['the full sha with empty fixFirst and foldIn', resumeTip, { fixFirst: [], foldIn: [] }],
    ['a short sha with empty fixFirst and foldIn', resumeTip.slice(0, 7), { fixFirst: [], foldIn: [] }],
  ].map(([what, deltaFrom, batch]) => [`a deltaFrom equal to the tip as ${what} on a lane without a pull request, naming both resumes,`, { ...resumeArgs, pr: undefined, ...batch, deltaFrom }, /without deltaFrom for a full review.*commit before the commits no reviewer has seen.*fixFirst or foldIn/]),
]

for (const [name, lane, reason] of refusedInputs) {
  test(`refuses ${name} at input before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane(lane)
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, reason)
    assert.deepEqual(launchedAgents, [])
  })
}

test('a deltaFrom refusal ends with the run\'s view of routing, history and spend', async () => {
  const { result } = await runLane({ ...resumeArgs, deltaFrom: 'not a sha' })
  assert.equal(result.stage, 'input')
  assert.deepEqual(['routing', 'history', 'spent'].filter(key => !(key in result)), [])
})

test('refuses a run started without any args at input naming every required arg', async () => {
  const { result, launchedAgents } = await runLane(undefined)
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.match(result.reason, /missing args: item, worktree, branch, contract, e2e, scratch/)
  assert.deepEqual(launchedAgents, [])
})

const malformedEntries = [
  ['fixFirst', [defectWithoutDraft, 'src/a.py:3 breaks the rule'], /fixFirst\[1\] is not an object/],
  ['fixFirst', [{ ...defectWithoutDraft, evidence: undefined }], /fixFirst\[0\] lacks evidence/],
  ['fixFirst', 'src/a.py:3', /fixFirst must be a list/],
  ['foldIn', [tidy, { where: 'x.py:2', text: 'rename it' }], /foldIn\[1\] lacks owner/],
  ['foldIn', ['x.py:2 rename it'], /foldIn\[0\] is not an object/],
]

for (const [name, entries, reason] of malformedEntries) {
  test(`refuses a malformed ${name} at input before any agent starts, naming ${reason.source.replaceAll('\\', '')}`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumeArgs, [name]: entries })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, reason)
    assert.deepEqual(launchedAgents, [])
  })
}

const refusedItems = ['fix/sonar-s1110', '12; id', '0', '-3', '1.5']

for (const item of refusedItems) {
  test(`refuses the item ${JSON.stringify(item)} that is not an issue number before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumedLane, item })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, /only issue items.*by hand/)
    assert.deepEqual(launchedAgents, [])
  })
}

const defaultRoutingByRole = [
  ['sync', 'haiku', 'low'],
]

for (const [label, model, effort] of defaultRoutingByRole) {
  test(`${label} runs on ${model} at ${effort} effort by default`, async () => {
    const { agentCalls } = await runLane({ ...resumedLane, risk: 'material' })
    assert.deepEqual([agentCalls[label].options.model, agentCalls[label].options.effort], [model, effort])
  })
}

const reviewRoutingByRisk = [
  ['normal', 'claude', 'sonnet', 'high'], ['material', 'claude', 'opus', 'medium'],
  ['normal', 'codex', 'gpt-6-astra', 'medium'], ['material', 'codex', 'gpt-6-astra', 'high'],
]

for (const [risk, reviewer, model, effort] of reviewRoutingByRisk) {
  test(`a ${risk} lane's ${reviewer} review runs on ${model} at ${effort} effort by default`, async () => {
    const { agentCalls, result } = await runLane({ ...resumedLane, risk, reviewer })
    assert.deepEqual(result.routing.review, { model, effort })
    const call = agentCalls['r0-review']
    const ran = reviewer === 'codex' ? call.prompt.match(/-m (\S+) -c model_reasoning_effort=(\w+)/).slice(1) : [call.options.model, call.options.effort]
    assert.deepEqual(ran, [model, effort])
  })
}

const writerRoutingByRisk = [
  ['normal', { build: ['sonnet', 'medium'], 'fix-1': ['sonnet', 'medium'], 'e2e-0': ['sonnet', 'medium'] }],
  ['material', { build: ['sonnet', 'high'], 'fix-1': ['sonnet', 'high'], 'e2e-0': ['sonnet', 'high'] }],
]

for (const [risk, expected] of writerRoutingByRisk) {
  test(`a ${risk} lane's build, fix and test agents run on ${JSON.stringify(expected)}`, async () => {
    const { agentCalls } = await runLane({ ...webauthReplay.args, build: 'b', risk }, answersWith(webauthReplay, { kind: 'test-gap', mutation: true }))
    for (const [label, modelAndEffort] of Object.entries(expected)) {
      assert.deepEqual([agentCalls[label].options.model, agentCalls[label].options.effort], modelAndEffort, label)
    }
  })
}

test('a Claude builder gets the Codex gpt-6-astra gate at high effort', async () => {
  const { agentCalls } = await runLane({ ...resumedLane, risk: 'material' })
  const gatePrompt = agentCalls['r0-gate'].prompt
  assert.match(gatePrompt, /-m gpt-6-astra -c model_reasoning_effort=high/)
  assert.doesNotMatch(gatePrompt, /terra|sol/i)
})

const standInGate = { gate: { model: 'opus', effort: 'high' } }

const standInRoutings = [
  ['opus at high', { model: 'opus', effort: 'high' }],
  ['opus without an effort', { model: 'opus' }],
]

for (const [what, gate] of standInRoutings) {
  test(`a gate on ${what} on a material lane runs as a fresh Claude reviewer beside the first review, with no courier`, async () => {
    const run = await runLane({ ...resumeArgs, risk: 'material', routing: { gate } }, { 'r0-review': APPROVE, 'r0-gate': APPROVE, 'e2e-0': reachesTheEnd['e2e-0'], 'ci-0': reachesTheEnd['ci-0'] })
    const { agentCalls, launchedAgents, result } = run
    const call = agentCalls['r0-gate']
    assert.deepEqual([call.options.agentType, call.options.model, call.options.effort], [agentCalls['r0-review'].options.agentType, 'opus', 'high'])
    assert.match(call.prompt, /final gate \(architecture, data safety, public contract\)/)
    assert.doesNotMatch(call.prompt, /codex exec|courier/)
    assert.deepEqual(launchedAgents.filter(label => label.startsWith('r0-')), ['r0-review', 'r0-gate'])
    assert.deepEqual(result.routing.gate, { model: 'opus', effort: 'high' })
    assert.equal(result.status, 'ready-to-land')
    assert.equal(result.requiredHeadActions.filter(action => /stand-in/.test(action)).length, 1)
    assert.equal(storedLane(run).stages.gate, 'opus/high')
  })
}

test('a normal lane starts no gate even when routing.gate names the stand-in', async () => {
  const { launchedAgents, result } = await runLane({ ...resumeArgs, routing: standInGate }, { 'r0-review': APPROVE, 'e2e-0': reachesTheEnd['e2e-0'], 'ci-0': reachesTheEnd['ci-0'] })
  assert.ok(!launchedAgents.some(label => label.includes('gate')))
  assert.deepEqual(result.routing.gate, { model: 'opus', effort: 'high' })
  assert.ok(!result.requiredHeadActions.some(action => /stand-in/.test(action)))
})

test('without a routing override the gate stays the Codex courier and the result shows it', async () => {
  const { agentCalls, result } = await runLane({ ...resumedLane, risk: 'material' })
  assert.equal(agentCalls['r0-gate'].options.agentType, agentCalls.sync.options.agentType)
  assert.deepEqual(result.routing.gate, { model: 'gpt-6-astra', effort: 'high' })
})

test('the courier brief returns a REVISE from a clean Codex exit unchanged and never as failed', async () => {
  const { agentCalls } = await runLane({ ...resumedLane, risk: 'material' })
  assert.match(agentCalls['r0-gate'].prompt, /is valid JSON, return its verdict, blocking and followups UNCHANGED/)
  await briefStates(agentCalls['r0-gate'].prompt, 'COURIER_REVISE_IS_VALID_RULE')
})

test('a routing override sets a role\'s model and effort within the model\'s cap', async () => {
  const { agentCalls } = await runLane({ ...resumedLane, routing: { review: { model: 'opus', effort: 'medium' } } })
  assert.deepEqual([agentCalls['r0-review'].options.model, agentCalls['r0-review'].options.effort], ['opus', 'medium'])
})

test('every lane result records each role\'s model and effort and which stage found each blocking finding', async () => {
  const replay = webauthReplay
  const { result } = await runLane(replay.args, answersWith(replay, { kind: 'test-gap', mutation: true }))
  assert.deepEqual(result.routing.gate, { model: 'gpt-6-astra', effort: 'high' })
  assert.deepEqual(result.routing.build, { model: 'sonnet', effort: 'high' })
  assert.deepEqual(result.routing.rework, { model: 'sonnet', effort: 'high' })
  assert.deepEqual(result.history.find(entry => entry.by === 'gate').blocking, ['src/webauth/oidc.py:315'])
})

test('the e2e and CI history entries carry their blocking locations', async () => {
  const replay = webauthReplay
  const answers = answersWith(replay, { kind: 'test-gap', mutation: true })
  answers['e2e-0'] = { verdict: 'FAIL', blocking: [finding('probe: login redirect', 'the redirect loses the state')], followups: [] }
  answers['ci-0'] = { head: webauthTips.secondFix, green: false, failing: [finding('ci: lint', 'ruff fails')] }
  const { result } = await runLane(replay.args, answers)
  assert.deepEqual(result.history.find(entry => entry.by === 'e2e-0').blocking, ['probe: login redirect'])
  assert.deepEqual(result.history.find(entry => entry.by === 'ci-0').blocking, ['ci: lint'])
})

test('a reviewer brief carries the stopgap refusals and narrows test-gap to a behaviour without a test', async () => {
  const { agentCalls } = await runLane(resumedLane)
  const brief = agentCalls['r0-review'].prompt
  await briefStates(brief, 'SPEC_ID_LINE')
  assert.equal(brief.split('For each spec ID whose rule sentence').length - 1, 1)
  assert.doesNotMatch(brief, /defect:#n/)
  assert.match(brief, /a new test whose name does not state the behaviour it pins/)
  assert.match(brief, /a behaviour has no test/)
  await briefStates(brief, 'TEST_HYGIENE_RULE')
  await briefStates(brief, 'TEST_GAP_ENTRY_POINT_RULE')
  assert.match(brief, /as the contract's section "Reviews" defines them/)
  assert.match(brief, /Reproduce a behaviour on origin\/main before calling it pre-existing/)
  assert.doesNotMatch(brief, /tripwire by operator ruling/)
  assert.doesNotMatch(brief, /when the change introduces a defect against/)
})

const firstReviewRoundByRisk = [
  [undefined, ['r0-review']],
  ['normal', ['r0-review']],
  ['material', ['r0-review', 'r0-gate']],
]

for (const [risk, reviewers] of firstReviewRoundByRisk) {
  test(`risk ${JSON.stringify(risk)} passes input and starts the reviews ${reviewers.join(' and ')}`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumedLane, risk }, { 'r0-review': APPROVE, 'r0-gate': { ...APPROVE, codexExit: 0 } })
    assert.notEqual(result.stage, 'input')
    assert.deepEqual(launchedAgents.slice(0, 2 + reviewers.length), ['sync', 'scope-resume', ...reviewers])
  })
}

// Two recorded lane runs that stopped at a fix (journals wf_ef1e8c59-bcb and wf_a3d28910-a89), keyed by agent label.
// Tips, files, finding wheres, verdicts and proofs are copied as recorded; the prose of findings and follow-ups, and
// some follow-up wheres, are shortened.
// Each fixer proved an honest test-gap finding with a mutation it reported only in prose, so the guard stopped the run.

const gateRevise = agentProvidersReplay.answers['r0-gate']


const emptyRevise = { verdict: 'REVISE', blocking: [], followups: [], codexExit: 0, reportPath: '/scratch/r0-gate-out.json' }

const courierAnswersByExit = [
  ['a REVISE with a clean Codex exit goes to a fixer', { ...gateRevise, codexExit: 0 }, undefined, ['ready-to-land', undefined], true, 0],
  ['a REVISE without a clean Codex exit stops the lane', { ...gateRevise, codexExit: 1 }, undefined, ['failed', 'review'], false, 0],
  ['a failed courier without a marker stops the lane', failedCourier({ codexExit: -1, note: 'no marker' }), undefined, ['failed', 'review'], false, 0],
  ['a failed courier with a clean exit is re-read once and the re-read REVISE goes to a fixer', contradictoryCourier, { ...gateRevise, codexExit: 0 }, ['ready-to-land', undefined], true, 1],
  ['a failed courier whose re-read returns a verdict without a clean exit stops the lane', contradictoryCourier, { ...gateRevise, codexExit: 1 }, ['failed', 'review'], false, 1],
  ['a failed courier with a clean exit whose re-read fails again stops the lane', contradictoryCourier, contradictoryCourier, ['failed', 'review'], false, 1],
  ['an empty REVISE with a clean exit is re-read once and the re-read REVISE with findings goes to a fixer', emptyRevise, { ...gateRevise, codexExit: 0 }, ['ready-to-land', undefined], true, 1],
  ['an empty REVISE followed by an empty REVISE stops the lane', emptyRevise, emptyRevise, ['failed', 'review'], false, 1],
  ['an empty REVISE without a clean exit gets no re-read', { ...emptyRevise, codexExit: 1 }, undefined, ['failed', 'review'], false, 0],
]

for (const [what, gateAnswer, rereadAnswer, outcome, reachesFixer, rereads] of courierAnswersByExit) {
  test(what, async () => {
    const answers = { ...agentProvidersReplay.answers, 'r0-gate': gateAnswer, ...(rereadAnswer && { 'r0-gate-reread': rereadAnswer }) }
    const { result, launchedAgents } = await runLane(agentProvidersReplay.args, answers)
    assert.deepEqual([result.status, result.stage], outcome)
    assert.equal(launchedAgents.includes('fix-1'), reachesFixer)
    assert.equal(launchedAgents.filter(label => label.startsWith('r0-gate-reread')).length, rereads)
  })
}

test('an empty REVISE that stays empty after the re-read fails naming the report path', async () => {
  const answers = { ...agentProvidersReplay.answers, 'r0-gate': emptyRevise, 'r0-gate-reread': emptyRevise }
  const { result } = await runLane(agentProvidersReplay.args, answers)
  assert.match(result.reason, /without any blocking finding/)
  assert.ok(result.reason.includes(emptyRevise.reportPath))
})

test('the courier and its re-read name StructuredOutput as their only final action', async () => {
  const { agentCalls } = await runLane(agentProvidersReplay.args, { ...agentProvidersReplay.answers, 'r0-gate': contradictoryCourier, 'r0-gate-reread': { ...gateRevise, codexExit: 0 } })
  const copySentenceByLabel = { 'r0-gate': /verbatim from the out\.json into the StructuredOutput call/, 'r0-gate-reread': /verbatim into the StructuredOutput call/ }
  for (const [label, copySentence] of Object.entries(copySentenceByLabel)) {
    assert.match(agentCalls[label].prompt, copySentence, label)
    await briefStates(agentCalls[label].prompt, 'STRUCTURED_OUTPUT_ONLY_LINE')
  }
})

test('delegated-line: every agent prompt the lane starts opens with the delegated line', async () => {
  const line = delegatedLineOfContract()
  const answers = { ...agentProvidersReplay.answers, 'r0-gate': contradictoryCourier, 'r0-gate-reread': { ...gateRevise, codexExit: 0 } }
  const unreadableSync = await runLane(resumedLane, { sync: { printed: '{"crc":"pending","v":"pending"}' }, 'sync-reread': {} })
  assert.ok(unreadableSync.launchedAgents.includes('sync-reread'))
  const { launchedAgents, launchedPrompts: laneAgentPrompts, agentCalls } = await runLane(agentProvidersReplay.args, answers)
  const launchedPrompts = [...unreadableSync.launchedPrompts, ...laneAgentPrompts]
  for (const label of ['build', 'r0-review', 'r0-gate', 'r0-gate-reread', 'fix-1', 'e2e-0', 'ci-0']) assert.ok(launchedAgents.includes(label), label)
  for (const prompt of launchedPrompts) assert.ok(prompt.startsWith(`${line}\n`), prompt.slice(0, 120))
  assert.equal(courierBriefOf(agentCalls['r0-gate'].prompt).brief.split('\n')[0], line)
})

const BUILT_IN_AGENT_TYPES = ['general-purpose']

test('agent-types: every agent type a lane call names is a built-in or has a file in plugins/atelier/agents', async () => {
  const { agentCalls } = await runLane(agentProvidersReplay.args, agentProvidersReplay.answers)
  const agentTypes = new Set(Object.values(agentCalls).map(call => call.options.agentType))
  for (const reached of ['relay', 'code-worker', 'code-reviewer', 'code-fixer', 'explorative-tester']) assert.ok(agentTypes.has(`atelier:${reached}`), reached)
  for (const agentType of agentTypes) {
    if (BUILT_IN_AGENT_TYPES.includes(agentType)) continue
    assert.match(agentType, /^atelier:[a-z-]+$/)
    const file = new URL(`../plugins/atelier/agents/${agentType.slice('atelier:'.length)}.md`, import.meta.url)
    assert.ok(fs.existsSync(file), `${agentType} has no agent file`)
  }
})

// The recorded answers as a reviewer and fixer briefed with finding kinds would give them: the test-gap finding
// carries the kind its reviewer gives it, and its proof the mutation its fixer reported. The other options vary
// that proof: whether it passes after the fix, whether it names the finding's where exactly, a near match of it,
// or is left out, and whether the fixer adds a failing proof for a where no blocking finding has (its fold-in's).


const jobLogCommandByRepo = [
  { repo: undefined, command: "cd '/w' && gh run view <run-id> --job <job-id> --log | sed -n '1,/##\\[error\\]/p' | tail -n 200" },
  { repo: 'o/r', command: "gh run view <run-id> -R o/r --job <job-id> --log | sed -n '1,/##\\[error\\]/p' | tail -n 200" },
]

for (const { repo, command } of jobLogCommandByRepo) {
  test(`the CI agent reads each red job's own log up to its first error line (${repo ?? 'worktree repository'})`, async () => {
    const { agentCalls } = await runLane({ ...resumeArgs, repo, foldIn: [tidy] }, reachesToCi)
    const brief = agentCalls['ci-0'].prompt
    assert.ok(brief.includes(command), brief)
    assert.match(brief, /--json name,state,bucket,link/)
  })
}

const ciBriefClauses = [
  { duty: 'a check whose link is not an Actions job has no log command', clause: /not an Actions job link/ },
  { duty: 'listed findings become one entry each', clause: /one failing entry per listed finding/ },
  { duty: 'a plain red check stays one entry', clause: /without such a list stays one entry/ },
  { duty: 'the log line prefix stays out of the evidence', clause: /UNKNOWN STEP/ },
  { duty: 'a Fix line is not a finding', clause: /`Fix:` line belongs to the finding above/ },
  { duty: 'a log without an error line is reported as such', clause: /log held no error line/ },
  { duty: 'a derived red check is left out', clause: /derived: leave it out/ },
  { duty: 'a check that only misses an artifact of a failed run is derived too', clause: /Artifact not found for name: <name>`\) is derived too when another check of the same run failed on its own/ },
  { duty: 'a missing artifact with no other check failed on its own stays a finding', clause: /When no other check failed on its own, it stays a finding/ },
  { duty: 'a check that only reports left-out or listed failed jobs, such as the verdict, is left out', clause: /A left-out job counts as covered, so a check that only reports failed jobs, such as the gate's verdict, is left out when each job it names has a failing entry or was left out/ },
]

for (const { duty, clause } of ciBriefClauses) {
  test(`the CI brief covers it: ${duty}`, async () => {
    const { agentCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, reachesToCi)
    assert.match(agentCalls['ci-0'].prompt, clause)
  })
}

test('two Sonar findings listed by the CI agent reach the fixer as two findings, each with its where and rule', async () => {
  const sonar = (where, rule) => ({ where, kind: 'defect', text: 'Refactor this exception test', rule, evidence: `sonar ${where} - ${rule}: Refactor this exception test` })
  const failing = [sonar('tests/test_edge_apply.py:498', 'python:S5778'), sonar('tests/test_step_ca_init.py:685', 'python:S5779')]
  const answers = { ...reachesToCi, 'ci-0': { head: resumeTip, green: false, failing }, 'fix-2': resumeFix }
  const { agentCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, answers)
  const fixerBrief = agentCalls['fix-2'].prompt
  for (const { where, rule } of failing) {
    assert.ok(fixerBrief.includes(where), fixerBrief)
    assert.ok(fixerBrief.includes(rule), fixerBrief)
  }
})

const wholeLaneRounds = [
  ['every fold-in satisfied at an unchanged tip', { foldIn: [tidy] }, { 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] } }],
  ['fixFirst', { fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [] } }],
  ['foldIn only', { foldIn: [tidy] }, { 'fix-1': resumeFix }],
  ['a merge-only fix', { fixFirst: [conflictsWithMain] }, { 'fix-1': mergeOnlyFix, 'ci-0': greenCi(mergedOnlyTip) }],
]

for (const [what, args, answers] of wholeLaneRounds) {
  for (const [risk, deltaFrom] of [['normal'], ['material'], ['normal', olderTip], ['material', olderTip], ['normal', resumeTip], ['material', resumeTip], ['normal', resumeTip.slice(0, 7)], ['material', resumeTip.slice(0, 7)]]) {
    const gated = risk === 'material'
    const emptyDelta = answers['fix-1'].head === resumeTip && deltaFrom && resumeTip.startsWith(deltaFrom)  // an unchanged tip at deltaFrom leaves no delta to read
    const diffCommand = deltaFrom && !emptyDelta ? `git log -p --first-parent --remerge-diff ${deltaFrom}..HEAD` : 'git diff origin/main...HEAD'
    test(`resume round (${risk}, ${what}${deltaFrom ? `, deltaFrom ${deltaFrom}` : ''}) reviews ${gated ? 'and gates ' : ''}on ${diffCommand}`, async () => {
      const gateAnswer = { 'r1-gate': { ...APPROVE, codexExit: 0 } }
      const { launchedAgents, agentCalls } = await runLane({ ...resumeArgs, ...args, risk, deltaFrom }, { ...gateAnswer, ...reachesTheEnd, ...answers })
      for (const label of gated ? ['r1-review', 'r1-gate'] : ['r1-review']) assert.ok(agentCalls[label].prompt.includes(diffCommand), `${label} in ${launchedAgents.join(',')}`)
      assert.equal(launchedAgents.includes('r1-gate'), gated)
      if (args.foldIn) assert.match(agentCalls['r1-review'].prompt, /tidy the import order/)
      if (args.fixFirst?.includes(defectWithoutDraft)) assert.equal(agentCalls['r1-review'].prompt.split(defectWithoutDraft.text).length - 1, 1)
    })
  }
}

test('a REVISE in the whole-lane round has the raiser re-check only the fixer delta', async () => {
  const revise = { verdict: 'REVISE', blocking: [{ ...finding('y.py:2', 'a defect'), kind: 'docs' }], followups: [] }
  const { agentCalls } = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': { ...resumeFix, regression: [] }, 'r1-review': revise, 'fix-2': secondFix, 'r2-review': APPROVE })
  await briefStates(agentCalls['r2-review'].prompt, 'FIX_DELTA_LEAD')
  assert.ok(!agentCalls['r2-review'].prompt.includes('git diff origin/main...HEAD'))
})

test('the e2e tester builds its environment in its own tree, removes its playground and keeps its evidence; no text says scratch is deleted', async () => {
  const { agentCalls } = await runLane(agentProvidersReplay.args, { ...agentProvidersReplay.answers, 'e2e-0': null, 'e2e-0-fallback': agentProvidersReplay.answers['e2e-0'] })
  for (const label of ['e2e-0', 'e2e-0-fallback']) {
    const { prompt, options } = agentCalls[label]
    assert.match(prompt, /build the repository's environment there with its own sync command/, label)
    assert.equal(prompt.match(/remove your playground/g).length, 1, label)
    assert.match(prompt, /keep your evidence under evidencePath/, label)
    assert.doesNotMatch(prompt + JSON.stringify(options.schema), /scratch[^.]*is deleted/i, label)
  }
})

test('every e2e tester measures a detached tree of its own at the tip, which it removes, and never the lane worktree', async () => {
  const { agentCalls } = await runLane(agentProvidersReplay.args, { ...agentProvidersReplay.answers, 'e2e-0': null, 'e2e-0-fallback': agentProvidersReplay.answers['e2e-0'] })
  for (const label of ['e2e-0', 'e2e-0-fallback']) {
    const { prompt } = agentCalls[label]
    assert.match(prompt, /git -C \/w worktree add --detach "\$tree" [0-9a-f]{7,40}/, label)
    assert.match(prompt, /This overrides the lines above[^.]*never to check out a commit or detach HEAD: never measure \/w,/, label)
    assert.match(prompt, /git -C \/w worktree remove --force "\$tree"/, label)
    assert.match(prompt, /again immediately before you report[^.]*status prints anything[^.]*return verdict failed with refusal/, label)
    assert.doesNotMatch(prompt, /\(from \/w\)/, label)
  }
})

const REFUSAL = { verdict: 'failed', blocking: [], followups: [], cells: [], refusal: 'git status --porcelain printed M src/a.py' }
const otherTip = '1234567890abcdef1234567890abcdef12345678'
for (const [name, answer, outcome] of [
  ['a tester whose tree is not clean at the tip returns a refusal and the run reports it instead of findings', REFUSAL, [['failed', 'test'], /refused to measure its tree: git status --porcelain printed M src\/a\.py/]],
  ['a tester that reports another commit than the tip it was given is unusable', { ...PASS, testedTip: otherTip }, [['failed', 'test'], /measured 1234567890abcdef.*not the tip/]],
  ['a tester that reports no tip is unusable', { ...PASS, testedTip: '' }, [['failed', 'test'], /did not report the tip it measured/]],
  ['a tester that reports the tip it was given passes', { ...PASS, testedTip: resumeTip }, [['ready-to-land', undefined]]],
]) {
  test(name, async () => {
    const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': answer, 'ci-0': greenCi(resumeTip) })
    assert.deepEqual([result.status, result.stage], outcome[0], result.reason)
    if (outcome[1]) assert.match(result.reason, outcome[1])
  })
}

test('the lane removes the tester trees itself after a tester that ends without a result and after the fallback', async () => {
  const { agentCalls } = await runLane(agentProvidersReplay.args, { ...agentProvidersReplay.answers, 'e2e-0': null, 'e2e-0-fallback': null })
  assert.match(agentCalls['untree-0'].prompt, /-e2e-0-/)
})

test('a removal of the tester trees that returns nothing stops the run', async () => {
  const { result } = await runLane(resumeArgs, { 'r0-review': APPROVE, 'e2e-0': PASS, 'untree-0': null, 'ci-0': greenCi(resumeTip) })
  assert.match(result.reason, /could not remove its trees/)
})

test('every e2e tester, the fallback and a later run create a directory of their own instead of sharing a named one', async () => {
  const { agentCalls } = await runLane(agentProvidersReplay.args, { ...agentProvidersReplay.answers, 'e2e-0': null, 'e2e-0-fallback': agentProvidersReplay.answers['e2e-0'] })
  for (const label of ['e2e-0', 'e2e-0-fallback']) {
    const { prompt } = agentCalls[label]
    const scratch = agentProvidersReplay.args.scratch
    assert.match(prompt, new RegExp(`mktemp -d ${scratch}/\\S+-XXXXXX`), label)
    const namedDirectories = prompt.match(new RegExp(`${scratch}/[^\\s\`'"]*`, 'g')).filter(path => !path.includes('XXXXXX'))
    assert.deepEqual(namedDirectories, [], label)
  }
})

test('harness-names-only-length-keeping-runs: a constant change keeps the bundle length and a part replacement does not', () => {
  assert.equal(keepsBundleLength(noWait.transform(laneSource())), true)
  assert.equal(keepsBundleLength(partReplaced('laneCi', 'one();')(laneSource())), false)
})

// Coverage run over one scenario file, started as a top-level test run (a child of a test run would not report); each function V8 names must start on the line of the bundle that declares it.
const coveredFunctionsOf = (scenarioFile, t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-coverage-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const report = path.join(directory, 'lcov.info')
  const run = spawnSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-coverage-include=plugins/atelier/workflows/lane.js', '--test-reporter=lcov', `--test-reporter-destination=${report}`, scenarioFile], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_V8_COVERAGE: undefined } })
  assert.equal(run.status, 0, run.stdout + run.stderr)
  return fs.readFileSync(report, 'utf8').split('\n').filter(line => line.startsWith('FN:')).map(line => line.slice(3).split(/,(.*)/s))
}
// Node's report names unnamed functions anonymous_<n>, so they are skipped; a named one is declared as `function name(`, `name = `, an object member `name:` or a getter `get name(`.
const declaresFunction = (line, name) => {
  const bare = name.replace(/^get /, '')
  const escaped = bare.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  return new RegExp(`(^|[{,])\\s*(export\\s+)?(async\\s+)?((function|const|let|get)\\s+)?${escaped}\\s*(\\(|=|:)`).test(line)
}

test('harness-names-only-length-keeping-runs: a bundle whose line 1 cannot hold the wrapper opening fails loud', async () => {
  await assert.rejects(runLane(resumeArgs, {}, { transform: (text) => `//\n${text.slice(text.indexOf('\n') + 1)}` }), /line-1 \/\/ header comment/)
})

test('harness-coverage-lines: coverage names each lane.js function at its declaring line', (t) => {
  const lines = laneSource().split('\n')
  const named = coveredFunctionsOf(fileURLToPath(new URL('./lane_workflow_coverage_scenario.mjs', import.meta.url)), t).filter(([, name]) => name && !name.startsWith('anonymous_'))
  assert.ok(named.length > 50, `only ${named.length} named functions`)
  const misplaced = named.filter(([line, name]) => !declaresFunction(lines[Number(line) - 1] ?? '', name)).map(([line, name]) => `${name}@${line}`)
  assert.deepEqual(misplaced, [])
})
