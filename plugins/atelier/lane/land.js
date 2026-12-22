// The landing run: the head approves the tip it looked at by starting the lane with land, pr and that tip. The run lands it through aco, appends the sentence to the parent and ends landed.
// It starts no builder, fixer, reviewer or tester, begins no run on the claim and stores no record; its land and aftermath steps run in the primary checkout, its checkout step in scratch and no step in the worktree after the merge, which aco removes with it.
const LAND_STAGE = 'land'
const LAND_BESIDE = ['build', 'fixFirst', 'foldIn', 'deltaFrom', 'answers']
// aco item edit --now-append takes one line of at most this many characters (ITEM-92).
const SENTENCE_LIMIT = 512
// The lines of aco land the lane reports after a landing, each as an action for the head; aco prints exactly `worktree: removed` on every clean landing, so every other worktree line (a kept worktree, a branch or section left behind) needs the head.
const LAND_NOTE_PREFIXES = ['worktree:', 'trunk:', 'hint:', 'reinstall:', 'quality merge was killed ']
const LAND_NO_ACTION_LINE = 'worktree: removed'

// Why the arguments cannot start a landing run, or null.
function landInputProblem(args) {
  if (args.land === undefined) return null
  if (args.land !== true) return 'land must be true'
  if (!/^[1-9]\d*$/.test(args.pr) || !FULL_SHA.test(args.tip)) return 'land needs pr, a positive number, and tip, the full sha of the pull request head the head looked at: aco land pins it'
  const beside = LAND_BESIDE.filter(key => args[key] !== undefined)
  return beside.length ? `land starts no builder, fixer or reviewer, so ${beside.join(', ')} cannot go with it` : null
}

const linesWith = (lines, prefix) => lines.filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length).trim())

// The sentence the parent's now gets: the item, the day aco ended the landing, the pull request, the merge commit and what the landing freed, cut to one line of the append's limit.
function parentSentence({ item, date, number, merge, freed }) {
  const opening = `#${item} landed on ${date} with PR #${number} (${merge.slice(0, 7) || 'unknown'}); freed: `
  const room = SENTENCE_LIMIT - opening.length - 1
  return `${opening}${cutTo(freed, room)}.`
}

// The primary checkout, run id and installed lane.js of a landing run an earlier one began, or null when none did: the first land step keeps the checkout beside aco's output, and a later run, whose worktree aco may have removed with the merge, takes it from there. A read that fails is a stop, never none: the worktree may be gone, so the run must not fall through to the branch step.
async function keptCheckout() {
  const read = await relay(commandRequest({ label: 'land-checkout', phase: 'Worktree', step: 'checkout', relayArgs: [pr, tip, A.scratch, `checkout-${tip}`], nonce: `checkout-${tip}`, worktree: A.scratch }))
  if (!read || read.problem) return { stop: landStepStop('checkout', read, "aco may have merged, so start the landing run again: it reads the checkout and aco's output the first run kept.") }
  return read.values.kept ? { root: read.values.kept, run: read.values.run.out, installed: read.values.installed } : null
}

// The head starts the landing run again with the arguments in resume: aco's kept output and checkout make a repeat land nothing twice.
const landStop = (reason) => handToHead(LAND_STAGE, reason, { land: true })

// The stop of a run that stores nothing on the claim: the head goes on with the run form next names.
function handToHead(stage, reason, next) {
  const resume = resumeOf(next)
  return resultInOrder({ status: 'awaiting-head', stage, pr, tip, reason, resume, requiredHeadActions: [goOnAction({ resume })], ...(claudeLimit && { claudeLimit }) })
}

// The stop for a landing step that gave no readable line: a usage limit, or its problem and what the head does next.
function landStepStop(name, read, next) {
  if (claudeLimit) return landStop(`${claudeLimitReason(LAND_STAGE)} start a new run with the arguments in resume.`)
  const problem = read ? read.problem : 'returned no result'
  return landStop(`the ${name} step ${problem}${printedLine(read)}; ${next}`)
}

async function landRun(primaryCheckout) {
  phase('Land')
  const step = (name, relayArgs) => relay(commandRequest({ label: name, phase: 'Land', step: name, relayArgs: [...relayArgs, `${name}-${tip}`], nonce: `${name}-${tip}`, worktree: primaryCheckout }))
  if (!primaryCheckout) return resultInOrder({ status: 'failed', stage: 'input', reason: 'the branch step did not name the primary checkout (git rev-parse --git-common-dir), which the landing runs in' })
  const read = await step('land', [pr, tip, A.scratch, A.repo || '', runId])
  if (!read || read.problem) return landStepStop('land', read, "aco may have merged, so start the landing run again: it reads aco's kept output and never lands twice.")
  const { landing, land } = read.values
  if (!landing.finished) return landStop(`aco land has not ended within the step's bound and keeps running on its own; start the landing run again to read what it ends with, which lands nothing twice. When no aco land process for pull request #${pr} runs any more, it died without an exit code: check whether the pull request merged, remove ${landing.output} and start the landing run again.`)
  // aco refuses a pull request that conflicts with main; the pull run brings it up to date.
  if (!landing.merged && land.err?.includes('is not mergeable (dirty)')) return handToHead(LAND_STAGE, `aco did not merge pull request #${pr} at ${tip}: ${land.err}. Start the pull run in resume, with the lane's risk, routing, generated and ledgers arguments as its own runs had them, and land the tip it returns. aco's whole output is kept in ${landing.output}.`, { deltaFrom: tip, pullRun: true })
  if (!landing.merged) {
    const cause = land.err ? `${land.err}. Remove the cause it names` : `it exited ${land.code} and printed no merged line. Find out why aco printed no merged line`
    return landStop(`aco did not merge pull request #${pr} at ${tip}: ${cause}, then start the landing run again; when the pull request head moved, look at the new head first and start it with that tip, since a run at ${tip} is refused again. aco's whole output, the quality door's lines included, is kept in ${landing.output}; read it before you start the next landing run, which clears it.`)
  }
  return await landed(step, read.values)
}

// The pull request is merged: whatever follows is the head's to read in landed's actions, never a stop.
async function landed(step, { landing, land, merged_head: mergedHead }) {
  const { lines, merge, incomplete } = landing
  const freed = linesWith(lines, 'freed:')[0] ?? 'unknown'
  const sentence = parentSentence({ item: A.item, date: landing.date, number: pr, merge, freed })
  const after = await step('aftermath', [A.item, sentence])
  const actions = [
    ...exitActions(land, landing),
    ...incomplete.map(line => `aco merged the pull request but its follow-up is incomplete: ${line}; its whole output is kept in ${landing.output}`),
    ...LAND_NOTE_PREFIXES.flatMap(prefix => lines.filter(line => line.startsWith(prefix) && line !== LAND_NO_ACTION_LINE)).map(line => `aco printed after the landing: ${line}`),
    ...headActions(landing, mergedHead),
    ...aftermathActions(after, sentence),
  ]
  // quality's door prints a bare next: above its indented steps.
  const next = linesWith(lines, 'next:').filter(Boolean)
  const notes = lines.filter(line => line.startsWith('uncovered:'))
  return resultInOrder({
    status: 'landed', stage: LAND_STAGE, pr, tip, approvedTip: tip, landedHead: landing.head || null, merged: merge || null, freed, ...(next.length && { next: next.join('; ') }), ...(notes.length && { notes }),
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
  if (!landedHead) return [`the head${merge ? '' : ' and the merge commit'} of pull request #${pr} could not be read after the merge (gh api exited ${read.code}: ${read.err}); compare the head with the approved tip ${tip} yourself`]
  return sameCommit(landedHead, tip) ? [] : [`pull request #${pr} merged at ${landedHead}, not the approved tip ${tip}: roll the merge back at once`]
}

// What the aftermath step read and wrote, as the actions the head still owes: the sentence a failed or unresolved write left out, an item still open, a claim still held, a parent whose next still names the item, and each read that failed, which answers nothing.
function aftermathActions(after, sentence) {
  const appendByHand = (parent) => `append the sentence yourself: aco item edit ${parent} --now-append ${shellQuoted(sentence)}`
  if (!after || after.problem) return [`the aftermath step ${after ? after.problem : 'returned no result'}${printedLine(after)}; read item #${A.item} and its parent, close what is open, and append to the parent's now: ${sentence}`]
  const { item, edit, parent, parentbody, brief, state, claimed, parent_next: parentNext } = after.values
  const claimActions = [
    ...(brief.code !== 0 ? [`the claim of item #${A.item} could not be read after the landing: aco brief exited ${brief.code}: ${brief.err}; read aco status and release it if it is still live`] : []),
    ...(claimed ? [`the claim of item #${A.item} is still live after the landing: read aco status and release it`] : []),
  ]
  if (item.code !== 0) return [`reading item #${A.item} after the merge failed: aco item show exited ${item.code}: ${item.err}; read its state and its parent, and append to the parent's now: ${sentence}`, ...claimActions]
  return [
    ...(parent && edit.code !== 0 ? [`the sentence was not appended to the parent ${parent}: aco item edit exited ${edit.code}: ${edit.err}; ${appendByHand(parent)}`] : []),
    ...(state !== 'closed' ? [`item #${A.item} is still open after the merge (state ${state}): the pull request's closing reference should have closed it; find out why and close it`] : []),
    ...claimActions,
    ...(parent && parentbody.code !== 0 ? [`the next of the parent ${parent} could not be read: aco item show exited ${parentbody.code}: ${parentbody.err}; check that it no longer names #${A.item}`] : []),
    ...(parentNext ? [`the next of the parent still names #${A.item}: set it to what follows the landing`] : []),
  ]
}
