// One fix round: the budget and no-progress stops, the fixer's relay, the acceptance of its tip and the scope check that follows.

// A finding that comes back unchanged after a fix meant for it is no progress; the second return stops the lane.
// A conflict with main or a missing CI run is a new event each time, never the same finding; a CI failure is the same
// only when its evidence (the failing log tail) repeats, because a courier's text for two different failures can match.
// Log tails often carry timestamps, so this rarely fires for CI; the ci budget is the real stop there.
const progressKey = (f) => isCiCheckFinding(f) ? `${f.where}::${f.evidence}` : findingKey(f)
function noProgress(blocking) {
  const counted = blocking.filter(f => f.where !== MERGEABLE_WHERE && f.where !== CHECKS_WHERE)
  const repeated = counted.filter(f => (seen.get(progressKey(f)) || 0) >= 1)
  counted.forEach(f => seen.set(progressKey(f), (seen.get(progressKey(f)) || 0) + 1))
  return repeated
}

// Why no further fix round may start, or null while the budgets allow one and the findings still move.
async function fixRoundStop(blocking, budgetKey) {
  if (spent[budgetKey] >= B[budgetKey] || spent.total >= B.total) {
    const which = spent.total >= B.total ? 'total' : budgetKey
    return openResult(budgetKey === 'ci' ? 'ci-red' : 'unresolved', budgetKey, { reason: `${which} budget spent; a new run with the arguments in resume starts at the fixer and reviews only its commits`, lastBlocking: blocking, resume: { ...claudeLimitResume('fix', { lastBlocking: blocking }), deltaFrom: tip } })
  }
  const repeated = noProgress(blocking)
  return repeated.length ? openResult('unresolved', budgetKey, { reason: 'a finding came back unchanged after its fix', lastBlocking: repeated }) : null
}

const folded = new Map()  // follow-up key -> the follow-up, with the tip of the accepted fix that folded it in
const declined = new Map()  // follow-up key -> the reason the fixer gave for leaving it; it stays open and no fixer is handed it again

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
  const declinedBy = fixed.foldInDeclined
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
  let delta = `only this delta, the fixer's own commits: git log -p --first-parent --remerge-diff ${fixed.heldTip}..${fixed.tip} (main's clean changes are not shown; a lane edit inside a merge of main is)`
  if (fixed.answeredOutside) delta = `no commit changed: read live what the fixer edited outside the tree (${edited}), the item body with gh issue view ${A.item}${R} --json body --jq .body, the pull request body with gh pr view ${pr}${R} --json body and an item comment with gh issue view ${A.item}${R} --comments`
  else if (fixed.mergeResolvedLaneConflict && !conflicted.length) delta = `only this delta: git diff ${fixed.heldTip}..${fixed.tip} (it includes a merge of main whose conflicts in this lane's files were resolved by hand)`
  const range = blocking.length ? `${delta}.${mergeLines} It answers these findings:\n${listFindings(blocking)}${fixed.proofNotes}${foldInsInRange(foldIn, declinedBy)}`
    : `${delta}.${mergeLines} It answers these follow-ups:${fixed.proofNotes}${foldInsInRange(foldIn, declinedBy, '')}`
  log(`fix ${spent.total}: ${fixed.heldTip.slice(0, 7)}..${tip.slice(0, 7)}`)
  return { range, mergeLines, answeredOutside: fixed.answeredOutside, proofNotes: fixed.proofNotes, gateAgain: MATERIAL && fixed.touchesProduction, touchesProduction: fixed.touchesProduction }
}

// Only a docs finding is provably behaviour-neutral; the third fix round on is rework (fixRound counts the running round in spent.total before it asks).
function fixerRole(blocking, foldIn) {
  if (blocking.length > 0 && blocking.every(f => f.kind === 'docs') && !foldIn.length) return 'mechanical'
  return spent.total >= 3 ? 'rework' : 'fix'
}

// A carried batch starts from the head's deltaFrom; any other batch from the tip before its fixer ran.
function scopeOrigin(carried, tipBeforeFix) {
  if (carried) return { deltaFrom: A.deltaFrom, note: 'The batch was carried over from an earlier run, so the paths may come from earlier commits rather than its fixer; the git log shows which.' }
  return { deltaFrom: tipBeforeFix, note: 'The tip carries fix commits no reviewer has seen.' }
}

function recordFoldIns(foldIn, answered) {
  for (const f of foldIn) {
    if (Object.hasOwn(answered.foldInDeclined, f.where)) declined.set(findingKey(f), answered.foldInDeclined[f.where])
    else folded.set(findingKey(f), { ...f, tip: answered.tip, ...(answered.foldInEvidence[f.where] && { evidence: answered.foldInEvidence[f.where] }) })
  }
}

async function fixRound(blocking, source, round, budgetKey, carried, stage = budgetKey) {
  const tipBeforeFix = tip
  const stop = await fixRoundStop(blocking, budgetKey)
  if (stop) return { stop }
  const beginStop = await beginRun()
  if (beginStop) return { stop: beginStop }
  spent[budgetKey]++
  spent.total++
  const foldIn = inPlaceFollowups()
  fixRoundsByStage[blocking.length ? stage : foldInStage(foldIn) ?? stage]++
  phase('Fix')
  const role = fixerRole(blocking, foldIn)
  fixRolesRun.push(role)
  const nonce = `fix-${spent.total}-${tipBeforeFix}`
  const answeredPaths = [...new Set(blocking.map(f => findingPath(f.where)).filter(Boolean))]
  const answered = await relay({ label: `fix-${spent.total}`, phase: 'Fix', step: 'fix', relayArgs: [`'${tipBeforeFix}'`, `'${pathsArgument(answeredPaths)}'`, `'${nonce}'`], sentPaths: answeredPaths, nonce, requiredKeys: ['head', 'parents', 'main'], answerKind: 'fix', agentOptions: { agentType: 'atelier:code-fixer', ...claudeRole(role) },
    facts: `${laneFacts} ${driveFacts} ${rescopeFacts} ${localCheckFacts} ${turnFacts('fix')}${surfaceFacts()}`, pr, tip, source, round, branch: A.branch, blocking: listFindings(blocking), findings: blocking.map(f => ({ ...f, kind: kindOf(f) })), foldIns: numberFoldIns(foldIn), foldInEntries: foldIn, productionPaths: A.productionPaths, flakeRerunUsed, carried: Boolean(carried), answers: A.answers })
  if (!answered || (claudeLimit && answered.problem)) return { stop: await checkpointOrFail('fix', tipBeforeFix, { reason: `the fixer returned no result; inspect ${A.worktree} for commits past ${tip} and uncommitted work, then start a new run with pr and tip (and fixFirst for what is left)`, lastBlocking: blocking }, { blocking, carried, tipBeforeFix, foldIn }) }
  const early = await fixAnswerStop(answered, blocking, foldIn, tipBeforeFix)
  if (early) return early
  const accepted = await acceptFix(answered, blocking, foldIn)
  if (accepted.stop) return unaccepted(answered, accepted.stop)
  history.push(...fixProofEntries(answered, blocking, spent.total))
  const { deltaFrom, note } = scopeOrigin(carried, tipBeforeFix)
  const scopeStop = await pushAndCheckScope(`scope-${spent.total}`, { note, deltaFrom })
  if (scopeStop) return unaccepted(answered, scopeStop.stop)
  // A clean merge of main alone carries no lane change, so it cannot carry a fold-in either; an unchanged tip carries
  // them only when the fixer proved each already satisfied. A scope stop folds nothing in.
  if (accepted.range || answered.settled) recordFoldIns(foldIn, answered)
  return { ...accepted, foldIn, deltaFrom, checkpointMet: answered.checkpointMet, declinedBy: answered.foldInDeclined }
}
