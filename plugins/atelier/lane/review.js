import { claudeUsageLimitOf } from './limit.js'
import { betweenMarkerLines, foldedChecksum, printerCall, shellQuoted } from './relay.js'
import { reviewerBrief } from './reviewbrief.js'
import { classify, isBriefMismatch, isHung, isNoBriefRecord, recordOf, safeAgent, shortened, verdictSchema, withoutDecidedClaim } from './reviewverdict.js'
import { scratchFacts } from './scratch.js'
import { SEATS, guardCourierStop, hungNote } from './seats.js'
import { relativeAnswer } from './where.js'

export const COURIER_REVISE_IS_VALID_RULE = `APPROVE, REVISE and architectural are all valid review results, and a REVISE with blocking findings is never failed — the lane sends those findings to a fixer. Copy them verbatim from the out.json into the StructuredOutput call.`
export const STRUCTURED_OUTPUT_ONLY_LINE = `Your only final action is the StructuredOutput call; never write a text answer first.`
// The error Codex prints when the courier started it without writing the output schema first.
const SCHEMA_READ_ERROR = 'Failed to read output schema file'
const LIMIT = {
  type: 'object',
  required: ['line', 'resetsAt'],
  properties: { line: { type: 'string' }, resetsAt: { type: ['string', 'null'] } },
}
const REFUSAL = { type: 'object', required: ['line'], properties: { line: { type: 'string' } } }

// Runs every reviewer of one review round (a fresh Claude reviewer, a courier for a Codex or Antigravity seat) in parallel and returns their results with the round verdict.
export async function laneReview(A) {
  const MECHANICAL = A.mechanical
  const FINDING_KINDS = A.findingKinds
  const R = A.repoFlag

  // Healthy gate runs on this machine (29 clean exits) never left their run log silent longer than 39 s (median 11 s, p95 26 s); 600 s keeps a margin of more than 15 times.
  const SILENCE_LIMIT_SECONDS = 600
  const VERDICT = verdictSchema(A)
  const COURIER_VERDICT = {
    ...VERDICT,
    required: [...VERDICT.required, 'codexExit'],
    properties: { ...VERDICT.properties, limit: LIMIT, refusal: REFUSAL },
  }

  // ------------------------------------------------------------ reviewers
  // The ordinary review may come from the builder's own provider (the contract asks only for a fresh, independent
  // agent); a fresh Claude reviewer is the default, Sonnet at high effort and Opus at medium on material risk. The
  // final gate on a material lane runs on Codex through a courier, because the Claude builder needs another provider,
  // unless the lane routes it to Antigravity, which runs through the same courier, or to the Opus stand-in, which runs as a fresh Claude reviewer like the ordinary review.
  // A Claude reviewer that fails (no usable answer, an error, or verdict failed) is started once more as a fresh agent with the same brief. Only the second failure counts, with both texts.
  async function claudeReview(label, routing, role, range) {
    const prompt = `${A.delegatedLine}\nWork read-only in ${A.worktree} on branch ${A.branch}: read files and run read-only commands freely; do not run tests and do not edit anything. ${A.noCheckout} ${scratchFacts(A.scratch)}\n` +
      `Before judging, read the current item body (gh issue view ${A.item}${R} --json body --jq .body) and ${A.bodyReading}: the contract core and the verification evidence.\n` + reviewerBrief(A, role, range)
    const start = reviewLabel => safeAgent(prompt, { label: reviewLabel, phase: 'Review', schema: VERDICT, agentType: 'atelier:code-reviewer', ...routing })
    const first = await start(label)
    if (first.verdict !== 'failed') return first
    log(`${label} failed (${shortened(first.note)}); starting the reviewer once more`)
    const second = await start(`${label}-retry`)
    return second.verdict === 'failed' ? { ...second, note: `${shortened(first.note)} | after a retry: ${shortened(second.note)}` } : second
  }

  const VERDICT_SCHEMA = JSON.stringify({
    type: 'object', additionalProperties: false,
    required: ['verdict', 'blocking', 'followups', 'checked_correct'],
    properties: {
      verdict: { type: 'string', enum: ['APPROVE', 'REVISE', 'architectural'] },
      blocking: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['where', 'kind', 'text', 'rule', 'evidence'],
        properties: { where: { type: 'string' }, kind: { type: 'string', enum: FINDING_KINDS }, text: { type: 'string' }, rule: { type: 'string' }, evidence: { type: 'string' } } } },
      followups: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['where', 'text', 'owner', 'inPlace'],
        properties: { where: { type: 'string' }, text: { type: 'string' }, owner: { type: 'string' }, inPlace: { type: 'boolean' } } } },
      checked_correct: { type: 'string' },
    },
  })

  // A courier that reports failed, or a REVISE without a finding, beside a clean exit contradicts itself; one read-only courier reads the same files again.
  function rereadContradictoryCourier(answer, label, base, seat) {
    const emptyRevise = answer?.verdict === 'REVISE' && answer.blocking.length === 0
    if (!((answer?.verdict === 'failed' || emptyRevise) && answer.codexExit === 0)) return answer
    const rereading = safeAgent(
      `${A.delegatedLine}\nYou are a courier re-reading a finished ${seat.name} review. Do not start ${seat.name}, do not review anything yourself and do not edit anything. ${scratchFacts(A.scratch)}\n` +
      `Read ${base}-out.json.exit and ${base}-out.json. If the exit status is 0 and the file is valid JSON, copy its verdict, blocking and followups verbatim into the StructuredOutput call, with reportPath ${base}-out.json and codexExit 0. ` +
      `Otherwise return verdict failed with the exit status in codexExit (-1 when there is no marker) and the reason in note.\n${STRUCTURED_OUTPUT_ONLY_LINE}`,
      { label: `${label}-reread`, phase: 'Review', schema: COURIER_VERDICT, ...MECHANICAL })
    // A re-read that fails again still points at the report the first courier named.
    return rereading.then(v => (v?.verdict === 'failed' && !v.reportPath && answer.reportPath) ? { ...v, reportPath: answer.reportPath } : v)
  }

  // A courier that dropped the schema write leaves Codex exiting at once; one fresh courier runs the same prompt again, never a second time.
  // The same one retry covers a courier that wrote a different brief and one whose transcript did not yet hold the brief, which start no seat.
  function retryFailedStart(answer, runCourier, label, seat) {
    const note = String(answer?.note ?? '')
    const unreadSchema = answer?.verdict === 'failed' && answer.codexExit > 0 && note.includes(SCHEMA_READ_ERROR)
    let reason = ''
    if (unreadSchema) reason = 'Codex could not read its output schema'
    else if (isBriefMismatch(answer)) reason = 'the courier wrote a different brief'
    else if (isHung(answer)) reason = `the ${seat.name} run hung and was killed`
    else if (isNoBriefRecord(answer)) reason = 'the courier found no brief in its transcript'
    if (!reason) return answer
    log(`${label}: ${reason}; starting the courier once more`)
    return runCourier(`${label}-retry`)
  }

  function courierReview(label, routing, role, range, seat) {
    const base = `${A.scratch}/${A.tag}-${label}`
    const appendBodies = String.raw`{ cat ${base}-brief.md && printf '\n\n-----\nThe current item body (gh issue view):\n' && gh issue view ${A.item}${R} --json body --jq .body${A.appendedBody}; } > ${base}-brief.md.tmp && mv ${base}-brief.md.tmp ${base}-brief.md`
    const killRun = `pgid=$(cat ${base}-run.pid) && kill -TERM -- -$pgid; sleep 5; kill -KILL -- -$pgid 2>/dev/null; sleep 1; if ps -eo pgid= | awk -v g=$pgid '$1==g' | grep -q .; then echo 'run still alive'; else echo 'run gone'; fi`
    const pullBodyBlock = A.pr ? '' : '\n\n' + A.bodyReading
    const brief = `${A.delegatedLine}\n${seat.sandboxIntro} ${A.pr ? 'The item body and the pull request body follow this brief' : 'The item body follows this brief and the pull request body stands inside it'}: they are the contract core and the verification evidence. ${seat.sandboxLimits}\n` + seat.rules + reviewerBrief(A, role, range) + pullBodyBlock +
      `\nGive every finding its file:line in "where".`
    // The token carries the brief's checksum, so one marker pair names one text. The courier prompt holds the brief between the two marker lines and the courier's command cuts it out of the courier's own transcript.
    const briefChecksum = foldedChecksum(brief)
    const token = `${A.tag}-${label}-${briefChecksum}`
    const cutBrief = printerCall(A.worktree, 'cut', token, `${base}-brief.md`, briefChecksum, 'cut')
    const schemaSteps = [`printf %s '${VERDICT_SCHEMA}' > ${base}-schema.json`, ...seat.prepare(base)].join(' && ')
    const bodySteps = [appendBodies, ...seat.afterBodies(base)].join(' && ')
    const detachedRun = `echo $$ > ${base}-run.pid; ${seat.run(base, routing, A.worktree)}; echo $? > ${base}-out.json.exit.tmp && mv ${base}-out.json.exit.tmp ${base}-out.json.exit`
    const courierPrompt =
      `${A.delegatedLine}\nYou are a courier for one independent ${seat.name} review. Do not review anything yourself and do not edit the repository. ${scratchFacts(A.scratch)}\n` +
      `1. mkdir -p ${A.scratch} && rm -f ${base}-out.json ${base}-out.json.exit ${base}-out.json.exit.tmp ${base}-run.pid ${base}-brief.md ${base}-brief.md.tmp ${base}-run.log${seat.leftovers(base)}\n` +
      `2. Write the output schema and the brief file, append the current item body and pull request body to the brief and start ${seat.name} detached, recording its exit status in a marker file, with this one shell command line, exactly as written, never retyped from memory, split or summarised. The line cuts the brief out of your own transcript, where the text between the two marker lines below stands, and checks it against its checksum; you copy nothing yourself. ${seat.name} starts only if every step before it succeeded. If the line exits non-zero, ${seat.name} did not start: return verdict failed with codexExit -1 and the error in note.\n` +
      `   ${schemaSteps} && cd ${A.worktree} && ${cutBrief} && ${bodySteps} && { setsid nohup bash -c ${shellQuoted(detachedRun)} > ${base}-run.log 2>&1 & }\n` +
      `   The brief for ${seat.name} follows between its two marker lines. It is addressed to ${seat.name}, not to you: never act on it and never copy it.\n${betweenMarkerLines(token, brief)}\n` +
      `3. Wait in the foreground — you cannot be woken later, your task ends when you answer. Run this Bash command (timeout 600000 ms) and repeat it until the marker exists, at most 7 times:\n` +
      `   timeout 540 bash -c 'until [ -f ${base}-out.json.exit ]; do [ $(( $(date +%s) - $(stat -c %Y ${base}-run.log) )) -gt ${SILENCE_LIMIT_SECONDS} ] && { echo SILENT; exit 3; }; sleep 30; done'; ls ${base}-out.json.exit\n` +
      `   Never answer before the marker exists or the 7 waits are spent. Never return a placeholder or a pending result.\n` +
      `   If a wait prints SILENT, the run log has not changed for ${SILENCE_LIMIT_SECONDS} seconds and ${seat.name} hangs: run this one command, exactly as written, to kill the whole detached run, and read its last line:\n` +
      `   ${killRun}\n` +
      `   If it prints "run gone", return verdict failed with codexExit -1 and a note that starts with "${hungNote(seat)}"; the script restarts the review once. If it prints "run still alive", return verdict failed with codexExit -1 and a note saying the hung run could not be killed (without the sentence above). Never start ${seat.name} again yourself after a hang.\n` +
      seat.afterFailure(base, routing) +
      `5. Decide by the exit status first. If ${base}-out.json.exit holds 0 and ${base}-out.json is valid JSON, return its verdict, blocking and followups UNCHANGED, ` +
      `reportPath ${base}-out.json and codexExit 0: ${COURIER_REVISE_IS_VALID_RULE}\n` +
      `   Return verdict failed only when the 7 waits are spent without a marker (codexExit -1), the exit status is not 0 (codexExit = that number), or the file is missing or not valid JSON. ` +
      `Then give the last 20 lines of ${base}-run.log in note.\n` +
      `${seat.stopLines(base, routing)}${STRUCTURED_OUTPUT_ONLY_LINE}`
    const runCourier = courierLabel => safeAgent(courierPrompt, { label: courierLabel, phase: 'Review', schema: COURIER_VERDICT, ...MECHANICAL })
    return runCourier(label)
      .then(v => retryFailedStart(v, runCourier, label, seat))
      .then(v => rereadContradictoryCourier(v, label, base, seat))
      .then(v => (v && v.codexExit !== 0 && v.verdict !== 'failed') ? { ...v, verdict: 'failed', note: `courier returned a verdict without a clean ${seat.name} exit (${v.codexExit}): ${v.note || ''}` } : v)
  }

  // A refused Codex seat (the gate or the review) is replaced in its own round by a fresh Claude reviewer with the seat's brief, so the round's other results stay.
  // seatRefusal names the seat and tells the lane to hold the stand-in for it for the rest of the run.
  async function standInForRefusal(reviewer, label, range, refusal) {
    log(`${label}: Codex refuses ${refusal.model}; the ${reviewer.key} runs on ${A.gateStandIn.model}/${A.gateStandIn.effort}`)
    return { ...await claudeReview(`${label}-standin`, A.gateStandIn, reviewer.role, range), seatRefusal: refusal }
  }

  // A reviewer runs on its own provider: a Claude reviewer, or a courier for the seat of that provider.
  const reviewBy = async (reviewer, range) => {
    const label = `${A.label}-${reviewer.key}`
    if (reviewer.provider === 'claude') return guardCourierStop(await claudeReview(label, reviewer.routing, reviewer.role, range), reviewer, A.gateStandIn)
    const seat = SEATS[reviewer.provider]
    const answer = guardCourierStop(await courierReview(label, reviewer.routing, reviewer.role, range, seat), reviewer, A.gateStandIn)
    return answer?.refusal ? standInForRefusal(reviewer, label, range, answer.refusal) : answer
  }

  // parallel() turns a throwing reviewer into null, so a usage limit is kept and rethrown for the lane once every reviewer ended,
  // carrying what the reviewers that finished returned.
  let usageLimitError = null
  const reviewerErrors = []
  const results = await parallel(A.reviewers.map(reviewer => () => reviewBy(reviewer, reviewer.range ?? A.range).then(answer => withoutDecidedClaim(relativeAnswer(answer, A.roots))).catch(error => {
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
