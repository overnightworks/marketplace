import { sameCommit } from './commit.js'
import { A, run } from './run.js'
import { findingKey } from './schemas.js'

// The contract lets the lane's fixer resolve a small follow-up in a file the lane already changed, when its fix cannot change behaviour outside the reviewed diff.
// A follow-up is in place when its raiser set inPlace or the head named it in foldIn; one the fixer declined is never handed to a fixer again.
// A fold-in counts as folded only once the fix that carries it is accepted; until then it stays open.
const folded = new Map()  // follow-up key -> the follow-up, marked `resolved: true`, with the tip of the accepted fix that folded it in
const declined = new Map()  // follow-up key -> the reason the fixer gave for leaving it; it stays open and no fixer is handed it again
export const inPlaceFollowups = () => {
  const namedByHead = new Set((A.foldIn || []).map(findingKey))
  return openFollowups().filter(f => !declined.has(findingKey(f)) && (namedByHead.has(findingKey(f)) || f.inPlace === true))
}
// Both maps are written and read here, so a scanner reading this file alone sees each collection used both ways.
export function recordFoldIns(foldIn, answered) {
  for (const f of foldIn) {
    if (Object.hasOwn(answered.foldInDeclined, f.where)) declined.set(findingKey(f), answered.foldInDeclined[f.where])
    else folded.set(findingKey(f), { ...f, resolved: true, tip: answered.tip, ...(answered.foldInEvidence[f.where] && { evidence: answered.foldInEvidence[f.where] }) })
  }
}
export const foldedFollowups = () => [...folded.values()]
const listFoldIns = (foldIn) => foldIn.map(f => `- ${f.where} — ${f.text}`).join('\n')
// The fixer names a fold-in by its number in this list; the "fold-in" label keeps it apart from a blocking finding's number.
export const numberFoldIns = (foldIn) => foldIn.map((f, index) => `- fold-in ${index + 1}: ${f.where} — ${f.text}`).join('\n')
// The reviewer sees which follow-ups the fixer was given and which it declined with what reason, so it can tell a skipped one from a done one.
export const foldInsInRange = (foldIn, declinedBy = {}, lead = 'The fixer was also given these follow-ups to fold in; check each is done:') => {
  const refused = foldIn.filter(f => Object.hasOwn(declinedBy, f.where))
  const done = foldIn.filter(f => !refused.includes(f))
  const declinedText = refused.map(f => `- ${f.where} — ${f.text} (declined: ${declinedBy[f.where]})`).join('\n')
  return [done.length && [lead, listFoldIns(done)].filter(Boolean).join('\n'), refused.length && `The fixer declined these follow-ups; check each reason holds:\n${declinedText}`]
    .filter(Boolean).map(text => `\n${text}`).join('')
}

export function openFollowups() {
  const open = new Map()
  run.followups.forEach(f => { if (!folded.has(findingKey(f)) && !open.has(findingKey(f))) open.set(findingKey(f), declined.has(findingKey(f)) ? { ...f, declined: declined.get(findingKey(f)) } : f) })
  return [...open.values()]
}
export const raisedBeforeTip = (open) => open.filter(f => f.tip && !sameCommit(f.tip, run.tip))
