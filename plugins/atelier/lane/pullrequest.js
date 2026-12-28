// The pull request of the lane and its body: what the lane composes it from, how it is worded, posted and corrected, and which text of it a reviewer or a fixer is given.

import { textCourier } from './relay.js'
import { landingRunText, openResult, runForm } from './result.js'
import { A, R, REPO_API, TAG, run } from './run.js'
import { printedLine, relay } from './step.js'

// The body the lane opens the pull request with: its own classification lines, then the builder's proof text (amended by a fixer) without any classification or closing line of its own, or the pointer to the lane record when the run did not build.
const CLASSIFICATION_LINE = /^\s*(Work-Item:|Closes\s+#|No-Item:)/i
export const pullRequestBody = () => {
  const proof = proofBody === null ? `The proof of this change lives in the lane record of item #${A.item} (aco lane-record show ${A.item}).` : proofBody.split('\n').filter(line => !CLASSIFICATION_LINE.test(line)).join('\n').trim()
  return `Work-Item: #${A.item}\nCloses #${A.item}\n\n${proof}`
}
let proofBody = null  // the builder's proof text for the pull request body, or a fixer's amendment of it; a run that did not build has none
export const setProofBody = (next) => { proofBody = next }

// How a reviewer or fixer reads the pull request body: live while the pull request exists, else as the lane holds it, because the lane opens the pull request only after the review approves.
export const pullBodyReading = ({ pr, repoFlag, pullBody }) => pr
  ? `the pull request body (gh pr view ${pr}${repoFlag} --json body --jq .body)`
  : `the pull request body, which does not exist yet (the lane opens the pull request after the review approves, with this text):\n<pull-request-body>\n${pullBody}\n</pull-request-body>\n`
export const appendedPullBody = (pr, repoFlag) => (pr ? String.raw` && printf '\n\n-----\nThe current pull request body (gh pr view):\n' && gh pr view ${pr}${repoFlag} --json body --jq .body` : '')

// For every brief whose text becomes the pull request body: the body is posted publicly and the printer's screen refuses a local path.
export const PROOF_PUBLIC = 'The proof text is posted publicly as the pull request body: name only repository-relative paths in it, and refer to evidence outside the repository as the lane record or by what it shows, never by its path.'

// What a fixer is told about the pull request body: it never posts it, it returns the amended text and the lane screens and posts it.
export function fixerBodyDuty({ pr, repoFlag, pullBody }) {
  const bodyReading = pr
    ? `Read it live first, the lane's own copy may be a pointer: ${pullBodyReading({ pr, repoFlag, pullBody })}; return the whole live text amended.`
    : `The text now:\n${pullBody}`
  return `the lane alone posts the pull request body, so you never ${pr ? 'patch or edit it' : 'create it'} yourself: where your fix makes its proof false or a finding is about it, return the whole amended text in body, and the lane screens and ${pr ? 'patches' : 'opens the pull request with'} it; a finding the item body${pr ? ', the pull request body' : ''} or an item comment answers goes in outside under its number in finding, and commit nothing for it. ${PROOF_PUBLIC} ${bodyReading}\n`
}

// Why a step that posts a body has no clean result: its agent returned nothing, printed no relay line, the forge was unreachable or the printer's screen refused the body; otherwise what the step's own values say, or null.
function postedBodyProblem(step, relayed, problemOf) {
  if (!relayed || relayed.problem) return `the ${step} step ${relayed ? relayed.problem : 'returned no result'}`
  if (relayed.unreachable) return relayed.unreachable
  const { body } = relayed.values
  if (body.code !== 0) return `the body names a local path, so nothing was posted (${body.err})`
  return problemOf(relayed.values)
}
// Why a fixer's amended body was not patched onto the pull request, or null once the printer's screen passed it and the forge took it.
const patchProblem = (relayed) => postedBodyProblem('patch', relayed, ({ patch }) => patch.code === 0 ? null : `gh api PATCH exited ${patch.code}: ${patch.err}`)
// Why the pull request did not open, or null once it exists and aco check accepted its lines or refused only the unclosed parent, which the head closes or keeps at the landing; the printed values name the call that failed, and the number is the pull request that exists even when aco check refused it.
const openProblem = (relayed) => postedBodyProblem('open', relayed, ({ list, item, create, check, number, unclosed_parent: unclosedParent }) => {
  if (list.code !== 0) return `listing the pull requests of the branch exited ${list.code}: ${list.err}`
  if (!Number.isInteger(number)) {
    if (item.code !== 0) return `reading the item title exited ${item.code}: ${item.err}`
    return create.code === 0 ? `gh pr create printed no pull request number: ${create.out}` : `gh pr create exited ${create.code}: ${create.err}`
  }
  return check.code === 0 || unclosedParent ? null : `aco check ${number} refused the pull request's lines: exit ${check.code}: ${check.err}`
})

// The lane opens the pull request after the review approves and before the first CI read: the builder opens none, so no CI run starts on a tip no reviewer has seen.
// A pull request that already exists for the branch is adopted; a refused open ends at the open stage, and its resume names that pull request with the tip when one exists, so that the next run reads its live body, else the tip alone, which lets the lane open it.
// The courier writes the pull request body to the file and the printer step screens and posts it.
async function relayBodyFile({ file, courierLabel, ...step }) {
  const { brief, before } = textCourier({ text: pullRequestBody(), subject: 'the pull request body of one lane', file, worktree: A.worktree, label: courierLabel })
  return await relay({ ...step, brief, before })
}
// What the head does about a refused open, by whether a pull request exists.
function repairOfOpen(relayed, file) {
  if (Number.isInteger(run.pr)) {
    return `Pull request #${run.pr} exists: edit its body at ${file} until \`aco check ${run.pr}\` accepts it, then start a new run with ${runForm()}, which reads the live body.`
  }
  const byHand = relayed?.values?.body?.code
    ? `Open it by hand with a body that names no local path (the body file is ${file})`
    : `Open it by hand with \`gh pr create --head ${A.branch} --title "$(gh issue view ${A.item}${R} --json title --jq .title)" --body-file ${file}${R}\` and \`aco check <pr>\``
  return `${byHand} and start a new run with pr and tip, or with ${runForm()} alone so that the lane opens it.`
}
let unclosedParent = ''  // the parent aco check refused the pull request for leaving open, at the last read that answered
export const noteUnclosedParent = (parent) => { unclosedParent = parent }
export async function openPullRequest() {
  phase('Open')
  const file = `${A.scratch}/${TAG}-pr-body.md`
  const relayed = await relayBodyFile({ file, label: 'open', phase: 'Open', step: 'open', relayArgs: [A.item, A.branch, A.repo || '', file, 'open'], nonce: 'open', courierLabel: 'pr-body' })
  const problem = openProblem(relayed)
  if (problem) {
    // A pull request that exists, as this step or the branch step found it, becomes the lane's, so the resume names it.
    run.pr = relayed?.values?.number ?? run.branchPull ?? run.pr
    return await openResult('awaiting-head', 'open', { reason: `the pull request did not open: ${problem}${printedLine(relayed)}. ${repairOfOpen(relayed, file)}` })
  }
  run.pr = relayed.values.number
  unclosedParent = relayed.values.unclosed_parent
  log(`opened PR #${run.pr} at ${run.tip}`)
  return null
}
// A fixer's amended body goes onto the existing pull request by the lane, through the printer's screen: a worktree path is rewritten, any other local path stops the run before anything is posted.
async function patchPullRequestBody() {
  const file = `${A.scratch}/${TAG}-pr-body-${run.spent.total}.md`
  const nonce = `patch-${run.spent.total}-${run.tip}`
  const relayed = await relayBodyFile({ file, label: `patch-${run.spent.total}`, phase: 'Fix', step: 'patch', relayArgs: [run.pr, A.repo || '', file, nonce], nonce, courierLabel: `pr-body-${run.spent.total}` })
  const problem = patchProblem(relayed)
  if (!problem) return null
  return await openResult('awaiting-head', 'fix', { reason: `the fixer's amended pull request body was not posted: ${problem}${printedLine(relayed)}. Its commits are pushed; post the text at ${file} once it names no local path (REST PATCH with --input), then start a new run with ${runForm()}.` })
}

// A fixer's amended proof text replaces the lane's own; once the pull request exists the lane is its one poster and patches it through the printer's screen. Returns the stop of a refused patch, else null.
export async function adoptAmendedBody(answered) {
  const amended = answered.body?.trim()
  if (!amended) return null
  setProofBody(amended)
  return run.pr ? await patchPullRequestBody() : null
}

export const unclosedParentActions = () => unclosedParent ? [`aco check refuses pull request #${run.pr} only because it closes the last open child of parent ${unclosedParent}: before landing, edit its body to add \`Closes ${unclosedParent}\` when that parent's Done when is met, otherwise cut or name the work left in the parent; then run \`aco check ${run.pr}\`, which also names the paths outside the claim of item #${A.item} that this refusal hid, and revert each one that does not belong to the item`] : []
// The actions of a stop after which the head reads the check runs by hand, then lands without a new run; what an unclosed parent asks before that landing comes first.
export const restCheckActions = () => [...unclosedParentActions(), `without a new run: read the check runs of ${run.tip} with \`gh api ${REPO_API}/commits/${run.tip}/check-runs --paginate\` (REST, outside the GraphQL budget); once at least one exists and every one is completed and green, ${landingRunText()}`]
