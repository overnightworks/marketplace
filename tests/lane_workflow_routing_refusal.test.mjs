// A routing override the lane refuses at input, before any agent starts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumedLane } from './lane_workflow_harness.mjs'

const refusedRoutings = [
  ['an unknown role', { janitor: { effort: 'low' } }],
  ['an unknown model', { build: { model: 'gpt-5.6-terra' } }],
  ['an effort beyond the efforts', { fix: { effort: 'xhigh' } }],
  ['opus above its medium cap', { review: { model: 'opus', effort: 'high' } }],
  ['opus kept at the high effort a role defaults to', { build: { model: 'opus' } }],
  ['the dropped model fable', { review: { model: 'fable', effort: 'medium' } }],
  ['a Codex rework', { rework: { model: 'gpt-6-astra' } }],
  ['a Claude review model for a Codex reviewer', { review: { model: 'sonnet' }, __reviewer: 'codex' }],
  ['a Codex builder', { build: { model: 'gpt-6-astra' } }],
  ['an inherited property name as the gate model', { gate: { model: 'constructor' } }],
  ['a non-string model', { build: { model: ['sonnet'] } }],
  ['an Antigravity gate at medium', { gate: { model: 'gemini-4-neon', effort: 'medium' } }],
  ['an Antigravity gate at low', { gate: { model: 'gemini-4-neon', effort: 'low' } }],
  ['an Antigravity review', { review: { model: 'gemini-4-neon', effort: 'high' } }],
  ['an Antigravity build', { build: { model: 'gemini-4-neon', effort: 'high' } }],
  ['an Antigravity fix', { fix: { model: 'gemini-4-neon', effort: 'high' } }],
  ['an inherited property name as the role', { constructor: { effort: 'low' } }],
]

for (const [what, routing] of refusedRoutings) {
  test(`AC-routing-refusal: refuses a routing override with ${what} before any agent starts`, async () => {
    const { __reviewer, ...overrides } = routing
    const { result, launchedAgents } = await runLane({ ...resumedLane, risk: 'material', reviewer: __reviewer, routing: overrides })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.deepEqual(launchedAgents, [])
  })
}

const refusedRoutingShapes = [
  ['a bare model name for a role', { build: 'sonnet' }],
  ['no choice for a role', { build: null }],
  ['a list of roles', [{ build: { model: 'sonnet' } }]],
  ['a bare model name for all roles', 'sonnet'],
  ['no routing object', null],
]

for (const [what, routing] of refusedRoutingShapes) {
  test(`AC-routing-refusal: refuses a routing of ${what}, which is not an object of {model, effort} per role, before any agent starts`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumedLane, routing })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.deepEqual(launchedAgents, [])
  })
}

const refusedClaudeGates = [
  ['opus at medium', { model: 'opus', effort: 'medium' }],
  ['opus at low', { model: 'opus', effort: 'low' }],
  ['sonnet at its default effort', { model: 'sonnet' }],
  ['sonnet at high', { model: 'sonnet', effort: 'high' }],
  ['haiku at high', { model: 'haiku', effort: 'high' }],
]

for (const [what, gate] of refusedClaudeGates) {
  test(`AC-gate-standin-refusal: refuses a gate on ${what} at input, naming the one Opus stand-in`, async () => {
    const { result, launchedAgents } = await runLane({ ...resumedLane, risk: 'material', routing: { gate } })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, /stand-in.*opus.*high/)
    assert.deepEqual(launchedAgents, [])
  })
}

test('AC-gate-standin-refusal: opus above medium stays refused for every other role', async () => {
  const { result } = await runLane({ ...resumedLane, risk: 'material', routing: { gate: { model: 'opus', effort: 'high' }, build: { model: 'opus', effort: 'high' } } })
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.match(result.reason, /build.*opus.*capped at medium/)
})

test('AC-gate-antigravity: routing.gate gemini-4-neon at high passes the input checks and starts the gate on that model', async () => {
  const gate = { model: 'gemini-4-neon', effort: 'high' }
  const { result, launchedAgents } = await runLane({ ...resumedLane, risk: 'material', routing: { gate } })
  assert.notEqual(result.stage, 'input')
  assert.deepEqual(result.routing.gate, gate)
  assert.ok(launchedAgents.includes('r0-gate'))
})
