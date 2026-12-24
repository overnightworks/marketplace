import { betweenMarkerLines, foldedChecksum, printerCall, shellQuoted } from './relay.js'
import { reviewerBrief } from './reviewbrief.js'
import { isBriefMismatch, isHung, isNoBriefRecord, safeAgent, verdictSchema } from './reviewverdict.js'
import { scratchFacts } from './scratch.js'
import { hungNote } from './seats.js'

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
// Healthy gate runs on this machine (29 clean exits) never left their run log silent longer than 39 s (median 11 s, p95 26 s); 600 s keeps a margin of more than 15 times.
const SILENCE_LIMIT_SECONDS = 600

const courierVerdictSchema = A => {
  const VERDICT = verdictSchema(A)
  return {
    ...VERDICT,
    required: [...VERDICT.required, 'codexExit'],
    properties: { ...VERDICT.properties, limit: LIMIT, refusal: REFUSAL },
  }
}

const seatSchema = findingKinds => JSON.stringify({
  type: 'object', additionalProperties: false,
  required: ['verdict', 'blocking', 'followups', 'checked_correct'],
  properties: {
    verdict: { type: 'string', enum: ['APPROVE', 'REVISE', 'architectural'] },
    blocking: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['where', 'kind', 'text', 'rule', 'evidence'],
      properties: { where: { type: 'string' }, kind: { type: 'string', enum: findingKinds }, text: { type: 'string' }, rule: { type: 'string' }, evidence: { type: 'string' } } } },
    followups: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['where', 'text', 'owner', 'inPlace'],
      properties: { where: { type: 'string' }, text: { type: 'string' }, owner: { type: 'string' }, inPlace: { type: 'boolean' } } } },
    checked_correct: { type: 'string' },
  },
})

// A courier that reports failed, or a REVISE without a finding, beside a clean exit contradicts itself; one read-only courier reads the same files again.
function rereadContradictoryCourier(A, answer, label, base, seat) {
  const emptyRevise = answer?.verdict === 'REVISE' && answer.blocking.length === 0
  if (!((answer?.verdict === 'failed' || emptyRevise) && answer.codexExit === 0)) return answer
  const rereading = safeAgent(
    `${A.delegatedLine}\nYou are a courier re-reading a finished ${seat.name} review. Do not start ${seat.name}, do not review anything yourself and do not edit anything. ${scratchFacts(A.scratch)}\n` +
    `Read ${base}-out.json.exit and ${base}-out.json. If the exit status is 0 and the file is valid JSON, copy its verdict, blocking and followups verbatim into the StructuredOutput call, with reportPath ${base}-out.json and codexExit 0. ` +
    `Otherwise return verdict failed with the exit status in codexExit (-1 when there is no marker) and the reason in note.\n${STRUCTURED_OUTPUT_ONLY_LINE}`,
    { label: `${label}-reread`, phase: 'Review', schema: courierVerdictSchema(A), ...A.mechanical })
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

export function courierReview(A, label, routing, role, range, seat) {
  const R = A.repoFlag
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
  const schemaSteps = [`printf %s '${seatSchema(A.findingKinds)}' > ${base}-schema.json`, ...seat.prepare(base)].join(' && ')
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
  const runCourier = courierLabel => safeAgent(courierPrompt, { label: courierLabel, phase: 'Review', schema: courierVerdictSchema(A), ...A.mechanical })
  return runCourier(label)
    .then(v => retryFailedStart(v, runCourier, label, seat))
    .then(v => rereadContradictoryCourier(A, v, label, base, seat))
    .then(v => (v && v.codexExit !== 0 && v.verdict !== 'failed') ? { ...v, verdict: 'failed', note: `courier returned a verdict without a clean ${seat.name} exit (${v.codexExit}): ${v.note || ''}` } : v)
}
