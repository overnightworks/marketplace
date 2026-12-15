// A lane started from a script older than the installed plugin's lane.js fails at input before any agent works.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumeArgs, builtLane, reachesTheEnd, APPROVE } from './lane_workflow_harness.mjs'

const staleBuild = '0123456789abcdef'
const installedAt = /installed plugin's lane\.js at \S+\/installed\/workflows\/lane\.js/

test('a run whose build differs from the installed plugin\'s lane.js fails at input naming both builds and the installed path', async () => {
  const { result, launchedAgents } = await runLane(builtLane, { branch: { installed_build: staleBuild } })
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.match(result.reason, new RegExp(`is build ${staleBuild}`))
  assert.match(result.reason, /this lane script is build [0-9a-f]{16}/)
  assert.match(result.reason, installedAt)
  assert.deepEqual(launchedAgents, [])
})

test('a run of the installed file goes on past the input check', async () => {
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE })
  assert.equal(result.status, 'ready-to-land', result.reason)
})

const unreadableInstalledFiles = [
  ['no installed plugin listed', null, /could not be read: /],
  ['an installed lane.js without a build line', 'none', new RegExp(`could not be read at \\S+/installed/workflows/lane\\.js: it holds no LANE_BUILD line`)],
  ['an installed lane.js beyond the plugin directory', 'outside', /could not be read at \S+\/installed\/workflows\/lane\.js: ValueError: the listed install path lies outside /],
]
for (const [name, installedBuild, reason] of unreadableInstalledFiles) {
  test(`with ${name} the run fails at input and says why`, async () => {
    const { result } = await runLane(resumeArgs, { branch: { installed_build: installedBuild } })
    assert.deepEqual([result.status, result.stage], ['failed', 'input'])
    assert.match(result.reason, /installed plugin's lane\.js could not be read/)
    assert.match(result.reason, reason)
  })
}

// With a directory marketplace the name resolves to the checkout's plugin directory, not to the cache.
test('a run of the checkout\'s lane.js passes while the cache holds an older build', async () => {
  const { result } = await runLane(resumeArgs, { ...reachesTheEnd, branch: { ...reachesTheEnd.branch, directory_build: 'current', installed_build: staleBuild }, 'r0-review': APPROVE })
  assert.equal(result.status, 'ready-to-land', result.reason)
})

test('a run older than the checkout\'s lane.js fails at input naming the checkout\'s file, whatever the cache holds', async () => {
  const { result } = await runLane(builtLane, { branch: { directory_build: staleBuild } })
  assert.deepEqual([result.status, result.stage], ['failed', 'input'])
  assert.match(result.reason, new RegExp(`is build ${staleBuild}`))
  assert.match(result.reason, /installed plugin's lane\.js at \S+\/checkout\/plugins\/atelier\/workflows\/lane\.js/)
})
