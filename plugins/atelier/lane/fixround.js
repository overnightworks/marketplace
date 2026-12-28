import { scopeFacts } from './build.js'
import { MERGEABLE_WHERE, isCiCheckFinding, isCiFinding } from './ci.js'
import { sameCommit } from './commit.js'
import { FIX, TEST_STATES, fixerBrief } from './fixbrief.js'
import { RAISED_EARLIER, judgeFix, proves } from './fixjudge.js'
import { foldInsInRange, inPlaceFollowups, numberFoldIns, recordFoldIns } from './followup.js'
import { adoptAmendedBody, fixerBodyDuty, pullBodyReading, pullRequestBody, restCheckActions } from './pullrequest.js'
import { fixProofEntries, foldInStage } from './record.js'
import { pathsArgument } from './relay.js'
import { beginRun, blockedReasonOf, openResult, runForm, runFormKeys } from './result.js'
import { A, B, GENERATED, MATERIAL, R, claudeRole, run } from './run.js'
import { findingKey, findingPath, kindOf, listFindings } from './schemas.js'
import { checkBranchState, checkpointOrFail, pushAndCheckScope, scopeRelay } from './scope.js'
import { countFixRound } from './segment.js'
import { driveFacts, laneFacts, localCheckFacts, printedLine, relay, runPart, turnFacts } from './step.js'
import { surfaceFacts } from './surface.js'
import { conflictedPathsOf, mergeReading } from './sync.js'
import { provenOnTip, raisedByTesterBefore } from './test.js'

export const FIX_DELTA_LEAD = `only this delta, the fixer's own commits: git log -p --first-parent --remerge-diff`
export const RESUME_AT_FIXER_RULE = `a new run with the arguments in resume starts at the fixer and reviews only its commits`
// One fix round: the budget and no-progress stops, the fixer's relay, the stop and hand-over answers it can return, the acceptance of its tip and the scope check that follows.

const seen = new Map()  // finding key -> how often it came back after a fix

// A finding that comes back unchanged after a fix meant for it is no progress; the second return stops the lane.
// A conflict with main is a new event each time, never the same finding; a CI failure is the same
// only when its evidence (the failing log tail) repeats, because a courier's text for two different failures can match.
// Log tails often carry timestamps, so this rarely fires for CI; the ci budget is the real stop there.
const progressKey = (f) => isCiCheckFinding(f) ? `${f.where}::${f.evidence}` : findingKey(f)
function noProgress(blocking) {
  const counted = blocking.filter(f => f.where !== MERGEABLE_WHERE)
  const repeated = counted.filter(f => (seen.get(progressKey(f)) || 0) >= 1)
  counted.forEach(f => seen.set(progressKey(f), (seen.get(progressKey(f)) || 0) + 1))
  return repeated
}

// The batch a stop hands on as fixFirst or foldIn: the run's own fold-ins travel only when no finding does.
const batchOf = ({ blocking, foldIn }) => ({ fixFirst: blocking, foldIn: blocking.length ? [] : foldIn })

// A batch that goes on to a new run keeps the delta its round starts from and the answers that go with it.
const travelsOn = (batch) => ({ ...batchOf(batch), deltaFrom: batch.origin.deltaFrom, answers: batch.origin.answers })

// A blocked fixer's answer reads no tip, so the findings it reports fixed are not carried again: the next review judges them in the delta its round started from.
// A proof that ran and failed, or was not run without a reason or a removal, leaves its finding open; a resolved entry counts with its evidence.
const reportsFixed = (entry) => entry.after !== TEST_STATES.failed && (entry.resolution === 'removed' || entry.after !== TEST_STATES.notRun || Boolean(entry.notRun?.trim()))
const unfixedBy = (answered, blocking) => blocking.filter((_, index) => {
  const named = (entry) => proves(entry, index)
  return !((answered.regression || []).some(entry => named(entry) && reportsFixed(entry)) || (answered.resolved || []).some(entry => named(entry) && (entry.evidence || '').trim()))
})

// What a fix round's commits answer: the findings (none for a follow-up batch), the fixer's proof notes and the fold-ins.
const answeredText = (blocking, foldIn, fixed) => `${blocking.length ? listFindings(blocking) : ''}${fixed.proofNotes}${foldInsInRange(foldIn, fixed.foldInDeclined, blocking.length ? undefined : '')}`

// Why no further fix round may start, or null while the budgets allow one and the findings still move.
// A spent budget hands the batch on at the delta its round starts from: the head's own for a carried batch, else the tip before the fixer.
async function fixRoundStop(batch, budgetKey) {
  const { blocking } = batch
  if (run.spent[budgetKey] >= B[budgetKey] || run.spent.total >= B.total) {
    const which = run.spent.total >= B.total ? 'total' : budgetKey
    return openResult(budgetKey === 'ci' ? 'ci-red' : 'unresolved', budgetKey, { reason: `${which} budget spent; ${RESUME_AT_FIXER_RULE}`, lastBlocking: blocking, next: travelsOn(batch) })
  }
  const repeated = noProgress(blocking)
  return repeated.length ? openResult('unresolved', budgetKey, { reason: 'a finding came back unchanged after its fix', lastBlocking: repeated }) : null
}

// The fixer's returned tip becomes the lane tip; it is unreviewed when the fixer committed anything. Returns whether it did.
export function adoptFixerTip(fixed) {
  run.tip = fixed.tip
  const committed = !fixed.unchanged
  run.history.push({ after: run.spent.total, by: 'fix', tip: fixed.tip, reviewed: !committed })
  return committed
}

// An answer given outside the tree commits nothing, and its re-check judges a new round, so it is not read as the same round's split verdict.
function takeFixerTip(fixed) {
  if (fixed.answeredOutside && fixed.unchanged) adoptFixerTip(fixed)
  else run.tip = fixed.tip
}

// Takes the fixer's tip and names the delta the reviewers see next, or none when a clean merge of main was the whole fix.
async function acceptFix(fixed, blocking, foldIn) {
  if (fixed.outsidePaths.length) return { stop: await openResult('failed', 'fix', { reason: `the fixer reported paths outside the worktree: ${fixed.outsidePaths.join(', ')}` }) }
  takeFixerTip(fixed)
  if (fixed.touchesProduction) {
    run.productionSinceTest = true
    run.productionSinceGate = true
  }
  if ((fixed.unchanged && !fixed.answeredOutside) || (fixed.mergeOnly && !fixed.mergeResolvedLaneConflict)) {  // nothing of the lane changed to review: a clean merge of main answered the mergeable finding
    log(`fix ${run.spent.total}: no lane change to review`)
    return { range: null, proofNotes: '', gateAgain: false, touchesProduction: false }
  }
  const edited = fixed.answeredOutside ? fixed.outside.map(o => (o.foldIn ? 'fold-in ' + (foldIn[o.foldIn - 1]?.where ?? o.foldIn) : 'finding ' + o.finding) + ': ' + o.where).join('; ') : ''
  const conflicted = conflictedPathsOf(blocking)
  const mergeLines = mergeReading({ conflicted, merged: fixed.mergedPaths, mergedCut: fixed.mergedCut, generatedPaths: GENERATED.map(([path]) => path) })
  let delta = `${FIX_DELTA_LEAD} ${fixed.heldTip}..${fixed.tip} (main's clean changes are not shown; a lane edit inside a merge of main is)`
  if (fixed.answeredOutside) delta = `no commit changed: read live what the fixer edited outside the tree (${edited}), the item body with gh issue view ${A.item}${R} --json body --jq .body, ${pullBodyReading({ pr: run.pr, repoFlag: R, pullBody: pullRequestBody() })} and an item comment with gh issue view ${A.item}${R} --comments`
  else if (fixed.mergeResolvedLaneConflict && !conflicted.length) delta = `only this delta: git diff ${fixed.heldTip}..${fixed.tip} (it includes a merge of main whose conflicts in this lane's files were resolved by hand)`
  const range = blocking.length ? `${delta}.${mergeLines} It answers these findings:\n${answeredText(blocking, foldIn, fixed)}`
    : `${delta}.${mergeLines} It answers these follow-ups:${answeredText(blocking, foldIn, fixed)}`
  log(`fix ${run.spent.total}: ${fixed.heldTip.slice(0, 7)}..${run.tip.slice(0, 7)}`)
  return { range, mergeLines, answeredOutside: fixed.answeredOutside, proofNotes: fixed.proofNotes, gateAgain: MATERIAL && fixed.touchesProduction, touchesProduction: fixed.touchesProduction }
}

// Only a docs finding is provably behaviour-neutral; the third fix round on is rework (fixRound counts the running round in spent.total before it asks).
function fixerRole(blocking, foldIn) {
  if (blocking.length > 0 && blocking.every(f => f.kind === 'docs') && !foldIn.length) return 'mechanical'
  return run.spent.total >= 3 ? 'rework' : 'fix'
}

// A carried batch starts from the head's deltaFrom, with the head's answers; any other batch from the tip before its fixer ran.
function scopeOrigin(carried, tipBeforeFix) {
  if (carried) return { deltaFrom: A.deltaFrom, answers: A.answers }
  return { deltaFrom: tipBeforeFix }
}

// What a resume tells the next review of a round whose batch it does not hand on: the origin's answers, then the findings, the fixer's proof notes and the fold-ins the commits answer.
function fixRoundNext({ blocking, foldIn, origin }, answered) {
  const separator = blocking.length ? '\n' : ''
  const earlier = origin.answers ? origin.answers + separator : ''
  return { deltaFrom: origin.deltaFrom, answers: `${earlier}${answeredText(blocking, foldIn, answered)}` }
}

// The head settles a finding in a body with the tip unchanged: the one run lane.md names, which a resume that carries the fixed findings too cannot give.
const BODY_SETTLED_ACTION = 'a finding you settle in the item body or the pull request body instead of fixing: start the run with the branch\'s current head as tip and as deltaFrom (equal to the tip), fixFirst holding only the settled findings, and answers holding your sentence'

// A disputed finding is a disagreement between two fresh agents about evidence: the head decides it.
// With commits, a run continues at the fixer's tip from the delta the round started at, answering the batch's findings; its finding is not carried, since the same fixer would dispute it again.
// With none, the head rules on the dispute first; a batch of CI findings alone at a tip that review approved and the tester passed lands through the REST check read, with no new run. Only a round that committed passes its batch;
// a flake dispute leaves the tip unchanged (fixjudge.js isFlakeDispute), so its callers pass none.
export async function awaitHeadOnDispute(fixed, blocking, batch) {
  run.disputed.push(...fixed.disputed)
  if (!adoptFixerTip(fixed)) {
    const landsOnTip = blocking.every(isCiFinding) && provenOnTip()
    return openResult('awaiting-head', 'fix', { reason: 'the fixer disputes every finding with counter-evidence and committed nothing', lastBlocking: blocking, noResume: `the fixer committed nothing and the head rules on the dispute first; ${landsOnTip ? 'when CI is green on the tip the head lands without a new run (requiredHeadActions)' : 'lane.md\'s passage on a finding the head settled gives the run that follows'}`, ...(landsOnTip && { requiredHeadActions: restCheckActions() }) })
  }
  return openResult('awaiting-head', 'fix', { reason: 'the fixer disputes findings with counter-evidence; the returned tip carries fix commits no reviewer has seen', lastBlocking: blocking, next: fixRoundNext(batch, fixed),
    requiredHeadActions: ['settle the dispute first and add the ruling to answers of the new run; if the finding stands, add it as fixFirst too'] })
}

// The push of a merge of main cannot be undone, so a rejected merge-only answer leaves the merged tip to the head instead of failing the lane.
async function awaitHeadOnRejectedMerge(fixed) {
  const { rejection } = fixed
  adoptFixerTip(fixed)
  return openResult('awaiting-head', 'fix', { ...rejection, reason: `${rejection.reason}; the fixer pushed a merge of main, so the branch head is now ${fixed.tip}: start a new run with ${runForm(fixed.tip)}` })
}

// A fixer's commits that the remote branch lacks are pushed once more through the scope step; a push that fails again hands the tip to the head, never reads as a fix that changed nothing.
async function retryFixerPush(fixed, batch) {
  const retried = await scopeRelay(`scope-push-${run.spent.total}`, 'Fix', `scope-push-${run.spent.total}-${fixed.tip}`)
  if (!retried || retried.problem) return await openResult('failed', 'fix', { reason: `the push of the fixer's commits was retried and its relay line ${retried ? retried.problem : 'came back empty'}${retried ? printedLine(retried) : ''}` })
  const { push, remote, head } = retried.values
  const branchState = checkBranchState(retried.values)
  if (branchState) {
    adoptFixerTip(fixed)
    return await openResult('failed', 'scope', { reason: `${branchState}${printedLine(retried)}`, next: fixRoundNext(batch, fixed) })
  }
  if (push.code === 0 && sameCommit(remote.out, head.out)) return null
  adoptFixerTip(fixed)
  return await openResult('awaiting-head', 'fix', { reason: `push failed: git push exited ${push.code} on the retry (${push.err}), origin/${A.branch} is ${remote.out || 'unreadable'} and lacks the fixer's tip ${fixed.tip}; push it, then start a new run with ${runForm(fixed.tip)}`, next: fixRoundNext(batch, fixed) })
}

// What the fixer says it found already done is only reported to the head: an unaccepted fix folds nothing in.
const unaccepted = (answered, result) => ({ stop: (answered.resolved || []).length ? { ...result, resolved: answered.resolved } : result })

// The stop or flake result of an answer that carries no accepted fix, or null when the fix goes on to acceptance.
async function fixAnswerStop(answered, batch) {
  const { blocking } = batch
  // A blocked fixer may have run out of turns before the relay line, and the blocked answer reads no tip.
  if (answered.blocked) return unaccepted(answered, await openResult('escalated', 'fix', { reason: blockedReasonOf(answered), requiredHeadActions: [BODY_SETTLED_ACTION], next: { ...travelsOn({ ...batch, blocking: unfixedBy(answered, blocking) }), withoutTip: true } }))
  if (answered.problem || answered.commandFailed) return { stop: await openResult('failed', 'fix', { reason: `the fixer's relay line ${answered.problem || 'reports a failed git command'}${printedLine(answered)}` }) }
  if (answered.unpushed) {
    const pushStop = await retryFixerPush(answered, batch)
    if (pushStop) return unaccepted(answered, pushStop)
  }
  if (answered.outcome === 'flake') return { flakes: answered.flakes, fixed: answered }
  if (answered.outcome === 'disputed') return unaccepted(answered, await awaitHeadOnDispute(answered, blocking, batch))
  if (answered.outcome === 'rejected') return unaccepted(answered, answered.mergeOnly ? await awaitHeadOnRejectedMerge(answered) : await openResult('failed', 'fix', answered.rejection))
  return null
}

// Asks the fixer to answer the batch and judges its answer. Only a readable line of a fixer that was not blocked and ran no failed git command is judged; an error in the judging is the bare problem in place of the answer.
function raisedEarlier(blocking, carried, tipBeforeFix) {
  if (carried) return RAISED_EARLIER.carried
  return raisedByTesterBefore(blocking, tipBeforeFix) ? RAISED_EARLIER.tester : null
}

async function askFixer({ blocking, foldIn }, { source, round, carried, role, tipBeforeFix }) {
  const nonce = `fix-${run.spent.total}-${tipBeforeFix}`
  const answeredPaths = [...new Set(blocking.map(f => findingPath(f.where)).filter(Boolean))]
  const brief = fixerBrief({ facts: `${laneFacts()} ${driveFacts} ${scopeFacts} ${localCheckFacts} ${turnFacts('fix')}${surfaceFacts()}`, pr: run.pr, bodyDuty: fixerBodyDuty({ pr: run.pr, repoFlag: R, pullBody: pullRequestBody() }), tip: run.tip, source, round, branch: A.branch, blocking: listFindings(blocking), foldIns: numberFoldIns(foldIn), answers: A.answers, worktree: A.worktree })
  const answered = await relay({ label: `fix-${run.spent.total}`, phase: 'Fix', step: 'fix', relayArgs: [tipBeforeFix, pathsArgument(answeredPaths), A.branch, nonce], nonce, brief, answerSchema: FIX, agentOptions: { agentType: 'atelier:code-fixer', ...claudeRole(role) } })
  if (!answered || answered.blocked || answered.problem || answered.commandFailed) return answered
  return await runPart('lane-relay', judgeFix, { answer: answered, values: answered.values, findings: blocking.map(f => ({ ...f, kind: kindOf(f) })), foldInEntries: foldIn, tip: run.tip, roots: run.checkoutRoots, worktree: A.worktree, sentPaths: answeredPaths, productionPaths: A.productionPaths, flakeRerunUsed: run.flakeRerunUsed, round, raisedEarlier: raisedEarlier(blocking, carried, tipBeforeFix) })
}

export async function fixRound(blocking, source, round, budgetKey, carried, stage = budgetKey) {
  const tipBeforeFix = run.tip
  const foldIn = inPlaceFollowups()
  const batch = { blocking, foldIn, origin: scopeOrigin(carried, tipBeforeFix) }
  const stop = await fixRoundStop(batch, budgetKey)
  if (stop) return { stop }
  const beginStop = await beginRun(undefined, batchOf(batch))
  if (beginStop) return { stop: beginStop }
  run.spent[budgetKey]++
  run.spent.total++
  const role = fixerRole(blocking, foldIn)
  countFixRound(blocking.length ? stage : foldInStage(foldIn) ?? stage, role)
  phase('Fix')
  const answered = await askFixer(batch, { source, round, carried, role, tipBeforeFix })
  if (!answered || (run.claudeLimit && answered.problem)) return { stop: await checkpointOrFail('fix', tipBeforeFix, { reason: `the fixer returned no result; inspect ${A.worktree} for commits past ${run.tip} and uncommitted work, then start a new run with ${runFormKeys()} (and fixFirst for what is left)`, lastBlocking: blocking }, batch) }
  const early = await fixAnswerStop(answered, batch)
  if (early) return early
  const accepted = await acceptFix(answered, blocking, foldIn)
  if (accepted.stop) return unaccepted(answered, accepted.stop)
  run.history.push(...fixProofEntries(answered, blocking, run.spent.total))
  const { deltaFrom } = batch.origin
  const scopeStop = await pushAndCheckScope(`scope-${run.spent.total}`, fixRoundNext(batch, answered))
  if (scopeStop) return unaccepted(answered, scopeStop.stop)
  const bodyStop = await adoptAmendedBody(answered)
  if (bodyStop) return unaccepted(answered, bodyStop)
  // A clean merge of main alone carries no lane change, so it cannot carry a fold-in either; an unchanged tip carries
  // them only when the fixer proved each already satisfied. A stop of the scope step folds nothing in.
  if (accepted.range || answered.settled) recordFoldIns(foldIn, answered)
  return { ...accepted, foldIn, deltaFrom, checkpointMet: answered.checkpointMet, declinedBy: answered.foldInDeclined }
}
