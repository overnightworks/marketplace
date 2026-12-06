// The lane, not a fixer, posts the pull request body: a fixer returns the text it wants and the lane patches it through the open step's local-path screen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLane, lane, tidy, alreadySatisfied, reachesCi, greenCi, tip, noWait } from './lane_workflow_harness.mjs'

const amendedProof = 'Ran the lane tests; the fix changes what the proof says.'
const fixerReturns = (body) => ({ ...reachesCi, 'fix-1': { ...alreadySatisfied, body }, 'ci-0': greenCi(tip) })
const withFoldIn = { ...lane, foldIn: [tidy] }
// The launcher finds its transcript under the home directory, so the home the printer screens against is set in its source.
const homeProbe = '/home/lane-home-probe'
const withHome = { ...noWait, printerTransform: printer => noWait.printerTransform(printer).replace('os.path.expanduser("~")', `"${homeProbe}"`) }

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
  const withWorktree = { ...noWait, printerTransform: printer => noWait.printerTransform(printer).replace("Commands('.', worktree)", 'Commands(worktree, worktree)') }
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
