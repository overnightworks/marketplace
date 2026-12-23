// The contract lets the lane's fixer resolve a small follow-up in a file the lane already changed, when its fix cannot change behaviour outside the reviewed diff.
// A follow-up is in place when its raiser set inPlace or the head named it in foldIn; one the fixer declined is never handed to a fixer again.
// A fold-in counts as folded only once the fix that carries it is accepted; until then it stays open.
const folded = new Map()  // follow-up key -> the follow-up, marked `resolved: true`, with the tip of the accepted fix that folded it in
const declined = new Map()  // follow-up key -> the reason the fixer gave for leaving it; it stays open and no fixer is handed it again
const inPlaceFollowups = () => {
  const namedByHead = new Set((A.foldIn || []).map(findingKey))
  return openFollowups().filter(f => !declined.has(findingKey(f)) && (namedByHead.has(findingKey(f)) || f.inPlace === true))
}
// Both maps are written and read here, so a scanner reading this file alone sees each collection used both ways.
function recordFoldIns(foldIn, answered) {
  for (const f of foldIn) {
    if (Object.hasOwn(answered.foldInDeclined, f.where)) declined.set(findingKey(f), answered.foldInDeclined[f.where])
    else folded.set(findingKey(f), { ...f, resolved: true, tip: answered.tip, ...(answered.foldInEvidence[f.where] && { evidence: answered.foldInEvidence[f.where] }) })
  }
}
const foldedFollowups = () => [...folded.values()]
const listFoldIns = (foldIn) => foldIn.map(f => `- ${f.where} — ${f.text}`).join('\n')
// The fixer names a fold-in by its number in this list; the "fold-in" label keeps it apart from a blocking finding's number.
const numberFoldIns = (foldIn) => foldIn.map((f, index) => `- fold-in ${index + 1}: ${f.where} — ${f.text}`).join('\n')
// The reviewer sees which follow-ups the fixer was given and which it declined with what reason, so it can tell a skipped one from a done one.
const foldInsInRange = (foldIn, declinedBy = {}, lead = 'The fixer was also given these follow-ups to fold in; check each is done:') => {
  const refused = foldIn.filter(f => Object.hasOwn(declinedBy, f.where))
  const done = foldIn.filter(f => !refused.includes(f))
  const declinedText = refused.map(f => `- ${f.where} — ${f.text} (declined: ${declinedBy[f.where]})`).join('\n')
  return [done.length && [lead, listFoldIns(done)].filter(Boolean).join('\n'), refused.length && `The fixer declined these follow-ups; check each reason holds:\n${declinedText}`]
    .filter(Boolean).map(text => `\n${text}`).join('')
}

// A review that passes with in-place follow-ups open runs one batch per run, when the review and total budgets allow it. The batch's re-check
// always runs the ordinary review, and the gate too when a fold-in came from the gate or the fix touched production on a material lane.
// A follow-up the re-check raises, one the fixer declined and one left by a spent budget stay open for the head.
let followUpBatchRun = false
async function followUpBatch() {
  if (followUpBatchRun || !inPlaceFollowups().length || run.spent.review >= B.review || run.spent.total >= B.total) return null
  followUpBatchRun = true
  const fixed = await fixRound([], "the passing review's follow-ups", ROUND.review, 'review', false)
  if (fixed.stop) return fixed.stop
  if (!fixed.range) return null
  const withGate = MATERIAL && (fixed.gateAgain || fixed.foldIn.some(f => f.stage === 'gate'))
  phase('Review')
  return await settleReview(await reviewRound(withGate ? [REVIEW, GATE] : [REVIEW], fixed.range, fixed.deltaFrom)) ?? await storeProvenPoint()
}

function openFollowups() {
  const open = new Map()
  run.followups.forEach(f => { if (!folded.has(findingKey(f)) && !open.has(findingKey(f))) open.set(findingKey(f), declined.has(findingKey(f)) ? { ...f, declined: declined.get(findingKey(f)) } : f) })
  return [...open.values()]
}
const raisedBeforeTip = (open) => open.filter(f => f.tip && !sameCommit(f.tip, run.tip))
