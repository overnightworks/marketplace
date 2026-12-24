import { courierReview } from './courier.js'
import { claudeUsageLimitOf } from './limit.js'
import { reviewerBrief } from './reviewbrief.js'
import { classify, recordOf, safeAgent, shortened, verdictSchema, withoutDecidedClaim } from './reviewverdict.js'
import { scratchFacts } from './scratch.js'
import { SEATS, guardCourierStop } from './seats.js'
import { relativeAnswer } from './where.js'

// ------------------------------------------------------------ reviewers
// The ordinary review may come from the builder's own provider (the contract asks only for a fresh, independent
// agent); a fresh Claude reviewer is the default, Sonnet at high effort and Opus at medium on material risk. The
// final gate on a material lane runs on Codex through a courier, because the Claude builder needs another provider,
// unless the lane routes it to Antigravity, which runs through the same courier, or to the Opus stand-in, which runs as a fresh Claude reviewer like the ordinary review.
// A Claude reviewer that fails (no usable answer, an error, or verdict failed) is started once more as a fresh agent with the same brief. Only the second failure counts, with both texts.
async function claudeReview(A, label, routing, role, range) {
  const R = A.repoFlag
  const prompt = `${A.delegatedLine}\nWork read-only in ${A.worktree} on branch ${A.branch}: read files and run read-only commands freely; do not run tests and do not edit anything. ${A.noCheckout} ${scratchFacts(A.scratch)}\n` +
    `Before judging, read the current item body (gh issue view ${A.item}${R} --json body --jq .body) and ${A.bodyReading}: the contract core and the verification evidence.\n` + reviewerBrief(A, role, range)
  const start = reviewLabel => safeAgent(prompt, { label: reviewLabel, phase: 'Review', schema: verdictSchema(A), agentType: 'atelier:code-reviewer', ...routing })
  const first = await start(label)
  if (first.verdict !== 'failed') return first
  log(`${label} failed (${shortened(first.note)}); starting the reviewer once more`)
  const second = await start(`${label}-retry`)
  return second.verdict === 'failed' ? { ...second, note: `${shortened(first.note)} | after a retry: ${shortened(second.note)}` } : second
}

// A refused Codex seat (the gate or the review) is replaced in its own round by a fresh Claude reviewer with the seat's brief, so the round's other results stay.
// seatRefusal names the seat and tells the lane to hold the stand-in for it for the rest of the run.
async function standInForRefusal(A, reviewer, label, range, refusal) {
  log(`${label}: Codex refuses ${refusal.model}; the ${reviewer.key} runs on ${A.gateStandIn.model}/${A.gateStandIn.effort}`)
  return { ...await claudeReview(A, `${label}-standin`, A.gateStandIn, reviewer.role, range), seatRefusal: refusal }
}

// A reviewer runs on its own provider: a Claude reviewer, or a courier for the seat of that provider.
async function reviewBy(A, reviewer, range) {
  const label = `${A.label}-${reviewer.key}`
  if (reviewer.provider === 'claude') return guardCourierStop(await claudeReview(A, label, reviewer.routing, reviewer.role, range), reviewer, A.gateStandIn)
  const seat = SEATS[reviewer.provider]
  const answer = guardCourierStop(await courierReview(A, label, reviewer.routing, reviewer.role, range, seat), reviewer, A.gateStandIn)
  return answer?.refusal ? standInForRefusal(A, reviewer, label, range, answer.refusal) : answer
}

// Runs every reviewer of one review round (a fresh Claude reviewer, a courier for a Codex or Antigravity seat) in parallel and returns their results with the round verdict.
export async function laneReview(A) {
  // parallel() turns a throwing reviewer into null, so a usage limit is kept and rethrown for the lane once every reviewer ended,
  // carrying what the reviewers that finished returned.
  let usageLimitError = null
  const reviewerErrors = []
  const results = await parallel(A.reviewers.map(reviewer => () => reviewBy(A, reviewer, reviewer.range ?? A.range).then(answer => withoutDecidedClaim(relativeAnswer(answer, A.roots))).catch(error => {
    reviewerErrors.push(String(error?.message ?? error))
    if (claudeUsageLimitOf(error)) usageLimitError ??= error
    throw error
  })))
  const records = A.reviewers.flatMap((reviewer, i) => results[i] ? [recordOf(A, reviewer, results[i])] : [])
  const outcome = {
    results,
    history: records.map(record => record.history),
    gateRounds: records.flatMap(record => record.gateRounds),
    followups: records.flatMap(record => record.followups),
  }
  if (usageLimitError) throw Object.assign(usageLimitError, { finished: outcome })
  return { ...outcome, verdict: classify(results, A.reviewers.length, reviewerErrors) }
}
