// One short lane run, started under coverage by the coverage-naming test in lane_workflow.test.mjs; the .mjs name keeps it out of CI's tests/*.test.mjs glob.
import { test } from 'node:test'
import { runLane, resumeArgs, reachesTheEnd, APPROVE } from './lane_workflow_harness.mjs'

test('one lane run reaches its end', async () => {
  await runLane(resumeArgs, { ...reachesTheEnd, 'r0-review': APPROVE })
})
