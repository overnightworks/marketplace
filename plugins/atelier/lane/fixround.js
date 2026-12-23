const FIX_DELTA_LEAD = `only this delta, the fixer's own commits: git log -p --first-parent --remerge-diff`
const RESUME_AT_FIXER_RULE = `a new run with the arguments in resume starts at the fixer and reviews only its commits`
// One fix round: the budget and no-progress stops, the fixer's relay, the acceptance of its tip and the scope check that follows.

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
  const named = (entry) => entry.finding === index + 1
  return !((answered.regression || []).some(entry => named(entry) && reportsFixed(entry)) || (answered.resolved || []).some(entry => named(entry) && (entry.evidence || '').trim()))
})

// What a fix round's commits answer: the findings (none for a follow-up batch), the fixer's proof notes and the fold-ins.
const answeredText = (blocking, foldIn, fixed) => `${blocking.length ? listFindings(blocking) : ''}${fixed.proofNotes}${foldInsInRange(foldIn, fixed.foldInDeclined, blocking.length ? undefined : '')}`

// Why no further fix round may start, or null while the budgets allow one and the findings still move.
// A spent budget hands the batch on at the delta its round starts from: the head's own for a carried batch, else the tip before the fixer.
async function fixRoundStop(batch, budgetKey) {
  const { blocking } = batch
  if (spent[budgetKey] >= B[budgetKey] || spent.total >= B.total) {
    const which = spent.total >= B.total ? 'total' : budgetKey
    return openResult(budgetKey === 'ci' ? 'ci-red' : 'unresolved', budgetKey, { reason: `${which} budget spent; ${RESUME_AT_FIXER_RULE}`, lastBlocking: blocking, next: travelsOn(batch) })
  }
  const repeated = noProgress(blocking)
  return repeated.length ? openResult('unresolved', budgetKey, { reason: 'a finding came back unchanged after its fix', lastBlocking: repeated }) : null
}

// The fixer's returned tip becomes the lane tip; it is unreviewed when the fixer committed anything. Returns whether it did.
function adoptFixerTip(fixed) {
  moveTip(fixed.tip)
  const committed = !fixed.unchanged
  history.push({ after: spent.total, by: 'fix', tip: fixed.tip, reviewed: !committed })
  return committed
}

// An answer given outside the tree commits nothing, and its re-check judges a new round, so it is not read as the same round's split verdict.
function takeFixerTip(fixed) {
  if (fixed.answeredOutside && fixed.unchanged) adoptFixerTip(fixed)
  else moveTip(fixed.tip)
}

// Takes the fixer's tip and names the delta the reviewers see next, or none when a clean merge of main was the whole fix.
async function acceptFix(fixed, blocking, foldIn) {
  if (fixed.outsidePaths.length) return { stop: await openResult('failed', 'fix', { reason: `the fixer reported paths outside the worktree: ${fixed.outsidePaths.join(', ')}` }) }
  takeFixerTip(fixed)
  if (fixed.touchesProduction) {
    markProductionTouched()
  }
  if ((fixed.unchanged && !fixed.answeredOutside) || (fixed.mergeOnly && !fixed.mergeResolvedLaneConflict)) {  // nothing of the lane changed to review: a clean merge of main answered the mergeable finding
    log(`fix ${spent.total}: no lane change to review`)
    return { range: null, proofNotes: '', gateAgain: false, touchesProduction: false }
  }
  const edited = fixed.answeredOutside ? fixed.outside.map(o => (o.foldIn ? 'fold-in ' + (foldIn[o.foldIn - 1]?.where ?? o.foldIn) : 'finding ' + o.finding) + ': ' + o.where).join('; ') : ''
  const conflicted = conflictedPathsOf(blocking)
  const mergeLines = mergeReading({ conflicted, merged: fixed.mergedPaths, mergedCut: fixed.mergedCut, generatedPaths: GENERATED.map(([path]) => path) })
  let delta = `${FIX_DELTA_LEAD} ${fixed.heldTip}..${fixed.tip} (main's clean changes are not shown; a lane edit inside a merge of main is)`
  if (fixed.answeredOutside) delta = `no commit changed: read live what the fixer edited outside the tree (${edited}), the item body with gh issue view ${A.item}${R} --json body --jq .body, ${pullBodyReading({ pr, repoFlag: R, pullBody: pullRequestBody() })} and an item comment with gh issue view ${A.item}${R} --comments`
  else if (fixed.mergeResolvedLaneConflict && !conflicted.length) delta = `only this delta: git diff ${fixed.heldTip}..${fixed.tip} (it includes a merge of main whose conflicts in this lane's files were resolved by hand)`
  const range = blocking.length ? `${delta}.${mergeLines} It answers these findings:\n${answeredText(blocking, foldIn, fixed)}`
    : `${delta}.${mergeLines} It answers these follow-ups:${answeredText(blocking, foldIn, fixed)}`
  log(`fix ${spent.total}: ${fixed.heldTip.slice(0, 7)}..${tip.slice(0, 7)}`)
  return { range, mergeLines, answeredOutside: fixed.answeredOutside, proofNotes: fixed.proofNotes, gateAgain: MATERIAL && fixed.touchesProduction, touchesProduction: fixed.touchesProduction }
}

// Only a docs finding is provably behaviour-neutral; the third fix round on is rework (fixRound counts the running round in spent.total before it asks).
function fixerRole(blocking, foldIn) {
  if (blocking.length > 0 && blocking.every(f => f.kind === 'docs') && !foldIn.length) return 'mechanical'
  return spent.total >= 3 ? 'rework' : 'fix'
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

// A fixer's amended proof text replaces the lane's own; once the pull request exists the lane is its one poster and patches it through the printer's screen. Returns the stop of a refused patch, else null.
async function adoptAmendedBody(answered) {
  const amended = answered.body?.trim()
  if (!amended) return null
  setProofBody(amended)
  return pr ? await patchPullRequestBody() : null
}

async function fixRound(blocking, source, round, budgetKey, carried, stage = budgetKey) {
  const tipBeforeFix = tip
  const foldIn = inPlaceFollowups()
  const batch = { blocking, foldIn, origin: scopeOrigin(carried, tipBeforeFix) }
  const stop = await fixRoundStop(batch, budgetKey)
  if (stop) return { stop }
  const beginStop = await beginRun(undefined, batchOf(batch))
  if (beginStop) return { stop: beginStop }
  spent[budgetKey]++
  spent.total++
  const role = fixerRole(blocking, foldIn)
  countFixRound(blocking.length ? stage : foldInStage(foldIn) ?? stage, role)
  phase('Fix')
  const nonce = `fix-${spent.total}-${tipBeforeFix}`
  const answeredPaths = [...new Set(blocking.map(f => findingPath(f.where)).filter(Boolean))]
  const answered = await relay({ label: `fix-${spent.total}`, phase: 'Fix', step: 'fix', relayArgs: [tipBeforeFix, pathsArgument(answeredPaths), A.branch, nonce], sentPaths: answeredPaths, nonce, answerKind: 'fix', agentOptions: { agentType: 'atelier:code-fixer', ...claudeRole(role) },
    facts: `${laneFacts()} ${driveFacts} ${scopeFacts} ${localCheckFacts} ${turnFacts('fix')}${surfaceFacts()}`, pr, pullBody: pullRequestBody(), tip, source, round, branch: A.branch, blocking: listFindings(blocking), findings: blocking.map(f => ({ ...f, kind: kindOf(f) })), foldIns: numberFoldIns(foldIn), foldInEntries: foldIn, productionPaths: A.productionPaths, flakeRerunUsed, carried: Boolean(carried), answers: A.answers })
  if (!answered || (claudeLimit && answered.problem)) return { stop: await checkpointOrFail('fix', tipBeforeFix, { reason: `the fixer returned no result; inspect ${A.worktree} for commits past ${tip} and uncommitted work, then start a new run with ${runFormKeys()} (and fixFirst for what is left)`, lastBlocking: blocking }, { blocking, carried, tipBeforeFix, foldIn }) }
  const early = await fixAnswerStop(answered, batch)
  if (early) return early
  const accepted = await acceptFix(answered, blocking, foldIn)
  if (accepted.stop) return unaccepted(answered, accepted.stop)
  history.push(...fixProofEntries(answered, blocking, spent.total))
  const { deltaFrom } = batch.origin
  const scopeStop = await pushAndCheckScope(`scope-${spent.total}`, fixRoundNext(batch, answered))
  if (scopeStop) return unaccepted(answered, scopeStop.stop)
  const bodyStop = await adoptAmendedBody(answered)
  if (bodyStop) return unaccepted(answered, bodyStop)
  // A clean merge of main alone carries no lane change, so it cannot carry a fold-in either; an unchanged tip carries
  // them only when the fixer proved each already satisfied. A stop of the scope step folds nothing in.
  if (accepted.range || answered.settled) recordFoldIns(foldIn, answered)
  return { ...accepted, foldIn, deltaFrom, checkpointMet: answered.checkpointMet, declinedBy: answered.foldInDeclined }
}
