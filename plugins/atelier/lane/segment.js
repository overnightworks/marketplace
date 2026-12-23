// A run stores its stages on the claim as segments: a segment is one aco run, the span of the run's stages between two proven points (a review that approves the tip, a gate that approves it on a material lane, the tester's pass).
// aco sums the counts and joins the verdicts over the stored runs, so each segment's record holds only its own slice of the history for the verdicts and the --ran stages, and the run's counts since the segment's start; the approvals of the earlier segments stay in the history.
// The first segment begins with the run. A later one begins right before its first stage, or at once when a tester still runs, so a run that stops at a proven point, or ends after a CI finding with no fixer, leaves no begun run without a record, and a run killed in the middle of a segment leaves one, which aco counts as lost.
let began = null  // set once aco lane-record begin ran for a segment, so the records go to the claim, where landing and release read them: what its read of the stored runs found
let firstBegan = null  // the read of the run's first begin: the earlier runs' approvals and the gap the misses of every segment's record are judged by, never the later reads that hold this run's own approvals
const startedStages = { build: false, review: false, test: false }  // the stages the open segment started that the history does not show yet
let segmentNumber = 1
let segmentBegun = false  // the open segment has begun on the claim and is not added yet
let segmentStartTip = null  // the tip the open segment begins at: the previous segment's end tip, none for the first segment of a build
let segmentFrom = { history: 0, fixRoles: 0, fixRounds: zeroCounts() }  // what the run held when the open segment started
let addAttempted = false  // aco lane-record add runs once per segment
let resumes = 0  // the times an add found its run id held by an entry of the stopped run, each one a new base id
let lastStored = null  // the last record file aco stored, which the result names

const fixRolesRun = []  // the role of each fixer that ran, in order
const fixRoundsByStage = zeroCounts()  // the stage whose findings each fix round answered
// One fix round under the stage whose findings it answers, run by a fixer of this role.
function countFixRound(stage, role) {
  fixRoundsByStage[stage]++
  fixRolesRun.push(role)
}

const segmentRunIdNow = () => segmentRunId(resumes ? resumedRunId(run.runId, resumes) : run.runId, segmentNumber)
// A tester that has not answered belongs to the segment its answer lands in, so it counts as started only once it is judged.
const segmentSlice = () => ({ history: run.history.slice(segmentFrom.history), fixRole: fixRolesRun.slice(segmentFrom.fixRoles).at(-1) ?? null, testStarted: startedStages.test && !pendingTest, builderRan: startedStages.build, reviewStarted: startedStages.review })
// The stages the open segment started, in aco's order; a segment that started none (the run ending after a CI finding read at a proven point, with no fixer) stores nothing, since aco takes no empty --ran and a stage that did not run is never claimed.
const stagesStarted = () => stagesRan(segmentSlice())

// The counts are the run's up to now minus its up to the segment's start, so the segments sum to the unsplit run's figures.
const segmentRecord = () => laneRecord({ routing: ROUTING, ...segmentSlice(), history: run.history, since: segmentFrom.history, fixRounds: fixRoundsSince(fixRoundsByStage, segmentFrom.fixRounds), risk: MATERIAL ? 'material' : 'normal', experiment: A.experiment, sample: recordedSample(), recut: A.recut === true, earlier: firstBegan })
// The first segment begins right after the run's input checks (the branch check, or the sync and, unless it starts at a fixer, the scope check), a later one right before its first stage; a refused begin ends the run, since nothing is stored for the segment.
// The run's first segment did none of its work, so its stop hands the run's own arguments back; a later one hands back its resume form (tip, and pr once open) with the batch it was about to fix, never a delta.
async function beginRun(startTip = segmentStartTip, batch = {}) {
  if (segmentBegun) return null
  const runId = segmentRunIdNow()
  const begun = await beganRun({ item: A.item, runId, startTip, facts: laneFacts() }, printedLine, relay)
  const unstored = segmentNumber === 1 ? 'this run on the claim, so the run did none of its work' : 'the next stored run of this lane run on the claim, so the run stopped before its next stage'
  if (begun.problem) return await openResult('awaiting-head', 'record', { reason: `aco did not begin ${unstored}: ${begun.problem}`, next: segmentNumber === 1 ? headsRunForm() : batch })
  began = begun.read
  firstBegan ??= begun.read
  segmentBegun = true
  return null
}
// The open segment's record goes to the claim once, with the stages the segment started; aco takes no empty --ran, so a begun segment that started no stage stores nothing and runs no relay.
// A refusal that the run id holds another entry (the stopped run stored it before the resume) begins the segment under a new run id at the stored entry's end tip (a stored entry begun and never added gives its start tip), so the new entry follows it when it ended, and adds there; the stored entry stays and the run goes on.
async function addRecord() {
  if (!segmentBegun || addAttempted || approvesRevisedTip(run.history)) return null
  const ran = stagesStarted()
  if (!ran.length) return null
  addAttempted = true
  const file = `${A.scratch}/lane-record.json`
  const first = await addUnderRunId(ran, { file, record: segmentRecord() })
  const { problem } = first
  if (first.reason !== ENTRY_CONFLICT) return problem
  const segmentRunIdBefore = segmentRunIdNow()
  resumes++
  const stored = await storedEndTip({ item: A.item, runId: segmentRunIdBefore, facts: laneFacts() }, printedLine, relay)
  if (stored.problem) return `${problem}; ${stored.problem}`
  const claim = { item: A.item, runId: segmentRunIdNow(), startTip: stored.startTip, facts: laneFacts() }
  const begun = await beganRun(claim, printedLine, relay)
  if (begun.problem) return `${problem}; beginning the segment again under run ${claim.runId} failed: ${begun.problem}`
  began = begun.read
  return (await addUnderRunId(ran, { file })).problem
}
// A refusal because the stored runs changed since aco read them stands for a run that needs a resume, not for a record aco could not store.
const addUnderRunId = async (ran, { file, record }) => {
  const runId = segmentRunIdNow()
  const relayed = await relay(addRequest({ item: A.item, runId, file, tip: run.tip, ran, facts: laneFacts(), record, worktree: A.worktree }))
  const problem = storeProblem('add', relayed, printedLine, { item: A.item, runId })
  const reason = relayed?.values?.add?.reason
  if (!problem) lastStored = file
  return { problem: problem && reason === RUNS_CHANGED ? `the stored runs changed after aco read them, so this run needs a resume: ${problem}` : problem, reason }
}
// A proven point adds the open segment, ending at the tip, and the next segment starts from that tip; a segment that started no stage since the last point stores nothing.
async function storeProvenPoint() {
  const refusedAdd = await addRecord()
  if (refusedAdd) return await openResult('awaiting-head', 'record', { reason: refusedAddReason(refusedAdd, `by going on past the proven point at ${run.tip}`) })
  segmentNumber++
  segmentBegun = false
  addAttempted = false
  segmentStartTip = run.tip
  segmentFrom = { history: run.history.length, fixRoles: fixRolesRun.length, fixRounds: { ...fixRoundsByStage } }
  Object.assign(startedStages, { build: false, review: false, test: Boolean(pendingTest) })
  // A tester still running is work to come: its answer needs a begun segment, and a run killed meanwhile must leave one with no record.
  return pendingTest ? await beginRun() : null
}
