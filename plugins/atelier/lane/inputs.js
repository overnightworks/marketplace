import { routingRefusal, routingTables } from './choice.js'
import { SHA, sameCommit } from './commit.js'
import { FULL_SHA, badEntry } from './record.js'
import { FINDING, FOLLOWUP } from './schemas.js'

const isCommandMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([path, command]) => path.length > 0 && typeof command === 'string' && command.length > 0)
const isPathList = (value) => Array.isArray(value) && value.every(path => typeof path === 'string' && path.length > 0)

const isBoolean = (value) => typeof value === 'boolean'
const isText = (value) => typeof value === 'string' && /\S/.test(value)
const isRisk = (value) => ['normal', 'material'].includes(value)
const isReviewer = (value) => ['claude', 'codex'].includes(value)
const isExperimentTag = (value) => typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value)
const drivesNothing = (_, args) => !args.e2e && args.e2eAfterCi === undefined
const isRepoOrNone = (value) => !value || /^[\w.-]+\/[\w.-]+$/.test(value)

// The form of each optional argument, judged only when it is given, in the order the refusals are named: the argument, whether it holds and the refusal.
const OPTIONAL_FORMS = [
  { name: 'productionPaths', holds: isPathList, refusal: 'productionPaths must be a list of path prefixes' },
  { name: 'ledgers', holds: isPathList, refusal: 'ledgers must be a list of file paths' },
  { name: 'generated', holds: isCommandMap, refusal: 'generated must map file paths to regenerate commands' },
  // A misspelled choice must never fall back to its default: a misspelled risk would silently drop the material lane's final gate.
  { name: 'risk', holds: isRisk, refusal: 'risk must be "normal" or "material"' },
  { name: 'reviewer', holds: isReviewer, refusal: 'reviewer must be "claude" or "codex"' },
  // The tag is a value the lane record stores (aco's docs/specs/lane-record.spec.md owns the schema), so a malformed one fails here.
  { name: 'experiment', holds: isExperimentTag, refusal: 'experiment must be 1 to 40 lowercase letters, digits or hyphens' },
  // The head's word that this run is the first after a re-cut or a redone landing; a stray string must never count as true.
  { name: 'recut', holds: isBoolean, refusal: 'recut must be true or false' },
  // The head's word that the lane's e2e drives nothing locally, so its tester starts after the CI read; a stray string must never count as true.
  { name: 'e2eAfterCi', holds: isBoolean, refusal: 'e2eAfterCi must be true or false' },
  // The head's word, with its reason, that the lane changes nothing a person or agent drives, so no tester runs; the lane never infers it from prose.
  { name: 'e2eNone', holds: isText, refusal: 'e2eNone must be a non-empty string: the reason no entry point is driven' },
  { name: 'e2eNone', holds: drivesNothing, refusal: 'e2eNone excludes e2e and e2eAfterCi: a lane drives something or it does not' },
  // The operator's words, as the item quotes them; the lane's one entry to routing above the effort cap and to models the table lacks.
  { name: 'operatorWord', holds: isText, refusal: 'operatorWord must be a non-empty string: the operator\'s words as the item quotes them' },
  // Every gh call names the repository explicitly: agents start in the head's own checkout, which may be another repository.
  { name: 'repo', holds: isRepoOrNone, refusal: 'repo must be owner/name' },
]

const LAND_BESIDE = ['build', 'fixFirst', 'foldIn', 'deltaFrom', 'answers']
// Why the arguments cannot start a landing run, or null.
function landInputProblem(args) {
  if (args.land === undefined) return null
  if (args.land !== true) return 'land must be true'
  if (!/^[1-9]\d*$/.test(args.pr) || !FULL_SHA.test(args.tip)) return 'land needs pr, a positive number, and tip, the full sha of the pull request head the head looked at: aco land pins it'
  const beside = LAND_BESIDE.filter(key => args[key] !== undefined)
  return beside.length ? `land starts no builder, fixer or reviewer, so ${beside.join(', ')} cannot go with it` : null
}

// Why the arguments name no one way to start a run on an issue item, or null.
function startProblem(args) {
  const need = ['item', 'worktree', 'branch', 'contract', ...(args.e2eNone === undefined ? ['e2e'] : []), 'scratch']
  const missing = need.filter(k => !args[k])
  if (missing.length) return `missing args: ${missing.join(', ')}`
  if (!/^[1-9]\d*$/.test(String(args.item))) return 'item must be a GitHub issue number: the lane carries only issue items, and an issue-less claim runs by hand'
  if (args.pr && !args.tip) return 'with pr, pass tip (the PR head sha) so the first delta range is right'
  if (args.build && (args.pr || args.tip)) return 'build starts a lane, tip alone continues one that has no pull request yet and pr + tip start a new run on an open pull request; pass one of them'
  if (!args.tip && !args.build) return 'pass build (a brief), tip, or pr + tip'
  return landInputProblem(args)
}

// Why an optional argument's form refuses the run, or null.
const formProblem = (args) => OPTIONAL_FORMS.find(({ name, holds }) => args[name] !== undefined && !holds(args[name], args))?.refusal ?? null

// Why the form, the choices or the carried entries of the arguments cannot start a run, or null.
function argumentProblem(args) {
  const problem = startProblem(args) || formProblem(args)
  if (problem) return problem
  const routingProblem = args.routing === undefined ? null : routingRefusal(args.routing, routingTables(args))
  return routingProblem || badEntry('fixFirst', args.fixFirst, FINDING) || badEntry('foldIn', args.foldIn, FOLLOWUP)
}

// Whether the head carries a batch in, so the run starts at the fixer.
export const carriesEntries = (args) => args.fixFirst?.length || args.foldIn?.length
// pr, tip and deltaFrom = tip without a batch is the pull run: the head's word that the lane is approved at tip and needs main. It is read before the refusal is returned, so it compares the two shas as strings and throws for neither a number nor a list.
export const isPullRun = (args) => Boolean(args.pr) && sameCommit(String(args.deltaFrom), String(args.tip)) && !carriesEntries(args)

// Why deltaFrom cannot name the run's delta, or null.
function deltaFromProblem(args) {
  if (args.deltaFrom && !(typeof args.deltaFrom === 'string' && SHA.test(args.deltaFrom))) return 'deltaFrom is not a sha'
  // Without a pull request, fixFirst or foldIn an empty delta has no reviewer to satisfy, and the lane cannot verify an earlier approval; the head names the honest resume. With a batch, the fixer's commits are the delta.
  if (sameCommit(args.deltaFrom, String(args.tip)) && !carriesEntries(args) && !isPullRun(args)) return 'deltaFrom is the tip, so the delta is empty and nothing is reviewed. Start the run again without deltaFrom for a full review, name the commit before the commits no reviewer has seen as deltaFrom, or pass fixFirst or foldIn for a run that starts at the fixer.'
  return null
}

// Why the arguments alone refuse the run, before any agent starts, as {reason}, or null. A refusal of deltaFrom ends with the run's view (routing, history, spend), which it says with inRunView.
export function inputRefusal(args) {
  const reason = argumentProblem(args)
  if (reason) return { reason }
  const deltaReason = deltaFromProblem(args)
  if (deltaReason) return { reason: deltaReason, inRunView: true }
  // A number or a list passes a sha's pattern test and then throws where two commits are compared. It is judged last, so it hides no other refusal.
  return args.tip && typeof args.tip !== 'string' ? { reason: 'tip is not a sha' } : null
}
