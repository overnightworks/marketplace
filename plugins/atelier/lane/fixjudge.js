// What a fixer's answer proves against the findings and fold-ins it answered: proof gaps, notes, the rejection, flakes, removals and settled fold-ins.

import { MERGEABLE_WHERE } from './ci.js'
import { mergedOnto, sameCommit } from './commit.js'
import { CHECKPOINT_FINDING_WHERE, ROUND, TEST_STATES } from './fixbrief.js'
import { findingPath } from './schemas.js'
import { relativeEntries, repoRelative } from './where.js'

// A fixer's unchanged tip answers the checkpoint finding when it is the only finding and the fixer reports the brief met.
const checkpointMet = (fixed, blocking) => Boolean(fixed.briefMet) && blocking.length === 1 && blocking[0].where === CHECKPOINT_FINDING_WHERE
// The fixer's entries that name a fold-in by its number (its position in the list, from 1).
const answerFor = (list, index) => (list || []).filter(a => a.foldIn === index + 1)

// Without the head's productionPaths every path counts as production but the repository's tests and its documentation (a file in a docs/ directory, or named README or CHANGELOG, with a documentation extension: .md, .rst, .txt or none), so a layout without src/ still re-opens the gate and a script under docs/ does too; prompts and skills in Markdown, spec files (*.spec.md) and the contract files under docs/contract/ are production.
const TEST_DIRECTORY = /(^|\/)tests?\//
const DOCUMENTATION_DIRECTORY = /(^|\/)docs\//
const TEST_NAMES = [/^test_/, /_test\./, /\.test\./]
const DOCUMENTATION_NAME = /^(README|CHANGELOG)(\.|$)/
const PRODUCTION_DOCUMENTATION = [/\.spec\.md$/, /(^|\/)docs\/contract\//]
const DOCUMENTATION_EXTENSION = /^([^.]+|.*\.(md|rst|txt))$/
const isTestOrDocumentation = (path) => {
  const name = path.split('/').pop()
  const documentation = !PRODUCTION_DOCUMENTATION.some(production => production.test(path)) && (DOCUMENTATION_DIRECTORY.test(path) || DOCUMENTATION_NAME.test(name)) && DOCUMENTATION_EXTENSION.test(name)
  return TEST_DIRECTORY.test(path) || TEST_NAMES.some(test => test.test(name)) || documentation
}
const isProduction = (path, productionPaths) => productionPaths ? productionPaths.some(prefix => path.startsWith(prefix)) : !isTestOrDocumentation(path)

// A test-gap's proof is its mutation and a passing test after the fix, so an unrun before beside a named mutation proves nothing less.
const provenByMutation = (proof, finding) => finding.kind === 'test-gap' && proof.after === TEST_STATES.passed && Boolean((proof.mutation || '').trim())

const isNotRun = (proof) => proof.before === TEST_STATES.notRun || proof.after === TEST_STATES.notRun

// A test that failed after the fix stops it. Beside a named mutation the reason leads with the likelier misreport: the mutated run reported as after.
function failedAfterGap(proof, finding) {
  const gap = finding.kind === 'test-gap' ? testGapProofGap(proof, finding) : 'a regression test did not pass after its fix'
  return (proof.mutation || '').trim() ? `the proof names a mutation, so the mutated run was probably reported as after, which is a run of the committed tree and never a mutated one; ${gap}` : gap
}

function testGapProofGap(proof, finding) {
  if (proof.after !== TEST_STATES.passed) return `a test-gap test for ${finding.where} did not pass after the fix`
  if (!(proof.test || '').trim()) return `a test-gap test for ${finding.where} has no text and named no mutation`
  return null
}

// A passing test-gap proof with neither a mutation nor a failing-before run: the raiser judges from the test text whether it names the mutation.
const namesNoMutationField = (proof, finding) => finding.kind === 'test-gap' && proof.after === TEST_STATES.passed && proof.before !== TEST_STATES.failed && !(proof.mutation || '').trim()

// What a proof still has to show for the finding it names, or null when it shows it. A test-gap's code was already
// right, so its test passes after the fix and pins the behaviour when a mutation, or the pre-fix code, makes it fail. Dead code or a test that pins nothing may be removed instead, for a finding of any kind, with the size of the diff of its path (of the whole range when the finding names no path or its path carries no diff) in the fixer's commits as the proof.
function proofGap(proof, finding, answeredElsewhere, metOfTester) {
  const kind = finding.kind
  if (proof.resolution === 'removed') return answeredElsewhere || proof.removal?.size > 0 ? null : `the removal for ${finding.where} carried no diff; an answer written into the item body or the pull request body belongs in outside, never in removed`
  if (kind === 'docs') return null
  if (proof.after === TEST_STATES.failed) return failedAfterGap(proof, finding)  // a test that ran and failed stops the fix, whatever else is not run
  if ((!needsProof(finding) || metOfTester) && proof.after === TEST_STATES.passed) return null  // its diff, or the tester's next verdict, is the proof: no failing test before the fix exists to report, so an unexplained not-run before is no gap
  if (isNotRun(proof) && !provenByMutation(proof, finding)) return proof.notRun?.trim() ? null : `a test for ${finding.where} was not run and names no reason in notRun`  // with a reason it reaches the delta re-check as a note, see notRunNote
  if (kind === 'test-gap') return testGapProofGap(proof, finding)
  return proof.before !== TEST_STATES.failed ? 'a regression test did not fail before its fix' : null  // a defect with a test draft, after is passed here: a failed or not-run test returned above
}

// Whether a fix must prove the finding with a test: a test-gap is nothing but a missing test, a defect's test draft
// asks for one, and a docs finding needs none even when a draft came with it.
const needsProof = (finding) => finding.kind === 'test-gap' || (finding.kind === 'defect' && Boolean(finding.testDraft))

// Who raised a fix batch's findings at an earlier tip than the fixer's: a carried round's sender, or the tester before a later fix moved the tip.
export const RAISED_EARLIER = Object.freeze({ carried: 'carried', tester: 'tester' })

// A fix entry answers only the blocking finding whose list number it names; any other number (a fold-in's, say) is not checked.
export const proves = (entry, index) => Number.isInteger(entry.finding) && entry.finding === index + 1

// Each proof paired with the blocking finding it names and what it still lacks. A finding another proof covers
// without a gap counts as proven, so a proof with a gap beside it is only supporting evidence.
function judgedProofs(fixed, blocking, raisedEarlier) {
  const judged = fixed.regression.flatMap(proof => blocking.map((finding, index) => ({ proof, finding, index })).filter(({ index }) => proves(proof, index)).map(({ finding, index }) => ({ proof, finding, index, gap: proofGap(proof, finding, answeredOutsideFinding(fixed, index) || metAtLaterTip(raisedEarlier, fixed, index), testerFindingMet(raisedEarlier, fixed, index)) })))
  const provenIndexes = new Set(judged.filter(({ gap }) => !gap).map(({ index }) => index))
  return judged.map((entry, position) => ({ ...entry, proven: provenIndexes.has(entry.index), actedOn: judged.slice(position + 1).some(later => later.index === entry.index && !later.gap) }))
}

// A removal answers a finding only if the reviewer agrees what was removed was dead or pinned nothing.
// A proof with a gap beside a valid proof for its finding reaches the raiser as a note, so it can judge whether the proof misleads.
const removalNote = ({ proof, finding }) => {
  const { range, path, untouchedPath, size } = proof.removal
  const pathArgument = path ? ` -- ${path}` : ''
  const wholeRangeReason = untouchedPath ? `${untouchedPath} carries no diff` : 'the finding names no path'
  const scope = path ? '' : `, the whole range, because ${wholeRangeReason}`
  return `\nThe fixer answered ${finding.where} by removing code or a test instead of changing behaviour; judge whether what was removed was dead or pinned no behaviour. Read the removal yourself: git log -p --first-parent --remerge-diff ${range}${pathArgument} (${size} characters${scope}).`
}
const supportingNote = ({ proof, finding, gap }) => `\nThe fixer also offered the test ${proof.test} for ${finding.where}, though it shows less than the bar: ${gap}; judge whether it misleads.`
// The half of a proof the fixer did not run, for the raiser to judge from the test's text; CI on the tip runs the test.
const notRunNote = ({ proof, finding }) => {
  const mutation = (proof.mutation || '').trim()
  const namedMutation = mutation ? `"${mutation}"` : 'it names'
  const unrunHalf = finding.kind === 'test-gap' ? `fails under the mutation ${namedMutation}` : 'fails on the pre-fix code'
  const unrunHalves = [proof.before === TEST_STATES.notRun && unrunHalf, proof.after === TEST_STATES.notRun && 'passes after the fix'].filter(Boolean).join(' and ')
  return `\nThe fixer did not run the test ${proof.test} for ${finding.where} (${proof.notRun.trim()}); read its text and judge the half that was not run: it ${unrunHalves}.`
}
const misplacedMutationNote = ({ proof, finding }) => `\nThe fixer offered the test ${proof.test} for ${finding.where} and named no mutation in the mutation field; read its text and judge whether it names a mutation, made and reverted, under which the test fails.`
const proofNotes = (fixed, blocking, raisedEarlier) => judgedProofs(fixed, blocking, raisedEarlier).map(entry => {
  if (!entry.gap && !isNotRun(entry.proof) && entry.proof.resolution !== 'removed' && namesNoMutationField(entry.proof, entry.finding)) return misplacedMutationNote(entry)
  if (isNotRun(entry.proof) && needsProof(entry.finding) && entry.proof.notRun?.trim()) return notRunNote(entry)  // without its reason the proof is already refused in proofGap
  if (entry.proof.resolution === 'removed' && !entry.gap && entry.proof.removal?.size > 0) return removalNote(entry)
  return entry.gap && entry.proven ? supportingNote(entry) : ''
}).join('')

// The fixer's proofs judged against the blocking findings it was given, each with its kind: the rejection that stops the fix (the finding numbers it
// names count from 1) or null, and the notes the raiser reads next to the delta.
function judgeProofs(fixed, blocking, raisedEarlier) {
  // A proof red after the fix is evidence against the fix, even beside a valid proof, unless a later entry for the same finding is a valid proof: the fixer acted on that probe, and its last entry is the proof.
  const gaps = judgedProofs(fixed, blocking, raisedEarlier).filter(checked => checked.gap && (!checked.proven || (checked.proof.after !== TEST_STATES.passed && !checked.actedOn)))
  const unproven = blocking.map((finding, index) => ({ finding, index })).filter(({ finding, index }) => needsProof(finding) && !testerFindingMet(raisedEarlier, fixed, index) && !fixed.regression.some(r => proves(r, index)))
  let proofRejection = null
  if (gaps.length) proofRejection = { reason: [...new Set(gaps.map(checked => checked.gap))].join('; '), regression: gaps.map(checked => checked.proof), findingNumbers: gaps.map(checked => checked.index + 1) }
  else if (unproven.length) proofRejection = { reason: 'a test-gap finding or a defect with a test draft got no regression test: ' + unproven.map(({ finding, index }) => (index + 1) + '. ' + finding.where).join(', '), findingNumbers: unproven.map(({ index }) => index + 1) }
  return { proofRejection, proofNotes: proofNotes(fixed, blocking, raisedEarlier) }
}

// A batch of CI findings only, every one disputed with counter-evidence and nothing committed, is a flake the lane re-runs once before the head sees it.
function isFlakeDispute({ flakeRerunUsed, round }, fixed, blocking) {
  if (flakeRerunUsed || round !== ROUND.ci || !fixed.unchanged) return false
  return blocking.every((_, index) => fixed.disputed.some(d => proves(d, index) && d.counterEvidence.trim()))
}
const disputeFlakes = (fixed, blocking) => fixed.disputed.filter(d => blocking.some((_, index) => proves(d, index))).map(d => ({ where: blocking[d.finding - 1].where, text: `${d.text} (a flake; the fixer's counter-evidence: ${d.counterEvidence})`, owner: 'distributor', stage: 'ci' }))
// The evidence the fixer gave for a fold-in it found already done, or undefined without any.
const satisfiedEvidence = (fixed, foldIn, index) => answerFor(fixed.resolved, index).find(r => (r.evidence || '').trim())?.evidence
// The reason the fixer gave for leaving a fold-in undone, or undefined without one.
const declinedReason = (fixed, foldIn, index) => answerFor(fixed.declined, index).find(d => d.reason.trim())?.reason
// An unchanged tip is a fix only when there are no blocking findings and every fold-in is proven already satisfied or declined with its reason.
const everyFoldInSettled = (fixed, blocking, foldIn) => !blocking.length && foldIn.length > 0 && foldIn.every((f, index) => satisfiedEvidence(fixed, f, index) || declinedReason(fixed, f, index))
// An unchanged tip is a fix too when every blocking finding is answered in the pull request body or an item comment and every fold-in
// is answered there or proven already satisfied; at least one answer outside the tree is what the re-check then reads.
const outsideAnswers = (fixed) => (fixed.outside || []).filter(o => o.where.trim())
// A removal the same answer also lists in outside, on an unchanged tip, is that outside answer.
const answeredOutsideFinding = (fixed, index) => fixed.unchanged && outsideAnswers(fixed).some(o => proves(o, index))
// A blocking finding raised at an earlier tip than the one the fixer got that the tip already meets: the fixer's resolved entry with its evidence, which also answers a removal of it that carried no diff. An unchanged tip is a fix too when every blocking finding is so met.
const metAtLaterTip = (raisedEarlier, fixed, index) => Boolean(raisedEarlier) && Boolean(fixed.unchanged) && (fixed.resolved || []).some(r => proves(r, index) && (r.evidence || '').trim())
// A tester's finding so met needs no failing-first test either, since the tester judges the tip again; a carried one still proves itself.
const testerFindingMet = (raisedEarlier, fixed, index) => raisedEarlier === RAISED_EARLIER.tester && metAtLaterTip(raisedEarlier, fixed, index)
const answeredOutside = (fixed, blocking, foldIn, raisedEarlier) => {
  const answers = outsideAnswers(fixed)
  const blockingAnswered = blocking.every((_, index) => answers.some(o => proves(o, index)) || metAtLaterTip(raisedEarlier, fixed, index))
  const foldInAnswered = foldIn.every((f, index) => answerFor(answers, index).length > 0 || satisfiedEvidence(fixed, f, index) || declinedReason(fixed, f, index))
  const anyAnswer = answers.length > 0
  return anyAnswer && blockingAnswered && foldInAnswered
}
// Why a fixer's answer does not count as a fix, or null when it does.
function fixRejection(fixed, blocking, foldIn, raisedEarlier) {
  const { findingNumbers, ...rejection } = fixed.proofRejection ?? {}
  if (findingNumbers) return { ...rejection, lastBlocking: findingNumbers.map(number => blocking[number - 1]) }
  // Settled fold-ins leave the lane at the held tip; a round without blocking findings asks for no merge of main, so a merge there is unasked work.
  if (fixed.unchanged) return everyFoldInSettled(fixed, blocking, foldIn) || answeredOutside(fixed, blocking, foldIn, raisedEarlier) || (blocking.length > 0 && blocking.every((_, index) => metAtLaterTip(raisedEarlier, fixed, index))) || checkpointMet(fixed, blocking) ? null : { reason: 'the fixer changed nothing', lastBlocking: blocking }
  const mergeWasTheFinding = blocking.length === 1 && blocking[0].where === MERGEABLE_WHERE
  if (fixed.mergeOnly && !mergeWasTheFinding) return { reason: 'the fixer only merged main and fixed nothing', lastBlocking: blocking }
  return null
}
// A fixer may report absolute paths; an absolute path once hid a production change and skipped the gate.
const worktreeRelative = (files, worktree) => files.map(f => repoRelative(f, [worktree]))

// A removal is judged by the size of the diff the printer measured in the fixer's commits, for the path of the finding its proof names, or for the whole range when that finding names no path or its path carries no diff (a check may report where a rule is declared, not where it broke); the raiser reads the diff itself.
function withReadRemovals(regression, blocking, values, range, sentPaths) {
  const removalOf = (proof) => {
    const finding = blocking.find((_, index) => proves(proof, index))
    const path = finding ? findingPath(finding.where) : ''
    const ofPath = path ? values[`diff${sentPaths.indexOf(path)}`] : null
    const untouched = path && !ofPath?.size
    const measured = path && !untouched ? ofPath : values.diffall
    return { size: measured.size, path: untouched ? '' : path, untouchedPath: untouched ? path : '', range }
  }
  return regression.map(proof => proof.resolution === 'removed' ? { ...proof, removal: removalOf(proof) } : proof)
}

// A merge of main onto the held tip changes nothing of the lane only when its tree is the one git itself produces for its parents;
// a merge git cannot merge cleanly (non-zero exit) holds a resolved conflict, and a tree that differs holds an edit inside the merge commit.
const cleanMerge = (values) => values.mergetree?.code === 0 && values.tree?.code === 0 && Boolean(values.tree.out) && values.mergetree.out.split('\n')[0] === values.tree.out
// The facts of a fixer's answer against the tip it started from and the outcome they decide: flake, disputed, rejected or accepted.
// The lane acts on the outcome and keeps its own state; the relay line is read and no git command failed before this runs.
export function judgeFix(A) {
  const { answer, values, sentPaths, raisedEarlier } = A
  const blocking = A.findings
  const foldIn = A.foldInEntries
  const heldTip = A.tip
  const facts = { ...answer, ...Object.fromEntries(['outside', 'disputed', 'resolved', 'declined'].filter(key => answer[key]).map(key => [key, relativeEntries(answer[key], A.roots)])), regression: withReadRemovals(answer.regression || [], blocking, values, `${heldTip}..${values.head.out}`, sentPaths), tip: values.head.out, heldTip, unchanged: sameCommit(values.head.out, heldTip), unpushed: !sameCommit(values.remote.out, values.head.out), mergeOnly: mergedOnto(values, heldTip) && cleanMerge(values), mergedPaths: values.merged.paths ?? [], mergedCut: (values.merged.count ?? 0) > (values.merged.paths ?? []).length }
  const { proofRejection, proofNotes } = judgeProofs(facts, blocking, raisedEarlier)
  const fixed = { ...facts, proofRejection, proofNotes }
  const relative = worktreeRelative(fixed.files, A.worktree)
  const disputed = fixed.disputed.length > 0
  const rejection = disputed ? null : fixRejection(fixed, blocking, foldIn, raisedEarlier)
  const flake = disputed && isFlakeDispute(A, fixed, blocking)
  let outcome = 'accepted'
  if (flake) outcome = 'flake'
  else if (disputed) outcome = 'disputed'
  else if (rejection) outcome = 'rejected'
  return {
    ...facts,
    proofNotes,
    outcome,
    flakes: flake ? disputeFlakes(fixed, blocking) : [],
    rejection,
    outsidePaths: relative.filter(f => /^~?\//.test(f)),
    touchesProduction: Boolean(fixed.mergeResolvedLaneConflict) || relative.some(path => isProduction(path, A.productionPaths)),
    answeredOutside: fixed.unchanged && answeredOutside(fixed, blocking, foldIn, raisedEarlier),
    checkpointMet: fixed.unchanged && checkpointMet(fixed, blocking),
    settled: everyFoldInSettled(fixed, blocking, foldIn),
    foldInDeclined: Object.fromEntries(foldIn.map((f, index) => [f.where, declinedReason(fixed, f, index)]).filter(([, reason]) => reason)),
    foldInEvidence: Object.fromEntries(foldIn.map((f, index) => [f.where, satisfiedEvidence(fixed, f, index)]).filter(([, evidence]) => evidence)),
  }
}
