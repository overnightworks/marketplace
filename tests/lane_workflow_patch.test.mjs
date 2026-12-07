// The lane, not a fixer, posts the pull request body: a fixer returns the text it wants and the lane patches it through the open step's local-path screen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLane, lane, tidy, alreadySatisfied, reachesCi, greenCi, tip, noWait, homeProbe, withHome, withWorktree, resumeArgs, resumeFix } from './lane_workflow_harness.mjs'

const amendedProof = 'Ran the lane tests; the fix changes what the proof says.'
const fixerReturns = (body) => ({ ...reachesCi, 'fix-1': { ...alreadySatisfied, body }, 'ci-0': greenCi(tip) })
const withFoldIn = { ...lane, foldIn: [tidy] }
test('a fixer on an existing pull request is told to return its amended body and never to patch it', async () => {
  const { agentCalls } = await runLane(withFoldIn, fixerReturns(amendedProof))
  assert.match(agentCalls['fix-1'].prompt, /return the whole amended text in body/)
  assert.doesNotMatch(agentCalls['fix-1'].prompt, /REST PATCH|--input|gh pr edit|editing[^.]*pull request body/)
})

test('a body a fixer returns for an existing pull request is patched onto it by the lane', async () => {
  const { result, patchedPulls, patchedBody } = await runLane(withFoldIn, fixerReturns(amendedProof))
  assert.equal(result.status, 'ready-to-land', result.reason)
  assert.equal(patchedPulls.length, 1)
  assert.equal(patchedBody.trimEnd(), `Work-Item: #1\nCloses #1\n\n${amendedProof}`)
})

test('a fixer that returns no body leaves the pull request body unpatched', async () => {
  const { patchedPulls } = await runLane(withFoldIn, fixerReturns(undefined))
  assert.deepEqual(patchedPulls, [])
})

test('a fixer body naming the worktree by its absolute path is patched with the repository-relative path', async () => {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-worktree-'))
  try {
    const { patchedBody } = await runLane({ ...withFoldIn, worktree }, fixerReturns(`Ran ${worktree}/plugins/atelier/lane/printer.py.`), withWorktree)
    assert.match(patchedBody, /Ran plugins\/atelier\/lane\/printer\.py\./)
    assert.ok(!patchedBody.includes(worktree))
  } finally {
    fs.rmSync(worktree, { recursive: true, force: true })
  }
})

test('a fixer body naming a path under home stops awaiting-head at fix naming the line and patches nothing', async () => {
  const { result, patchedPulls } = await runLane(withFoldIn, fixerReturns(`Ran the tests.\nThe log is ${homeProbe}/out.log`), withHome)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.match(result.reason, /names a local path.*line \d+: The log is /)
  assert.deepEqual(patchedPulls, [])
})

test('a refused gh api PATCH stops awaiting-head at fix naming the exit and the pushed commits', async () => {
  const { result, patchedPulls } = await runLane(withFoldIn, { ...fixerReturns(amendedProof), 'patch-1': { patch_code: 1, patch_error: 'HTTP 502' } }, noWait)
  assert.deepEqual([result.status, result.stage], ['awaiting-head', 'fix'])
  assert.match(result.reason, /gh api PATCH exited 1: HTTP 502/)
  assert.match(result.reason, /commits are pushed/)
  assert.deepEqual(patchedPulls, [])
})

test('a fixer on a resumed pull request reads the live body and is not shown the lane pointer as the text to amend', async () => {
  const { agentCalls } = await runLane({ ...resumeArgs, foldIn: [tidy] }, { ...fixerReturns(undefined), 'fix-1': { ...resumeFix, ...alreadySatisfied, body: undefined } })
  const { prompt } = agentCalls['fix-1']
  assert.match(prompt, /gh pr view 1 --json body --jq \.body/)
  assert.doesNotMatch(prompt, /The text now:|The proof of this change lives/)
})
