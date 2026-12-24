// What the lane branch carries when a builder or fixer ends: the push and claim-scope check, and the checkpoint of work that ended without a result.

import { SHA, mergedOnto, sameCommit } from './commit.js'
import { CHECKPOINT_FINDING_WHERE } from './fixbrief.js'
import { commandRequest } from './relay.js'
import { newRunOf, openResult, runForm } from './result.js'
import { A, COPY, E2E_NONE, run } from './run.js'
import { laneFacts, printedLine, relay } from './step.js'
import { noteSurfaces, surfaced } from './surface.js'

// The script, not the builder or fixer, makes sure the remote branch carries the lane tip, before the claim-scope check
// and every review. Never a force push: a rejected push stops the lane.
// The scope step pushes the branch and reads what origin and HEAD hold; the claim-scope check and the fixer-push retry differ only in label, phase and the values they read.
export function scopeRelay(label, phaseName, nonce) {
  return relay(commandRequest({ label, phase: phaseName, step: 'scope', relayArgs: [A.item, A.branch, nonce], nonce, facts: laneFacts() }))
}

// A fixer or reviewer may leave the worktree off the lane branch, or the branch behind what was pushed from a detached HEAD. The scope relay re-attaches a HEAD detached above the branch; this names every other state, with nothing pushed,
// and records the re-attach in the history. It returns the reason of a stop, or null when the lane branch is checked out at a tip that is not behind origin.
export function checkBranchState(values) {
  const { remote, head, before, current, descends, attach, behind } = values
  if (current.out !== A.branch) {
    const detached = descends.code === 0 ? `re-attaching ${A.branch} failed: git checkout -B exited ${attach.code} (${attach.err})` : `which does not descend from the local ${A.branch}`
    const found = before.out ? `branch ${before.out} is checked out` : `HEAD is detached at ${head.out}, ${detached}`
    return `the worktree does not have ${A.branch} checked out: ${found}; nothing was pushed. Re-attach the branch to the work (git checkout -B ${A.branch} <tip>) and start the run again`
  }
  if (behind.code === 0 && !sameCommit(remote.out, head.out)) return `local ${A.branch} at ${head.out} is behind origin/${A.branch} at ${remote.out}; nothing was pushed. Fast-forward it (git merge --ff-only origin/${A.branch}) and start the run again`
  if (!before.out) run.history.push({ by: 'scope', reattached: head.out })
  return null
}

// A fix batch may leave a clean merge of origin/main on top of the tip; the lane goes on from that merge, never from any other difference.
function isAdoptedMerge(values) {
  const { push, remote, head, parents, second_parent_in_main: secondParent } = values
  return push.code === 0 && !sameCommit(remote.out, run.tip) && sameCommit(remote.out, head.out) && mergedOnto(values, run.tip) &&
    parents.out.split('\n').length === 2 && secondParent.code === 0
}

// unreachableNext is the next run of a stop for an unreachable forge; failureNext is the next run of a stop that failed: only a checkpoint's push names one.
export async function pushAndCheckScope(label, unreachableNext, failureNext) {
  phase('Scope')
  const checked = await scopeRelay(label, 'Scope', `${label}-${run.tip}`)
  if (!checked) return { stop: await openResult('failed', 'scope', { reason: 'the push and claim-scope check returned no result' }) }
  const fail = async (stage, reason) => ({ stop: await openResult('failed', stage, { reason: `${reason}${printedLine(checked)}`, next: failureNext }) })
  const { values, problem } = checked
  if (problem) return fail('scope', `the push and claim-scope check ${problem}`)
  if (checked.unreachable) return { stop: await openResult('awaiting-head', 'scope', { next: unreachableNext, reason: `${checked.unreachable} Start ${newRunOf(unreachableNext)} once it answers.` }) }
  const { push, remote, head, brief } = values
  const branchState = checkBranchState(values)
  if (branchState) return fail('scope', branchState)
  const adoptedMerge = isAdoptedMerge(values)
  if (push.code !== 0 || !(adoptedMerge || sameCommit(remote.out, run.tip))) {
    return fail('push', `the remote branch ${A.branch} does not carry the lane tip ${run.tip}: git push exited ${push.code} (${push.err}), origin/${A.branch} is ${remote.out}, HEAD is ${head.out}`)
  }
  if (adoptedMerge) run.history.push({ by: 'scope', adoptedMerge: head.out, from: run.tip })
  // A builder may report a short sha; the verdicts and the record keep full ones, so the tip becomes git's full form once, here.
  run.tip = adoptedMerge ? head.out : remote.out
  if (brief.code !== 0) return fail('scope', `aco brief ${A.item} --json exited ${brief.code}: ${brief.err}`)
  noteSurfaces(values.surfaces)
  // A lane declared as driving nothing that now touches a surface needs a tester: the head restarts it with an e2e text.
  if (E2E_NONE && surfaced()) return { stop: await openResult('awaiting-head', 'scope', { reason: `the lane declared e2eNone (${E2E_NONE}), but aco brief lists a touched surface, which a tester drives like a user. Start a new run with ${runForm()} and e2e.` }) }
  if (!values.claimed) return fail('scope', 'the lane holds no live claim (aco brief reports claim null); a lane without a claim does not reach review')
  return null
}

const CHECKPOINT_ANSWER = {
  required: ['work'],
  properties: {
    work: { type: 'boolean', description: 'true when the worktree held commits past the start ref or uncommitted work, so there is something to checkpoint' }, note: { type: 'string', description: 'what stopped the checkpoint: the failed command and its output' },
  },
}

// The step runs where a builder or fixer ended without a result: it saves what they left, and the printer then reports the tip.
function checkpointBrief({ facts, stage, startRef, branch, item }) {
  const git = `git -C '${A.worktree}'`
  const who = stage === 'build' ? 'builder' : 'fixer'
  return `${facts}\nThe ${who} of this lane ended without a result and may have left work in the worktree. Save it and change no file: run each command exactly as written, with its -C option. ` +
    `Run \`${git} status --porcelain\` and \`${git} log --oneline ${startRef}..HEAD\`. When both print nothing, there is nothing to save: set work to false and run no command more. ` +
    `Otherwise set work to true, run \`${git} add -A\` (never a path outside the worktree, never \`-f\`), and when \`${git} diff --cached --quiet\` exits 1 run ` +
    `\`${git} commit -m 'Unfinished checkpoint of the ${who} of #${item}'\`. Run \`${git} push origin '${branch}'\`. Open no pull request. ` +
    `A command that fails: stop, and put the command and its output in note. Last, whatever happened,`
}

// A builder or fixer that ends without a result may leave commits or uncommitted work in the worktree. The lane saves
// it (commit and push) and hands the head a resumable awaiting-head result; a worktree with nothing new keeps the failed result.
// A cut build whose work is saved returns null instead, when no usage limit is set: the run goes on at the fix round with the checkpoint finding.
export async function checkpointOrFail(stage, startRef, failure, fixer) {
  const failed = () => openResult('failed', stage, failure)
  phase('Checkpoint')
  const nonce = `checkpoint-${stage}-${run.spent.total}`
  const saved = await relay({ label: `checkpoint-${stage}`, phase: 'Checkpoint', step: 'sync', relayArgs: [nonce], nonce, brief: checkpointBrief({ facts: laneFacts(), stage, startRef, branch: A.branch, item: A.item }), answerSchema: CHECKPOINT_ANSWER, agentOptions: COPY })
  if (!saved || saved.problem || saved.commandFailed || !saved.work) return await failed()
  const checkpointTip = saved.values.head.out
  if (!SHA.test(checkpointTip) || (stage === 'fix' && sameCommit(checkpointTip, run.tip))) return await failed()
  run.tip = checkpointTip
  run.history.push({ after: run.spent.total, by: 'checkpoint', stage, tip: run.tip })
  const next = checkpointNext(fixer)
  const pushStop = await pushAndCheckScope(`scope-checkpoint-${stage}-${run.spent.total}`, next, next)
  if (pushStop) return pushStop.stop
  // A cut build goes on in this run as the carried batch of a fix round, so a fresh fixer finishes it; a usage limit would cut that fixer too.
  if (!fixer && !run.claudeLimit) {
    run.carriedOver = next.fixFirst
    run.carriesBatch = true
    return null
  }
  return await openResult('awaiting-head', stage, {
    reason: `the ${fixer ? 'fixer' : 'builder'} returned no result; the lane committed its work as an unfinished checkpoint at ${run.tip}, pushed ${A.branch}. Start a new run with ${runForm()} and the fixFirst in resume.`,
    ...(fixer && { lastBlocking: fixer.blocking }), next,
  })
}

// The batch a checkpoint hands on: the fixer's own findings, or its fold-ins at the delta its round started from; a build checkpoint hands on the brief as a finding.
function checkpointNext(fixer) {
  if (!fixer) return { fixFirst: [{ where: CHECKPOINT_FINDING_WHERE, kind: 'defect', text: 'The builder ended without a result, so the checkpoint is unfinished: complete the build brief against it; when it already meets the brief with its checks green, change nothing and report briefMet. The brief follows.', rule: CHECKPOINT_FINDING_WHERE, evidence: `the builder's work is committed on ${A.branch} at ${run.tip} and the brief is not yet met:\n${A.build}` }] }
  const { deltaFrom, answers } = fixer.origin
  return fixer.blocking.length ? { fixFirst: fixer.blocking, answers } : { foldIn: fixer.foldIn, deltaFrom, answers }
}
