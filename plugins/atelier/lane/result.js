// How a run ends and the next run it hands the head: the stops, the run forms they name and the result they return.

import { sameCommit } from './commit.js'
import { foldedFollowups, openFollowups, raisedBeforeTip } from './followup.js'
import { A, OPERATOR_WORD, PULL_RUN, ROUTING, run } from './run.js'
import { sampledView } from './sampled.js'
import { addRecord, beginSegment, closeSegment, recordView, RECORD_VIEW_KEYS } from './segment.js'
import { settleTesterAtStop, testPending } from './test.js'

export const refusedAddReason = (problem, wouldHaveEnded) => `aco did not store this run's record on the claim: ${problem}. The run would have ended ${wouldHaveEnded}`

// An open result past the input checks leaves the head either a resume or an abandon; a release reads the runs stored on the claim, and a claim without one records no per-stage counts, risk or misses, only outcome and wall time.
const abandonActions = (item) => [`to abandon the lane instead, run \`aco release ${item} --abandoned REASON\``]

const NO_BLOCKED_REASON = 'the agent reported blocked without a reason'
export const blockedReasonOf = (answered) => answered.blockedReason ?? NO_BLOCKED_REASON
const GO_ON_LINE = 'to go on, start a new run whose build, pr, tip, deltaFrom, answers, fixFirst, foldIn and land are those in resume and no others, with every other argument as before; first do what the reason and the actions above ask'
// A resume that is no build and has no tip is a blocked fixer's: its answer reads no tip, so the line asks for the branch's current head.
const asksForTip = (resume) => !resume.build && !resume.tip
// The run form that names a resume: a pull request exists only once the lane has opened one, so a run before that continues at its tip alone.
export const runForm = (resumeTip = run.tip) => run.pr ? `pr ${run.pr} and tip ${resumeTip}` : `tip ${resumeTip}`
export const runFormKeys = () => run.pr ? 'pr and tip' : 'tip'
// The head's approval of the tip it looked at: the same arguments again with land, which lands it and ends the lane.
export const landingRunText = () => `land by starting the landing run: a new run with land true, pr ${run.pr} and tip ${run.tip} and every other argument as before, except build, fixFirst, foldIn, deltaFrom and answers`
export const goOnAction = ({ resume, noResume }) => {
  if (!resume) return `no new run continues this lane yet: ${noResume}`
  return asksForTip(resume) ? `${GO_ON_LINE}; add the branch's current head as tip, since a blocked answer reads none` : GO_ON_LINE
}

// An open result ends as its caller asked, unless aco refused to store its record: then it hands the lane to the head at the record stage, without the landing actions it carried.
// An awaiting-head end, or an end that carries a resume, names how the head goes on (its extra already holds a resume or a noResume) after the stop's own actions, and the abandon actions close the list.
function openEnd({ status, stage, extra, refusedAdd, abandon }) {
  const kept = { ...extra }
  if (refusedAdd) delete kept.requiredHeadActions
  const cause = `: ${extra.reason}`
  const end = refusedAdd
    ? { status: 'awaiting-head', stage: 'record', extra: { ...kept, reason: refusedAddReason(refusedAdd, `${status} at stage ${stage}${cause}`) } }
    : { status, stage, extra }
  const actions = [...(end.extra.requiredHeadActions ?? []), ...(end.status === 'awaiting-head' || end.extra.resume ? [goOnAction(end.extra)] : []), ...abandon]
  return { ...end, extra: { ...end.extra, ...(actions.length && { requiredHeadActions: actions }) } }
}

const gateUnseenView = () => run.gateUnseen ? { gateUnseen: { ...run.gateUnseen, tip: run.tip } } : {}
// The one owner of the next run's form: the arguments that replace this run's build, pr, tip, deltaFrom, answers, fixFirst, foldIn and land as a whole (lane.md, Awaiting-head results).
// A stop names only what its next review would have been told: its batch as fixFirst or foldIn, its delta as deltaFrom with the answers that go with it; without them the next run reviews the whole lane.
// A deltaFrom at the tip with no batch is the pull run, which only a stop that names it (pullRun) hands on; a blocked fixer's answer reads no tip, so its resume has none.
export function resumeOf(next) {
  if (!run.tip) return { build: A.build }
  const resumeTip = next.tip ?? run.tip
  const hasBatch = Boolean(next.fixFirst?.length || next.foldIn?.length)
  const deltaFrom = hasBatch || next.withoutTip || next.pullRun || !sameCommit(next.deltaFrom, resumeTip) ? next.deltaFrom : undefined
  return Object.fromEntries(Object.entries({ pr: run.pr ?? run.branchPull, tip: next.withoutTip ? undefined : resumeTip, fixFirst: next.fixFirst, foldIn: next.foldIn, deltaFrom, answers: next.answers, land: next.land }).filter(([, value]) => value && value.length !== 0))
}
// What a stop before any work hands back: the run's own arguments again. A build run has run its builder by every stop that calls it, so it resumes at tip, and at pr and tip once the pull request is open.
export const headsRunForm = () => A.build ? {} : { tip: A.tip, deltaFrom: A.deltaFrom, answers: A.answers, fixFirst: A.fixFirst, foldIn: A.foldIn, land: A.land, ...(PULL_RUN && { pullRun: true }) }
const claudeLimitResetText = () => run.claudeLimit.resetsAt ? 'The account resets ' + run.claudeLimit.resetsAt + '.' : 'The error names no reset time.'
export const claudeLimitReason = (stage) =>
  `a Claude agent hit its usage limit at stage ${stage}; the lane never moves a role to another model or provider. ${claudeLimitResetText()} After the reset`
const claudeLimitOwnReason = (extra) => ' The stage\'s own reason: ' + extra.reason
// How the head goes on from an end, the one place that decides it: a resume from what the stop passes as next, or the noResume it names.
// An awaiting-head end carries exactly one of them; another end carries a resume only when its stop passes next. An end that aco's refused add turned into awaiting-head and no stop continues says so in its noResume.
const withNextRun = (status, stage, { next, ...extra }, refusedAdd) => {
  if (extra.noResume) return extra
  if (next || status === 'awaiting-head') return { ...extra, resume: resumeOf(next ?? {}) }
  return refusedAdd ? { ...extra, noResume: `the lane ended ${status} at stage ${stage}, which no single run continues; the head reads the reason and decides first` } : extra
}
// The host cuts a long result and keeps the rest in a file, so the fields the head acts on come first and the echoed routing and the long history last.
const RESULT_KEYS_FIRST = new Set(['status', 'stage', 'reason', 'requiredHeadActions', 'resume', 'noResume', 'pr', 'tip', 'followups', 'raisedBeforeTip', 'folded', 'disputed', ...RECORD_VIEW_KEYS])
const RESULT_KEYS_LAST = new Set(['routing', 'history'])
export const resultInOrder = (result) => {
  const middle = Object.keys(result).filter(key => !RESULT_KEYS_FIRST.has(key) && !RESULT_KEYS_LAST.has(key))
  return Object.fromEntries([...RESULT_KEYS_FIRST, ...middle, ...RESULT_KEYS_LAST].filter(key => key in result).map(key => [key, result[key]]))
}
// The one list of the fields a run's result carries, for every end: head is how it ends, tail what only that end adds, followups those still open.
export const runResult = (head, followups, tail) => resultInOrder({
  ...head, pr: run.pr, tip: run.tip, spent: run.spent, routing: ROUTING, ...(OPERATOR_WORD && { operatorWord: OPERATOR_WORD }), ...recordView(), history: run.history,
  followups, raisedBeforeTip: raisedBeforeTip(followups), folded: foldedFollowups(), disputed: run.disputed, ...gateUnseenView(), ...sampledView(), ...tail,
})
export const openResult = async (status, stage, extra = {}) => {
  if (status === 'failed' && run.claudeLimit) return openResult('awaiting-head', stage, { ...extra, claudeLimit: run.claudeLimit, next: { fixFirst: extra.lastBlocking, ...(stage === 'input' && headsRunForm()), ...extra.next }, reason: `${claudeLimitReason(stage)} start a new run with the arguments in resume.${claudeLimitOwnReason(extra)}` })
  const { unusable, ...tester } = await settleTesterAtStop()
  // A lane stopped by the Claude usage limit stores nothing more, since the add relay is a Claude agent too.
  const refusedAdd = run.claudeLimit ? null : await addRecord()
  const { status: endStatus, stage: endStage, extra: endExtra } = openEnd({ status, stage, extra: withNextRun(status, stage, extra, refusedAdd), refusedAdd, abandon: stage === 'input' ? [] : abandonActions(A.item) })
  return runResult({ status: endStatus, stage: endStage }, openFollowups(), { ...tester, ...endExtra, ...(unusable && { reason: [endExtra.reason, unusable].filter(Boolean).join('; ') }) })
}

// The reason names the deltaFrom the resume holds, so the two never differ.
export function newRunOf(next) {
  const { deltaFrom } = resumeOf(next)
  const withDelta = deltaFrom ? ` and deltaFrom ${deltaFrom}` : ''
  return `a new run with ${runFormKeys()}${withDelta}`
}

// The run's first segment did none of its work, so its stop hands the run's own arguments back; a later one hands back its resume form (tip, and pr once open) with the batch it was about to fix, never a delta.
export async function beginRun(startTip, batch = {}) {
  const refused = await beginSegment(startTip)
  if (!refused) return null
  const unstored = refused.firstSegment ? 'this run on the claim, so the run did none of its work' : 'the next stored run of this lane run on the claim, so the run stopped before its next stage'
  return await openResult('awaiting-head', 'record', { reason: `aco did not begin ${unstored}: ${refused.problem}`, next: refused.firstSegment ? headsRunForm() : batch })
}
// Stores the segment a proven point ends; returns the result that stops the lane, or null when it goes on.
export async function storeProvenPoint() {
  const refusedAdd = await closeSegment()
  if (refusedAdd) return await openResult('awaiting-head', 'record', { reason: refusedAddReason(refusedAdd, `by going on past the proven point at ${run.tip}`) })
  // A tester still running is work to come: its answer needs a begun segment, and a run killed meanwhile must leave one with no record.
  return testPending() ? await beginRun() : null
}
