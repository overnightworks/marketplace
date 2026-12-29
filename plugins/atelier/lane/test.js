import { sameCommit } from './commit.js'
import { agentAnswer } from './limit.js'
import { approvedOn, passedOn } from './record.js'
import { RECORDING_RESULT, recordingPlan, recordingTesterFacts } from './recording.js'
import { E2E_NONE, run } from './run.js'
import { listFindings } from './schemas.js'
import { scratchFacts } from './scratch.js'
import { DESIGN_RESULT, designRecord } from './surface.js'
import { relativeAnswer } from './where.js'

export const TESTER_CI_PROOF_RULE = `Drive only the cells no named CI test proves; for every cell you skip, name the CI test that proves it, judge that test against the cell and mark the cell held or failed on that reading.`
// The tested tip's own check runs are the only reading of a CI test: an older tip's runs say nothing about this one.
const testerCiTipRule = (repoApi, tip) => `Read a CI test's result only from the check runs of the tip you test, \`gh api ${repoApi}/commits/${tip}/check-runs --paginate\`, never from an older commit's run; a cell whose CI test has no completed run at ${tip} you drive yourself or mark it not driven, and never mark it failed on another commit's run.`
// A tester that starts after the CI read has its finished state in the brief and waits on no check.
const testerCiReadRule = (ciRead, pr, repoFlag) => `${ciRead} Never watch or poll a check: list the checks once with \`gh pr checks ${pr}${repoFlag} --json name,bucket,link\`, never with --watch, and read each log you need once.`
export const TESTER_PREPARE_RULE = `Prepare and check everything that needs no server or browser first (build the page, install dependencies, start a throwaway database), because a setup that fails inside probe-run spends your turn; wrap only the drive in \`probe-run\`, which waits for room on the machine and ends the stack at the cap, both as \`probe-run\` states them.`
export const TESTER_PROBE_BUSY_RULE = `If probe-run exits 75 (it ends without starting the stack because the machine had no room within the wait), return verdict failed with lockBusy true instead of guessing.`
// A fixer edits the lane worktree while the tester runs, so the tester measures a checkout of its own at the tip and removes it after its step.
const testerTreePrefix = (worktree, tag, n) => `${worktree}-${tag}-e2e-${n}-`
const testerTreeRule = (worktree, tag, n, tip) => `This overrides the lines above that tell you to run from inside the worktree and never to check out a commit or detach HEAD: never measure ${worktree}, because a fixer may edit it while you run, and the detached tree below is yours to make. Make your own tree first: \`tree=$(mktemp -d ${testerTreePrefix(worktree, tag, n)}XXXXXX) && git -C ${worktree} worktree add --detach "$tree" ${tip}\`, run every command of your drive from $tree, build the repository's environment there with its own sync command, and name every finding's where relative to the repository root. ` +
  `Before anything else run \`git -C "$tree" status --porcelain\` and \`git -C "$tree" rev-parse HEAD\`: when the status prints anything or HEAD is not ${tip}, measure nothing and return verdict failed with refusal naming what you saw. ` +
  `Run the same two commands again immediately before you report, after your last command: when the status prints anything (a drive that edited a tracked file, an unreverted mutation included) or HEAD is not ${tip}, return verdict failed with refusal naming what you saw and no findings. Otherwise return testedTip, the HEAD of $tree when you report. After your step remove the tree with \`git -C ${worktree} worktree remove --force "$tree"\`, also when you stop early.`
export const TESTER_FIX_RECHECK_SCOPE_RULE = `Mark a new finding against the lane's whole diff, \`git diff origin/main...HEAD\`, not the fix range.`
export const TESTER_DRIVE_BOUND_RULE = `Drive what "What to drive" names and the neighbouring cases your setup for it already reaches; an idea that needs a setup or a generator of its own (a generated matrix, a comparison over the whole base) goes into one follow-up and is never driven.`
// A material lane's re-test repeats the whole drive; on any other lane an isolated fix is driven where it can have changed something.
export const TESTER_FULL_RETEST_RULE = `Judge whether the repair holds and opened nothing new, and still drive the real flow in full.`
export const testerIsolatedRetestRule = (from) => `Judge whether the repair holds and opened nothing new. If \`git rev-list --merges --count ${from}..HEAD\` prints 0, drive again each finding above, every case the files of \`git diff --name-only ${from}..HEAD\` can have changed (names only; the diff stays unread) and the main flow once, and return only the cells you drove: the earlier round's cells stand at ${from}. Otherwise drive the real flow in full.`
const testerRetestRule = (materialRisk, from) => materialRisk ? TESTER_FULL_RETEST_RULE : testerIsolatedRetestRule(from)
// Runs the explorative end-to-end tester of one pull request tip, with a fallback agent, and returns its answer with the history entry, the follow-ups at the tested tip and the reason an empty verdict is unusable; the lane judges the rest itself.
export async function laneTest(A) {
  const { pr, tip } = A
  const names = { scratch: A.scratch, tag: A.tag, n: A.n }

  // An end without a result is a null the lane reports.
  const agentOrNull = (prompt, opts) => agentAnswer(`${A.delegatedLine}\n${prompt}`, opts)

  const E2E = testerSchema(A)

  function explore() {
    const fixRange = A.fixRange && `This is a delta re-check of a fix: the fix is \`git diff ${A.fixRange.from}..HEAD\` and answers these findings of your earlier round:\n${A.fixRange.findings}\n` +
      `${testerRetestRule(A.materialRisk, A.fixRange.from)} ${TESTER_FIX_RECHECK_SCOPE_RULE}\n\n`
    const prompt =
      `${A.laneFacts}\nYou test PR #${pr} at its lane tip ${tip} through the real entry point, like a curious user, before it lands. ` +
      `Run the lane's code, not the installed tool. ${testerTreeRule(A.worktree, A.tag, A.n, tip)} What to drive:\n${A.e2e}\n\nContract:\n${A.contract}\n\n${fixRange || ''}${A.blockingLine}${A.surfaceFacts}${A.surfaced ? recordingTesterFacts(names) : ''}\n` +
      `For every blocking finding give a scenario name in where, unique within your report, the command that shows it in repro, and — when it can be automated stably — a failing test draft ` +
      `under your scratch path in testDraft (a live or UI case stays a manual proof; leave testDraft empty then). ` +
      `${scratchFacts(A.scratch)} For any server, browser or E2E run load the atelier:explorative-testing skill and follow its Probe stack section; use a free port above 8790 and keep your pid files in your directory. ` +
      `Never touch another session's server. ` +
      `${TESTER_DRIVE_BOUND_RULE} ` +
      `${TESTER_CI_PROOF_RULE} ${testerCiTipRule(A.repoApi, tip)} ` +
      `${A.ciRead ? testerCiReadRule(A.ciRead, pr, A.repoFlag) + ' ' : ''}` +
      `The state of a CI check (green, red, pending) is the CI step's to judge and never your finding; a CI test counts only as the proof of one of your cells. ` +
      `${TESTER_PREPARE_RULE} ` +
      `${TESTER_PROBE_BUSY_RULE} ` +
      `verdict is PASS with no blocking findings and FAIL with at least one. A PASS needs at least one held cell. Return every cell in cells, each with its command and exit; return evidencePath too, keep your evidence under evidencePath and remove your playground before you report.`
    return agentOrNull(prompt, { label: `e2e-${A.n}`, phase: 'Test and CI', schema: E2E, agentType: 'atelier:explorative-tester', ...A.routing })
      .then(r => r || agentOrNull(`Load the atelier:explorative-testing skill first.\n${prompt}`,
        { label: `e2e-${A.n}-fallback`, phase: 'Test and CI', schema: E2E, agentType: 'general-purpose', ...A.routing }))
  }

  // The lane adds the point of the run where it judges the answer, because fix rounds can pass while the tester works.
  function recordedAnswer(raw) {
    if (!raw) return raw
    const answer = relativeAnswer(raw, A.roots)
    const blocking = answer.blocking
    const design = designRecord(answer, A.surfaced, tip, A.roots)
    return {
      ...answer,
      recordingPlan: recordingPlan(answer, { onSurface: A.surfaced, names, tip, facts: A.laneFacts }),
      emptyVerdictReason: emptyVerdictReason(answer),
      historyEntry: { by: `e2e-${A.n}`, tip, verdict: blocking.length ? 'FAIL' : 'PASS', blocking: blocking.map(f => f.where), cells: answer.cells, reportPath: answer.evidencePath || '', ...design.entry },
      followups: [...answer.followups.map(f => ({ ...f, stage: 'test', tip })), ...design.followups],
    }
  }

  const answer = recordedAnswer(await explore())
  // The lane removes the tester's trees itself, because a tester that ends without a result never runs its own removal.
  const removed = await A.removeTesterTrees(testerTreePrefix(A.worktree, A.tag, A.n))
  const removal = removed?.values?.remove
  if (!removed || removed.problem || removal?.code !== 0) {
    const cause = removed?.problem || (removed ? 'exited ' + removal?.code + ': ' + removal?.err : 'returned no result')
    return { problem: `could not remove its trees: ${cause}` }
  }
  return answer
}

// The schema of the tester's answer.
function testerSchema(A) {
  return {
    type: 'object',
    required: ['verdict', 'blocking', 'followups', 'cells', 'testedTip'],
    properties: {
      verdict: { type: 'string', enum: ['PASS', 'FAIL', 'failed'] },
      blocking: { type: 'array', items: A.finding },
      followups: { type: 'array', items: A.followup },
      cells: {
        type: 'array', description: 'every cell you drove or chose not to drive; the head reads your verdict from here; scratch is only transport',
        items: { type: 'object', required: ['cell', 'result', 'command', 'exit'], properties: { cell: { type: 'string', description: 'what was driven' }, result: { type: 'string', enum: ['held', 'failed', 'not driven'] }, command: { type: 'string', description: 'the command or action' }, exit: { type: 'string', description: 'its exit code or observed outcome' } } },
      },
      evidencePath: { type: 'string' },
      testedTip: { type: 'string', description: 'the HEAD of your own tree when you report; empty when you refused' },
      refusal: { type: 'string', description: 'why you measured nothing or cannot vouch for it: your tree was not clean at the tip or not at the tip, at the start or when you report' },
      design: DESIGN_RESULT,
      recording: RECORDING_RESULT,
      lockBusy: { type: 'boolean', description: 'true when probe-run exited 75 without starting the stack because the machine had no room within the wait, and the live part could not run' },
    },
  }
}

// A blocking finding outranks a PASS label, as in the classifier of reviewverdict.js.
function emptyVerdictReason(answer) {
  if (answer.verdict === 'PASS' && !answer.cells.some(c => c.result === 'held')) return 'a PASS without driven cells: the tester named no held cell'
  if (answer.verdict === 'FAIL' && answer.blocking.length === 0) return 'a FAIL verdict came without any blocking finding'
  return ''
}

// The tester's state across rounds, assigned in this file only.
let testSettled = false
let pendingTest = null  // the tester started and not yet judged
let testBlocking = []  // the tester's findings, held until a fix batch takes them
let lastTestedTip = null  // the tip the last tester round that returned a verdict started on
let lastTestRaised = []  // the blocking findings that round raised, which the fix answers
let pendingTestTip = null
export function trackTest(startedOnTip, running) {
  testSettled = false
  pendingTestTip = startedOnTip
  pendingTest = running.then(e2e => {
    testSettled = true
    return e2e
  })
}
export const takePendingTest = () => pendingTest.then(e2e => {
  pendingTest = null
  return e2e
})
// Why the tester's answer cannot be used, or '' when it can; the one judge of an answer, for the stage and for an early stop.
export function unusableTesterReason(e2e) {
  if (e2e?.problem) return `the tester ${e2e.problem}`
  if (e2e?.refusal) return `the tester refused to measure its tree: ${e2e.refusal}`
  if (e2e?.testedTip && !sameCommit(e2e.testedTip, pendingTestTip)) return `the tester measured ${e2e.testedTip}, not the tip ${pendingTestTip} it was given`
  if (e2e?.verdict === 'failed' && e2e.lockBusy) return 'the load wait kept the tester from running: the machine had no room within the wait'
  if (!e2e || e2e.verdict === 'failed') return 'the tester returned no usable result'
  if (!e2e.testedTip) return 'the tester did not report the tip it measured'
  return e2e.emptyVerdictReason || ''
}
// A usable verdict joins the round state, the history and the follow-ups.
export function recordUsableTest(e2e, recording = null) {
  recordTestRound(e2e.blocking)
  run.history.push({ after: run.spent.total, ...e2e.historyEntry, ...(recording && { recording }) })
  run.followups.push(...e2e.followups)
}
// A run that stops waits for a tester still running: a usable verdict is recorded and its findings go to the result; any other answer comes back as `unusable` for the run's reason. With no tester running, the findings no fix batch took go to the result, and nothing is returned when none are held.
export async function settleTesterAtStop() {
  if (!pendingTest) return testBlocking.length ? { testerAtStop: { verdict: 'FAIL', blocking: testBlocking } } : {}
  const e2e = await takePendingTest()
  const unusable = unusableTesterReason(e2e)
  if (unusable) return { unusable }
  recordUsableTest(e2e)
  return { testerAtStop: { verdict: e2e.verdict, blocking: e2e.blocking } }
}
function recordTestRound(blocking) {
  testBlocking = blocking
  lastTestedTip = pendingTestTip
  lastTestRaised = blocking
}
export function takeTestBlocking() {
  const taken = testBlocking
  testBlocking = []
  return taken
}
// A round after a settled one, on a later tip, re-checks the fix range of the findings that round raised; a first round and a retry of one without a verdict carry none.
export const fixRangeOfTest = () => lastTestedTip && !sameCommit(lastTestedTip, run.tip) ? { from: lastTestedTip, findings: lastTestRaised.length ? listFindings(lastTestRaised) : '(none: the fix answers CI or review only)' } : undefined

// What other parts read of the tester: whether one runs, whether it has answered and the findings held for a fix batch.
export const testPending = () => Boolean(pendingTest)
export const testAnswered = () => testSettled
export const heldTestFindings = () => testBlocking
// Whether every finding of a fix batch is one the last tester round raised, on a tip other than the one the fixer gets.
export const raisedByTesterBefore = (findings, tip) => findings.every(finding => lastTestRaised.includes(finding)) && findings.length > 0 && !sameCommit(lastTestedTip, tip)
// Review and tester (when the run declares one) both passed on the tip, so a CI read that stays refused leaves only the check runs for the head to read.
export const provenOnTip = () => approvedOn(run.history, run.tip) && (E2E_NONE !== undefined || passedOn(run.history, run.tip))
