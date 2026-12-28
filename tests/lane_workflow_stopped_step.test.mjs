// A build or fix step is told what a stopped step of its lane left in git; no other step is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLane, runCommandLine, resumeArgs, resumeFix, defectWithoutDraft, builtLane, built, reachesTheEnd } from './lane_workflow_harness.mjs'

const git = (directory, ...args) => runCommandLine(`git ${args.join(' ')}`, { cwd: directory, env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x', GIT_CONFIG_GLOBAL: os.devNull } })
const commandOf = (prompt) => prompt.match(/`(git log[^`]*)`/)[1]

test('the build and fix prompts carry the stopped-step paragraph and no other step prompt does', async () => {
  const building = await runLane(builtLane, { build: built })
  const fixing = await runLane({ ...resumeArgs, fixFirst: [defectWithoutDraft] }, { 'fix-1': resumeFix, ...reachesTheEnd })
  assert.match(building.agentCalls.build.prompt, /may have stopped before you/)
  assert.match(building.agentCalls.build.prompt, /start ref is origin\/main/)
  assert.match(fixing.agentCalls['fix-1'].prompt, new RegExp(`start ref is ${resumeArgs.tip}`))
  for (const { agentCalls } of [building, fixing]) {
    for (const [label, call] of Object.entries(agentCalls)) {
      if (!['build', 'fix-1'].includes(label)) assert.doesNotMatch(call.prompt, /may have stopped before you/, label)
    }
  }
})

test('the paragraph\'s command lists a commit past the start ref and an uncommitted edit', async () => {
  const { agentCalls } = await runLane(builtLane, { build: built })
  const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-step-'))
  git(repository, 'init', '-q', '-b', 'main')
  git(repository, 'commit', '-q', '--allow-empty', '-m', 'base')
  git(repository, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  fs.writeFileSync(path.join(repository, 'kept.txt'), 'a')
  git(repository, 'add', 'kept.txt')
  git(repository, 'commit', '-q', '-m', "'checkpointed goal'")
  fs.writeFileSync(path.join(repository, 'half.txt'), 'b')
  try {
    const listed = runCommandLine(commandOf(agentCalls.build.prompt), { cwd: repository, env: process.env })
    assert.match(listed, /checkpointed goal/)
    assert.match(listed, /half\.txt/)
  } finally {
    fs.rmSync(repository, { recursive: true, force: true })
  }
})
