// How a fix round ends without an accepted fix: the stop and hand-over answers the fixer can return.

// The head settles a finding in a body with the tip unchanged: the one run lane.md names, which a resume that carries the fixed findings too cannot give.
const BODY_SETTLED_ACTION = 'a finding you settle in the item body or the pull request body instead of fixing: start the run with the branch\'s current head as tip and as deltaFrom (equal to the tip), fixFirst holding only the settled findings, and answers holding your sentence'

// A disputed finding is a disagreement between two fresh agents about evidence: the head decides it.
// With commits, a run continues at the fixer's tip from the delta the round started at, answering the batch's findings; its finding is not carried, since the same fixer would dispute it again.
// With none, the head rules on the dispute first; a batch of CI findings alone at a tip that review approved and the tester passed lands through the REST check read, with no new run. Only a round that committed passes its batch;
// a flake dispute leaves the tip unchanged (relay.js isFlakeDispute), so its callers pass none.
async function awaitHeadOnDispute(fixed, blocking, batch) {
  run.disputed.push(...fixed.disputed)
  if (!adoptFixerTip(fixed)) {
    const landsOnTip = blocking.every(isCiFinding) && provenOnTip()
    return openResult('awaiting-head', 'fix', { reason: 'the fixer disputes every finding with counter-evidence and committed nothing', lastBlocking: blocking, noResume: `the fixer committed nothing and the head rules on the dispute first; ${landsOnTip ? 'when CI is green on the tip the head lands without a new run (requiredHeadActions)' : 'lane.md\'s passage on a finding the head settled gives the run that follows'}`, ...(landsOnTip && { requiredHeadActions: restCheckActions() }) })
  }
  return openResult('awaiting-head', 'fix', { reason: 'the fixer disputes findings with counter-evidence; the returned tip carries fix commits no reviewer has seen', lastBlocking: blocking, next: fixRoundNext(batch, fixed),
    requiredHeadActions: ['settle the dispute first and add the ruling to answers of the new run; if the finding stands, add it as fixFirst too'] })
}

// The push of a merge of main cannot be undone, so a rejected merge-only answer leaves the merged tip to the head instead of failing the lane.
async function awaitHeadOnRejectedMerge(fixed) {
  const { rejection } = fixed
  adoptFixerTip(fixed)
  return openResult('awaiting-head', 'fix', { ...rejection, reason: `${rejection.reason}; the fixer pushed a merge of main, so the branch head is now ${fixed.tip}: start a new run with ${runForm(fixed.tip)}` })
}

// A fixer's commits that the remote branch lacks are pushed once more through the scope step; a push that fails again hands the tip to the head, never reads as a fix that changed nothing.
async function retryFixerPush(fixed, batch) {
  const retried = await scopeRelay(`scope-push-${run.spent.total}`, 'Fix', `scope-push-${run.spent.total}-${fixed.tip}`)
  if (!retried || retried.problem) return await openResult('failed', 'fix', { reason: `the push of the fixer's commits was retried and its relay line ${retried ? retried.problem : 'came back empty'}${retried ? printedLine(retried) : ''}` })
  const { push, remote, head } = retried.values
  const branchState = checkBranchState(retried.values)
  if (branchState) {
    adoptFixerTip(fixed)
    return await openResult('failed', 'scope', { reason: `${branchState}${printedLine(retried)}`, next: fixRoundNext(batch, fixed) })
  }
  if (push.code === 0 && sameCommit(remote.out, head.out)) return null
  adoptFixerTip(fixed)
  return await openResult('awaiting-head', 'fix', { reason: `push failed: git push exited ${push.code} on the retry (${push.err}), origin/${A.branch} is ${remote.out || 'unreadable'} and lacks the fixer's tip ${fixed.tip}; push it, then start a new run with ${runForm(fixed.tip)}`, next: fixRoundNext(batch, fixed) })
}

// What the fixer says it found already done is only reported to the head: an unaccepted fix folds nothing in.
const unaccepted = (answered, result) => ({ stop: (answered.resolved || []).length ? { ...result, resolved: answered.resolved } : result })

// The stop or flake result of an answer that carries no accepted fix, or null when the fix goes on to acceptance.
async function fixAnswerStop(answered, batch) {
  const { blocking } = batch
  // A blocked fixer may have run out of turns before the relay line, and the blocked answer reads no tip.
  if (answered.blocked) return unaccepted(answered, await openResult('escalated', 'fix', { reason: blockedReasonOf(answered), requiredHeadActions: [BODY_SETTLED_ACTION], next: { ...travelsOn({ ...batch, blocking: unfixedBy(answered, blocking) }), withoutTip: true } }))
  if (answered.problem || answered.commandFailed) return { stop: await openResult('failed', 'fix', { reason: `the fixer's relay line ${answered.problem || 'reports a failed git command'}${printedLine(answered)}` }) }
  if (answered.unpushed) {
    const pushStop = await retryFixerPush(answered, batch)
    if (pushStop) return unaccepted(answered, pushStop)
  }
  if (answered.outcome === 'flake') return { flakes: answered.flakes, fixed: answered }
  if (answered.outcome === 'disputed') return unaccepted(answered, await awaitHeadOnDispute(answered, blocking, batch))
  if (answered.outcome === 'rejected') return unaccepted(answered, answered.mergeOnly ? await awaitHeadOnRejectedMerge(answered) : await openResult('failed', 'fix', answered.rejection))
  return null
}
