// The review rounds of the lane, beside fixround.js: their reviewers and what follows each verdict.

import { GATE_STAND_IN } from './choice.js'
import { sameCommit } from './commit.js'
import { fixRound } from './fixround.js'
import { inPlaceFollowups } from './followup.js'
import { appendedPullBody, pullBodyReading, pullRequestBody } from './pullrequest.js'
import { REVIEWER_ROUTING_ROWS, VERDICT_STAGES, approvesRevisedTip } from './record.js'
import { ROUND } from './fixbrief.js'
import { beginRun, claudeLimitReason, openResult, runFormKeys, storeProvenPoint } from './result.js'
import { laneReview } from './review.js'
import { WHOLE_LANE } from './reviewrange.js'
import { A, B, MATERIAL, MECHANICAL, MODEL_PROVIDER, R, REVIEWER_PROVIDER, ROUTING, TAG, claudeRole, run } from './run.js'
import { LOOK_WITHOUT_VERDICT, skipSampledLook, takeOwedGateRange, takeSample } from './sampled.js'
import { BLOCKING_LINE, FINDING, FINDING_KINDS, REPORTED_FOLLOWUP, listFindings } from './schemas.js'
import { startedStages } from './segment.js'
import { DELEGATED_LINE, NO_CHECKOUT, runPart } from './step.js'

// The ordinary review may come from the builder's own provider (the contract asks only for a fresh, independent agent); a fresh Claude reviewer is the
// default, Sonnet at high effort and Opus at medium on material risk. The final gate on a material lane runs on Codex through a courier, because the
// Claude builder needs another provider; routing.gate may name Antigravity, which runs through the same courier, or the Opus stand-in, which runs as a fresh Claude reviewer, and a gate Codex refuses for its model is replaced by it in the lane's own round. laneReview runs one round and classifies it.
// The provider is the lane's reviewer, which a refused Codex review seat changes to the stand-in for the rest of the run.
const REVIEW = { key: 'review', get provider() { return run.reviewRefused ? 'claude' : REVIEWER_PROVIDER }, role: 'independent reviewer' }
// The provider follows the routed gate, which a refused Codex gate changes to the stand-in for the rest of the run.
const GATE = { key: 'gate', get provider() { return MODEL_PROVIDER[ROUTING.gate.model] }, role: 'final gate (architecture, data safety, public contract)' }
const STANDIN = { key: 'standin', provider: 'claude', role: "stand-in reviewer (the final gate's provider is at its usage limit)" }
// The reviewers of a round of the lane: the independent reviewer, and the final gate when the round takes it.
export const reviewersOf = (withGate) => withGate ? [REVIEW, GATE] : [REVIEW]
const gateRounds = []  // the rounds of this run that judged the tip as the final gate

// The range a material lane's tip holds past the last tip a gate judged, when no stand-in already names it: commits no gate saw, which only a mechanical or test-only delta may be.
const lastGateTip = () => gateRounds.at(-1)?.tip
export const gateMissedRange = () => MATERIAL && !run.gateUnseen && lastGateTip() && !sameCommit(lastGateTip(), run.tip) ? `${lastGateTip()}..${run.tip}` : null

// A reviewer's row for the round; the gate carries the range a lost run owes it, which no other reviewer reads.
const reviewerRow = (r, owedRange) => ({ key: r.key, provider: r.provider, role: r.role, isGate: r === GATE, routing: claudeRole(REVIEWER_ROUTING_ROWS[r.key]), ...(r === GATE && owedRange && { range: owedRange }) })
// from is the tip where the round's delta starts (none for a whole-lane round); a limited round hands it back for the resume.
async function reviewRound(which, range, from, look) {
  const beginStop = await beginRun()
  if (beginStop) return { which, results: [], verdict: { state: 'stopped', stop: beginStop }, range, from }
  // The review stage is the independent review alone: a round of only the gate or its stand-in, the sampled look included, never marks it as started.
  if (which.includes(REVIEW)) startedStages.review = true
  const after = look?.after ?? run.spent.total
  const owedRange = takeOwedGateRange()
  const reviewers = which.map(r => reviewerRow(r, owedRange))
  const answer = await runPart('lane-review', laneReview, { item: A.item, pr: run.pr, repo: A.repo, repoFlag: R, after, tip: run.tip, delegatedLine: DELEGATED_LINE, noCheckout: NO_CHECKOUT, worktree: A.worktree, roots: run.checkoutRoots, branch: A.branch, scratch: A.scratch, tag: TAG, label: `r${after}`, range, bodyReading: pullBodyReading({ pr: run.pr, repoFlag: R, pullBody: pullRequestBody() }), appendedBody: appendedPullBody(run.pr, R), reuse: run.buildReuse, e2e: A.e2e, e2eNone: A.e2eNone, contract: A.contract, blockingLine: BLOCKING_LINE, reviewers, findingKinds: FINDING_KINDS, finding: FINDING, followup: REPORTED_FOLLOWUP, mechanical: MECHANICAL, gateStandIn: GATE_STAND_IN })
  // A Codex seat (gate or review) that refused its model was replaced in its round by the stand-in; the run keeps it, so a re-check has the seat's row and the record names the one reviewer that ran.
  // A skipped sampled look gave no verdict, so no gate ran and the stand-in is neither held nor named.
  const skippedLook = look && LOOK_WITHOUT_VERDICT.has(answer.verdict?.state)
  const refusedSeats = skippedLook ? [] : [answer.results, answer.finished?.results].flat().filter(Boolean).map(result => result.seatRefusal?.seat)
  if (refusedSeats.includes('gate')) { run.gateRefused = true; ROUTING.gate = { ...GATE_STAND_IN } }
  if (refusedSeats.includes('review')) { run.reviewRefused = true; ROUTING.review = { ...GATE_STAND_IN } }
  if (answer.problem) {
    // The reviewers that finished before a usage limit keep their records, so the resume carries their findings.
    const finished = answer.finished ?? { history: [], followups: [], gateRounds: [], results: [] }
    run.history.push(...finished.history); run.followups.push(...finished.followups); gateRounds.push(...finished.gateRounds)
    return { which, results: finished.results, verdict: { state: 'failed', reason: `the review round ${answer.problem}` }, range, from }
  }
  const { results, verdict } = answer
  if (look && LOOK_WITHOUT_VERDICT.has(verdict.state)) return { which, results, verdict, range, from, unrecorded: true }
  run.history.push(...answer.history)
  run.followups.push(...answer.followups)
  if (answer.gateRounds.length) run.productionSinceGate = false
  gateRounds.push(...answer.gateRounds)
  return { which, results, verdict, range, from, history: answer.history }
}

// Review until clean. After every fix the delta goes back to whoever raised a finding, and the gate returns on a
// material lane when the fix touched production or resolved lane conflicts. REVISE is handled one way everywhere.
// A sampled look passes its own round settings and is skipped when the round gave no verdict.
export async function reviewUntilClean(which, range, from, look) {
  phase('Review')
  const round = await reviewRound(which, range, from, look)
  if (round.unrecorded) return skipSampledLook(round)
  return await settleReview(round) ?? await storeProvenPoint() ?? await followUpBatch()
}

// A round the head resumes (a Codex reviewer out of usage, a courier whose brief never matched) repeats its range, so the review never moves to another provider.
const blockingOf = rr => rr.results.filter(Boolean).flatMap(v => v.blocking)
// The round's own start with its range as answers, and its blocking findings as the batch.
const reviewRoundNext = (rr, lastBlocking) => ({ fixFirst: lastBlocking, ...(rr.from ? { deltaFrom: rr.from, answers: rr.range } : { answers: A.answers }) })
async function awaitHead(rr, reason, extra = {}) {
  const lastBlocking = blockingOf(rr)
  const next = reviewRoundNext(rr, lastBlocking)
  const carried = ['deltaFrom', 'answers'].filter(key => next[key])
  const carriedText = carried.length ? `, ${carried.join(' and ')} as in resume` : ''
  const fixFirstText = lastBlocking.length ? ' and fixFirst carrying lastBlocking' : ''
  const resume = `start a new run with ${runFormKeys()}${carriedText}${fixFirstText}.`
  return openResult('awaiting-head', 'review', { ...extra, lastBlocking, next, reason: `${reason} ${resume}` })
}
async function awaitLimit(rr) {
  const limits = rr.results.filter(v => v?.limit).map(v => v.limit)
  const named = limits.filter(l => l.resetsAt).map(l => `${l.role} (${l.model}) at ${l.resetsAt}`).join('; ')
  const resetText = named ? `Codex named the reset time: ${named}.` : 'Codex named no reset time.'
  return awaitHead(rr, `a Codex reviewer hit its usage limit; the review never moves to another provider. ${resetText} After the reset`, { limits })
}

// A courier twice found no brief in its transcript: a defect of the plugin on this host that a run meets again until the head routes the gate to the stand-in, which the first action says.
const reportNoBriefRecord = rr => openResult('awaiting-head', 'review', {
  lastBlocking: blockingOf(rr), next: reviewRoundNext(rr, blockingOf(rr)), reason: `a Codex courier found no brief in its own transcript, twice, and started no Codex: ${rr.verdict.reason}.`,
  requiredHeadActions: ['report the defect to the marketplace repository: the courier of lane-review cannot read its brief from the workflow agent transcript', 'until it is repaired, run the gate through routing.gate (the Opus stand-in)'],
})
const awaitBrief = rr => awaitHead(rr, `a Codex courier wrote a different brief than the script composed, twice, and started no Codex: ${rr.verdict.reason}. Then`)

const awaitHung = rr => awaitHead(rr, `a gate hung twice, its run log silent past the threshold and the run killed each time; the gate never falls back to another model: ${rr.verdict.reason}. Then`)

// A fresh Claude reviewer stands in for a gate at its usage limit only on a delta that touched no production path,
// and only when every other result of the round is clean; anything else waits for the gate.
function standInAllowed(rr) {
  const gateResult = rr.results[rr.which.indexOf(GATE)]
  const othersClean = rr.results.every(v => v === gateResult || (v && !v.limit && !v.blocking.length))
  return MATERIAL && REVIEWER_PROVIDER === 'claude' && gateRounds.at(-1)?.verdict === 'REVISE' && !run.productionSinceGate && Boolean(gateResult?.limit) && othersClean
}

async function standIn(rr) {
  const last = gateRounds.at(-1)
  run.gateUnseen ||= { seenTip: last.tip, findings: last.blocking, limit: rr.results[rr.which.indexOf(GATE)].limit }
  const range = `only this delta: git diff ${last.tip}..HEAD — commits the final gate has not seen. They answer the gate's findings:\n${listFindings(last.blocking)}` +
    `\nThe limited round the gate would have re-checked was given this range, with the fixer's proof notes and fold-ins to judge:\n${rr.range}`
  phase('Review')
  return settleReview(await reviewRound([STANDIN], range, last.tip))
}
const settleLimit = rr => standInAllowed(rr) ? standIn(rr) : awaitLimit(rr)

// Each round judges the previous fix, so rounds run one after another; the fix budgets bound the recursion.
async function reviseAfter(rr) {
  const blocking = blockingOf(rr)
  const raised = rr.which.filter((r, i) => rr.results[i] && rr.results[i].blocking.length > 0)
  const gateStreak = gateRounds.slice(-3)
  if (gateStreak.filter(round => round.verdict === 'REVISE').length === 3) {
    return openResult('awaiting-head', 'review', { gateRevisions: gateStreak, lastBlocking: blocking, reason:
      'The final gate returned REVISE three times in a row; no fixer was started. Re-ask the pull question against gateRevisions first, ' +
      `then start a new run with ${runFormKeys()} and fixFirst, or re-cut the item.`, noResume: 'the head re-asks the pull question against gateRevisions first, then starts a run with fixFirst or re-cuts the item' })
  }
  // A reviewer that approved the tip has proven it, whichever other reviewer revises it; its verdict goes to the claim before the fixer can die.
  // Not when the approval follows a revision of the same tip: aco lands the last stored verdict, so that segment stays unstored until the fixer's commits are judged.
  if (rr.history.some(entry => entry.verdict === 'APPROVE') && !approvesRevisedTip(run.history)) {
    const stored = await storeProvenPoint()
    if (stored) return stored
  }
  const f = await fixRound(blocking, 'the review', ROUND.review, 'review', false, raised.some(r => VERDICT_STAGES[r.key] === 'gate') ? 'gate' : 'review')
  if (f.stop) return f.stop
  if (!f.range) return openResult('failed', 'review', { reason: 'a review finding was answered by a merge alone', lastBlocking: blocking })
  const next = f.gateAgain && !raised.includes(GATE) ? raised.concat([GATE]) : raised
  phase('Review')
  return settleReview(await reviewRound(next, f.range, f.deltaFrom))
}

async function settleReview(rr) {
  const settleSlip = { stopped: (stoppedRound) => stoppedRound.verdict.stop, limited: settleLimit, 'brief-mismatch': awaitBrief, 'no-brief-record': reportNoBriefRecord, hung: awaitHung, revise: reviseAfter }[rr.verdict.state]
  if (settleSlip) return settleSlip(rr)
  if (rr.verdict.state === 'failed') return run.claudeLimit ? awaitHead(rr, claudeLimitReason('review'), { claudeLimit: run.claudeLimit }) : openResult('failed', 'review', { reason: rr.verdict.reason })
  if (rr.verdict.state === 'architectural') return openResult('escalated', 'review', { reason: 'architectural verdict' })
  return null
}

// A review that passes with in-place follow-ups open runs one batch per run, when the review and total budgets allow it. The batch's re-check
// always runs the ordinary review, and the gate too when a fold-in came from the gate or the fix touched production on a material lane.
// A follow-up the re-check raises, one the fixer declined and one left by a spent budget stay open for the head.
let followUpBatchRun = false
async function followUpBatch() {
  if (followUpBatchRun || !inPlaceFollowups().length || run.spent.review >= B.review || run.spent.total >= B.total) return null
  followUpBatchRun = true
  const fixed = await fixRound([], "the passing review's follow-ups", ROUND.review, 'review', false)
  if (fixed.stop) return fixed.stop
  if (!fixed.range) return null
  const withGate = MATERIAL && (fixed.gateAgain || fixed.foldIn.some(f => f.stage === 'gate'))
  phase('Review')
  return await settleReview(await reviewRound(reviewersOf(withGate), fixed.range, fixed.deltaFrom)) ?? await storeProvenPoint()
}

// The sampled look runs as a round of the gate alone; one that gives no independent look is not run.
export async function sampledLook() {
  const look = takeSample(GATE.provider)
  return look && await reviewUntilClean([GATE], WHOLE_LANE, undefined, look)
}
