import { sameCommit } from './commit.js'

export const READ_BODIES_LIVE_RULE = `Read the item body and the pull request body live`

export const WHOLE_LANE = 'the whole lane: git diff origin/main...HEAD'

// The whole lane, with the head's answers when no delta carries them: they say what the lane's commits answer, which a review without a delta would otherwise not know.
const wholeLaneRange = (answers, deltaFrom) => answers && !deltaFrom ? `${WHOLE_LANE}. The head's answers to findings of earlier runs, which commits of the lane may answer:\n${answers}` : WHOLE_LANE

const headsDeltaLead = deltaFrom => `only this delta: git log -p --first-parent --remerge-diff ${deltaFrom}..HEAD`

// What a review of the head's delta reads, and what those commits answer.
function deltaReading({ deltaFrom, answers, pullRun }) {
  const unseen = pullRun ? `the commits since the approved tip, which bring the lane up to date with main (main's clean changes are not shown; a lane edit inside a merge of main is)` : 'fix commits made for earlier blocking findings that no reviewer has seen yet'
  // A pull run's merge answers no finding, so without the head's answers it names none.
  const answered = pullRun && !answers ? '' : ` They answer:\n${answers || '(see the commit messages in the range)'}`
  return `${headsDeltaLead(deltaFrom)} — ${unseen}.${answered}`
}

// A round with a fixer's batch that no delta bounds reads the whole lane, with the fixer's own range or its fold-ins.
function wholeLaneWithFix(fix, { whole, delta, nothingNewSinceDelta }) {
  const wholeLane = fix.checkpointMet || nothingNewSinceDelta ? whole : delta || whole  // a complete checkpoint has no fix commits: review as a first build
  return { from: undefined, range: fix.range
    ? `${delta || whole}. It includes the fixer's commits for the head's carried-over findings, described next as a delta to look at closely; review the whole lane, not only that delta:\n${fix.range}`
    : `${wholeLane}${fix.foldInsText}` }
}

// The re-check after a fixer answered outside its commits: what is new, the head's answers and the bodies as they stand now.
function answeredOutsideRange({ deltaFrom, answers, tip, item, repoFlag, bodyReading, fix }) {
  const unchanged = sameCommit(deltaFrom, tip)
  const what = unchanged ? 'the unchanged tip' : 'the tip'
  const scope = unchanged ? 'no commit is new, so judge the whole tip: git diff origin/main...HEAD' : 'only this delta: git diff ' + deltaFrom + '..HEAD'
  return { from: fix.deltaFrom, range: `${scope}. The head's answers:\n${answers || '(none)'}\n${fix.range}\n${READ_BODIES_LIVE_RULE} (gh issue view ${item}${repoFlag} --json body --jq .body); ${bodyReading} for each finding say whether it still holds, and whether ${what} does more or less than the changed body asks.` }
}

// The range the first review round reads, and the commit it reviews from (none: the whole lane). Without a fixer's batch the head's
// deltaFrom bounds it; with one the fixer's own range joins it. A fixer that changed nothing but answered in a body leaves no commit to
// diff, so the re-check judges the whole tip against the bodies as they stand now.
export function firstReviewRange({ deltaFrom, answers, tip, item, repoFlag, bodyReading, fix, pullRun }) {
  const whole = wholeLaneRange(answers, deltaFrom)
  const delta = deltaFrom && deltaReading({ deltaFrom, answers, pullRun })
  if (!fix) return { range: delta || whole, from: deltaFrom }
  const nothingNewSinceDelta = !fix.range && !fix.answeredOutside && sameCommit(deltaFrom, tip)  // an unchanged tip at deltaFrom leaves an empty delta
  const asDelta = deltaFrom && !fix.checkpointMet && !nothingNewSinceDelta  // without deltaFrom the round covers the whole lane
  if (!asDelta) return wholeLaneWithFix(fix, { whole, delta, nothingNewSinceDelta })
  if (!fix.answeredOutside) return { from: fix.deltaFrom, range: `${headsDeltaLead(deltaFrom)} — fixes no reviewer has seen yet.${fix.mergeLines || ''} They answer:\n${answers || ''}\n${fix.findingsText}${fix.proofNotes}${fix.foldInsText}` }
  return answeredOutsideRange({ deltaFrom, answers, tip, item, repoFlag, bodyReading, fix })
}
