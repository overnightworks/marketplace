import { sameCommit } from './commit.js'
import { commandRequest, shellQuoted } from './relay.js'
import { cutTo } from './relayline.js'
import { claudeLimitReason, goOnAction, resultInOrder, resumeOf } from './result.js'
import { A, run } from './run.js'
import { printedLine, relay } from './step.js'

// The landing run: the head approves the tip it looked at by starting the lane with land, pr and that tip. The run lands it through aco, appends the sentence to the parent and ends landed.
// It starts no builder, fixer, reviewer or tester, begins no run on the claim and stores no record; its land and aftermath steps run in the primary checkout, its checkout step in scratch and no step in the worktree after the merge, which aco removes with it.
const LAND_STAGE = 'land'
// aco item edit --now-append takes one line of at most this many characters (ITEM-92).
const SENTENCE_LIMIT = 512
// The lines of aco land the lane reports after a landing, each as an action for the head; aco prints exactly `worktree: removed` on every clean landing, so every other worktree line (a kept worktree, a branch or section left behind) needs the head.
const LAND_NOTE_PREFIXES = ['worktree:', 'trunk:', 'hint:', 'reinstall:', 'quality merge was killed ']
const LAND_NO_ACTION_LINE = 'worktree: removed'

const linesWith = (lines, prefix) => lines.filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length).trim())

// The sentence the parent's now gets: the item, the day aco ended the landing, the pull request, the merge commit and what the landing freed, cut to one line of the append's limit.
function parentSentence({ item, date, pr, merge, freed }) {
  const opening = `${item} landed on ${date} with PR ${pr} (${merge.slice(0, 7) || 'unknown'}); freed: `
  const room = SENTENCE_LIMIT - opening.length - 1
  return `${opening}${cutTo(freed, room)}.`
}

// The item and the sentence as a parent reads them: a bare number is the parent's own repository's, so for a parent in another repository the item and the pull request carry this repository's name, and nothing names them there while that name is unread.
function namedIn(repository, landed) {
  const name = number => `${repository}#${number}`
  return { name: name(A.item), sentence: parentSentence({ ...landed, item: name(A.item), pr: name(run.pr) }) }
}

// The primary checkout, run id and installed lane.js of a landing run an earlier one began, or null when none did: the first land step keeps the checkout beside aco's output, and a later run, whose worktree aco may have removed with the merge, takes it from there. A read that fails is a stop, never none: the worktree may be gone, so the run must not fall through to the branch step.
export async function keptCheckout() {
  const read = await relay(commandRequest({ label: 'land-checkout', phase: 'Worktree', step: 'checkout', relayArgs: [run.pr, run.tip, A.scratch, `checkout-${run.tip}`], nonce: `checkout-${run.tip}`, worktree: A.scratch }))
  if (!read || read.problem) return { stop: landStepStop('checkout', read, "aco may have merged, so start the landing run again: it reads the checkout and aco's output the first run kept.") }
  return read.values.kept ? { root: read.values.kept, run: read.values.run.out, installed: read.values.installed } : null
}

// The head starts the landing run again with the arguments in resume: aco's kept output and checkout make a repeat land nothing twice.
const landStop = (reason) => handToHead(LAND_STAGE, reason, { land: true })

// The stop of a run that stores nothing on the claim: the head goes on with the run form next names.
export function handToHead(stage, reason, next) {
  const resume = resumeOf(next)
  return resultInOrder({ status: 'awaiting-head', stage, pr: run.pr, tip: run.tip, reason, resume, requiredHeadActions: [goOnAction({ resume })], ...(run.claudeLimit && { claudeLimit: run.claudeLimit }) })
}

// The stop for a landing step that gave no readable line: a usage limit, or its problem and what the head does next.
function landStepStop(name, read, next) {
  if (run.claudeLimit) return landStop(`${claudeLimitReason(LAND_STAGE)} start a new run with the arguments in resume.`)
  const problem = read ? read.problem : 'returned no result'
  return landStop(`the ${name} step ${problem}${printedLine(read)}; ${next}`)
}

export async function landRun(primaryCheckout) {
  phase('Land')
  const step = (name, relayArgs) => relay(commandRequest({ label: name, phase: 'Land', step: name, relayArgs: [...relayArgs, `${name}-${run.tip}`], nonce: `${name}-${run.tip}`, worktree: primaryCheckout }))
  if (!primaryCheckout) return resultInOrder({ status: 'failed', stage: 'input', reason: 'the branch step did not name the primary checkout (git rev-parse --git-common-dir), which the landing runs in' })
  const read = await step('land', [run.pr, run.tip, A.scratch, A.repo || '', run.runId])
  if (!read || read.problem) return landStepStop('land', read, "aco may have merged, so start the landing run again: it reads aco's kept output and never lands twice.")
  const { landing, land } = read.values
  if (!landing.finished) return landStop(`aco land has not ended within the step's bound and keeps running on its own; start the landing run again to read what it ends with, which lands nothing twice. When no aco land process for pull request #${run.pr} runs any more, it died without an exit code: check whether the pull request merged, remove ${landing.output} and start the landing run again.`)
  // aco refuses a pull request that conflicts with main; the pull run brings it up to date.
  if (!landing.merged && land.err.includes('is not mergeable (dirty)')) return handToHead(LAND_STAGE, `aco did not merge pull request #${run.pr} at ${run.tip}: ${land.err}. Start the pull run in resume, with the lane's risk, routing, generated and ledgers arguments as its own runs had them, and land the tip it returns. aco's whole output is kept in ${landing.output}.`, { deltaFrom: run.tip, pullRun: true })
  if (!landing.merged) {
    const cause = land.err ? `${land.err}. Remove the cause it names` : `it exited ${land.code} and printed no merged line. Find out why aco printed no merged line`
    return landStop(`aco did not merge pull request #${run.pr} at ${run.tip}: ${cause}, then start the landing run again; when the pull request head moved, look at the new head first and start it with that tip, since a run at ${run.tip} is refused again. aco's whole output, the quality door's lines included, is kept in ${landing.output}; read it before you start the next landing run, which clears it.`)
  }
  return await landed(step, read.values)
}

// The pull request is merged: whatever follows is the head's to read in landed's actions, never a stop.
async function landed(step, { landing, land, merged_head: mergedHead }) {
  const { lines, merge, incomplete } = landing
  const freed = linesWith(lines, 'freed:')[0] ?? 'unknown'
  const facts = { date: landing.date, merge, freed }
  const local = namedIn('', facts)
  const foreign = landing.repository ? namedIn(landing.repository, facts) : { name: '', sentence: '' }
  const after = await step('aftermath', [A.item, local.name, local.sentence, foreign.name, foreign.sentence])
  const actions = [
    ...exitActions(land, landing),
    ...incomplete.map(line => `aco merged the pull request but its follow-up is incomplete: ${line}; its whole output is kept in ${landing.output}`),
    ...LAND_NOTE_PREFIXES.flatMap(prefix => lines.filter(line => line.startsWith(prefix) && line !== LAND_NO_ACTION_LINE)).map(line => `aco printed after the landing: ${line}`),
    ...headActions(landing, mergedHead),
    ...aftermathActions(after, local, foreign),
  ]
  // quality's door prints a bare next: above its indented steps.
  const next = linesWith(lines, 'next:').filter(Boolean)
  const notes = lines.filter(line => line.startsWith('uncovered:'))
  return resultInOrder({
    status: 'landed', stage: LAND_STAGE, pr: run.pr, tip: run.tip, approvedTip: run.tip, landedHead: landing.head || null, merged: merge || null, freed, ...(next.length && { next: next.join('; ') }), ...(notes.length && { notes }),
    ...(actions.length && { requiredHeadActions: actions }),
  })
}

// aco exits non-zero after a merge when the quality door failed, which can leave quality_gate off, or when a follow-up is incomplete, whose sentence incomplete already holds and whose action names the kept output itself. The door's own lines, its next: lines among them, stand only in the kept output.
function exitActions(land, { incomplete, output }) {
  if (land.code === 0 || incomplete.some(line => land.err.includes(line))) return []
  return [`aco land exited ${land.code} after the merge: ${land.err}; its whole output, the quality door's lines included, is kept in ${output}`]
}

// The head GitHub holds for the pull request after the merge, which aco pinned to the approved tip: a head that cannot be read or differs is the head's to judge at once.
function headActions({ head: landedHead, merge }, read) {
  if (!landedHead) return [`the head${merge ? '' : ' and the merge commit'} of pull request #${run.pr} could not be read after the merge (gh api exited ${read.code}: ${read.err}); compare the head with the approved tip ${run.tip} yourself`]
  return sameCommit(landedHead, run.tip) ? [] : [`pull request #${run.pr} merged at ${landedHead}, not the approved tip ${run.tip}: roll the merge back at once`]
}

// What the parent's now still lacks: the sentence nothing could write, this repository's name being unread, or the sentence whose write failed.
function appendActions({ parent, edit }, sentence, localSentence) {
  if (!parent) return []
  if (!sentence) return [`the sentence was not appended to the parent ${parent} and its next was not checked: the name of this repository could not be read after the merge; check that its next no longer names item #${A.item}, and append with aco item edit ${parent} --now-append, naming the item and the pull request with their repository (OWNER/REPO#<n>): ${localSentence}`]
  return edit.code !== 0 ? [`the sentence was not appended to the parent ${parent}: aco item edit exited ${edit.code}: ${edit.err}; append the sentence yourself: aco item edit ${parent} --now-append ${shellQuoted(sentence)}`] : []
}

// What the aftermath step read and wrote, as the actions the head still owes: the sentence a failed or unresolved write left out, an item still open, a claim still held, a parent whose next still names the item, and each read that failed, which answers nothing.
// While the parent is unread, the sentence with the repository's name is the one that reads right in every repository.
function aftermathActions(after, local, foreign) {
  const anywhere = foreign.sentence || `${local.sentence} (when the parent sits in another repository, name the item and the pull request with their repository, OWNER/REPO#<n>)`
  if (!after || after.problem) return [`the aftermath step ${after ? after.problem : 'returned no result'}${printedLine(after)}; read item #${A.item} and its parent, close what is open, and append to the parent's now: ${anywhere}`]
  const { item, parent, foreign: elsewhere, parentbody, brief, state, claimed, parent_next: parentNext } = after.values
  const claimActions = [
    ...(brief.code !== 0 ? [`the claim of item #${A.item} could not be read after the landing: aco brief exited ${brief.code}: ${brief.err}; read aco status and release it if it is still live`] : []),
    ...(claimed ? [`the claim of item #${A.item} is still live after the landing: read aco status and release it`] : []),
  ]
  if (item.code !== 0) return [`reading item #${A.item} after the merge failed: aco item show exited ${item.code}: ${item.err}; read its state and its parent, and append to the parent's now: ${anywhere}`, ...claimActions]
  const { name, sentence } = elsewhere ? foreign : local
  return [
    ...appendActions(after.values, sentence, local.sentence),
    ...(state !== 'closed' ? [`item #${A.item} is still open after the merge (state ${state}): the pull request's closing reference should have closed it; find out why and close it`] : []),
    ...claimActions,
    ...(parent && sentence && parentbody.code !== 0 ? [`the next of the parent ${parent} could not be read: aco item show exited ${parentbody.code}: ${parentbody.err}; check that it no longer names ${name}`] : []),
    ...(parentNext ? [`the next of the parent still names ${name}: set it to what follows the landing`] : []),
  ]
}
