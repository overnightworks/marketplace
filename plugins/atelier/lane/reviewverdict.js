import { RELAY_SHARED } from './baked.js'
import { settledAgent } from './limit.js'
import { VERDICT_STAGES } from './record.js'
import { SEATS, hungNote } from './seats.js'

// What the courier's start command prints when the brief file is not the brief the script wrote.
const BRIEF_MISMATCH = RELAY_SHARED.BRIEF_MISMATCH
// What the courier's extraction command prints when no transcript record of the courier holds both marker lines of the brief.
const NO_BRIEF_RECORD = RELAY_SHARED.NO_BRIEF_RECORD

// An end without a usable answer is a failed verdict that carries the error, so the lane reports why.
const failedVerdict = (note) => ({ verdict: 'failed', blocking: [], followups: [], note })
export async function safeAgent(prompt, opts) {
  const { answer, error } = await settledAgent(prompt, opts)
  if (answer) return answer
  const { label } = opts
  return failedVerdict(error ? `${label} threw: ${String(error).slice(0, 300)}` : `${label} ended without a usable answer`)
}

export const verdictSchema = A => ({
  type: 'object',
  required: ['verdict', 'blocking', 'followups'],
  properties: {
    verdict: { type: 'string', enum: ['APPROVE', 'REVISE', 'architectural', 'failed'] },
    blocking: { type: 'array', items: A.finding },
    followups: { type: 'array', items: A.followup },
    reportPath: { type: 'string' },
    note: { type: 'string' },
    codexExit: { type: 'number', description: 'the exit status the seat\'s run wrote to the marker file (couriers only; the name is kept for every provider)' },
  },
})

// A courier whose seat never produced a verdict: it started none (its brief file is not the brief the script wrote, or no brief could be cut out of its transcript), or its run was killed.
const startedNoRun = (answer, reason) => answer?.verdict === 'failed' && answer.codexExit === -1 && String(answer.note ?? '').includes(reason)
export const isBriefMismatch = answer => startedNoRun(answer, BRIEF_MISMATCH)
export const isHung = answer => Object.values(SEATS).some(seat => startedNoRun(answer, hungNote(seat)))
export const isNoBriefRecord = answer => startedNoRun(answer, NO_BRIEF_RECORD)

// One failure text stays short in the round's reason; the two texts of a retried reviewer fit together.
export const shortened = (note, limit = 300) => { const text = String(note || 'no note').trim(); return text.length > limit ? `${text.slice(0, limit)}…` : text }

// One classifier for every review round: every started review must return, and verdict and findings must agree.
export function classify(results, expected, reviewerErrors) {
  const got = results.filter(Boolean)
  if (got.length !== expected) return { state: 'failed', reason: `${expected - got.length} review(s) returned nothing` + (reviewerErrors.length ? `: ${reviewerErrors.map(message => shortened(message)).join(' | ')}` : '') }
  const failures = got.filter(v => v.verdict === 'failed' && !v.limit)
  if (failures.length) {
    // Brief mismatch: a courier that twice wrote a different brief is a slip of the courier, not a verdict, and the head resumes the round.
    // Hung: a Codex run that was killed twice; the head resumes the round and the review never moves to another model.
    // No brief record: the host's transcript layout, which a resume would meet again.
    const slips = [['brief-mismatch', isBriefMismatch], ['hung', isHung], ['no-brief-record', isNoBriefRecord]]
    const slip = slips.find(([, isSlip]) => failures.every(isSlip))
    if (slip) return { state: slip[0], reason: failures.map(v => shortened(v.note, 700)).join(' | ') }
  }
  if (failures.length) {
    const reportPaths = got.filter(v => v.verdict === 'failed' && v.reportPath).map(v => v.reportPath)
    return { state: 'failed', reason: failures.map(v => shortened(v.note, 700)).join(' | ') + (reportPaths.length ? '; read the report ' + reportPaths.join(' and ') : '') }
  }
  if (got.some(v => v.verdict === 'architectural')) return { state: 'architectural' }
  // An evidenced blocking finding outranks its label (APPROVE with a finding counts as REVISE); a REVISE with nothing to fix stays broken, which catches a courier's placeholder.
  const emptyRevise = got.find(v => v.verdict === 'REVISE' && v.blocking.length === 0)
  if (emptyRevise) {
    const readHint = emptyRevise.reportPath ? '; read the report ' + emptyRevise.reportPath : ''
    return { state: 'failed', reason: 'a REVISE verdict came without any blocking finding' + readHint }
  }
  if (got.some(v => v.limit)) return { state: 'limited' }
  return { state: got.some(v => v.blocking.length > 0) ? 'revise' : 'approve' }
}

// What the lane records of one result that came back: its history entry, the final gate's round when the gate ran to the end, and the follow-ups it raised at the reviewed tip.
export function recordOf(A, reviewer, result) {
  const blocking = result.blocking
  const reportPath = result.reportPath || ''
  // An evidenced blocking finding outranks the label, as classify counts it: the record never states an approval of a tip with an open finding.
  const verdict = result.verdict === 'APPROVE' && blocking.length > 0 ? 'REVISE' : result.verdict
  return {
    history: { after: A.after, by: reviewer.key, tip: A.tip, verdict, blocking: blocking.map(f => f.where), reportPath, ...(result.claimDecided && { claimDecided: result.claimDecided }) },
    gateRounds: reviewer.isGate && !result.limit ? [{ after: A.after, verdict, blocking, reportPath, tip: A.tip }] : [],
    followups: result.followups.map(f => ({ ...f, stage: VERDICT_STAGES[reviewer.key], tip: A.tip })),
  }
}

// aco's scope check decides the claim, so every claim finding leaves the blocking findings; a round it alone made REVISE becomes APPROVE.
export function withoutDecidedClaim(answer) {
  const isDecided = f => f.kind === 'claim'
  const decided = answer.blocking.filter(isDecided)
  if (!decided.length) return answer
  const blocking = answer.blocking.filter(f => !isDecided(f))
  const verdict = answer.verdict === 'REVISE' && !blocking.length ? 'APPROVE' : answer.verdict
  return { ...answer, verdict, blocking, claimDecided: decided.map(f => f.where) }
}
