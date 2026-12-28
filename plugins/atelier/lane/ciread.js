// What the CI step's values say: the failing checks split into the lane's own and main's, the merge door, the withheld advisories and whether the listing proves green.

import { RELAY_SHARED } from './baked.js'
import { CI_CHECK_RULE_PREFIX, MERGEABLE_WHERE } from './ci.js'
import { findingPath } from './schemas.js'

// The gate check that collects many causes under one name; a pull request adds causes (undeclared loosenings, unmatched declarations) that its base tip's run never judges.
const VERDICT_CHECK = RELAY_SHARED.VERDICT_CHECK
// The Sonar check beside the verdict: with both red and nothing else open, only quality's merge door can tell whether the pull request merges.
const SONAR_CHECK = RELAY_SHARED.SONAR_CHECK
// The word the history keeps for a CI read whose red the merge door's dry run accepted.
const DOOR_VERDICT = 'DOOR'
// A shared check is the lane's own red when its job fails a test the same check's job on the base tip did not; a job that names no failing test stays shared by its name.
const failsOtherTests = (red, name, baseFailed) => (red?.find(job => job.name === name)?.failedTests ?? []).some(test => !(baseFailed[name] ?? []).includes(test))

// The checks red on main too that stay shared: the verdict check goes when its log names a cause only the pull request has, and a check goes when its job fails a test main's did not.
function sharedWithMain({ sharedByName, jobLog, red, baseFailed }) {
  const pullOnly = sharedByName.includes(VERDICT_CHECK) && jobLog?.pull_only
  return (pullOnly ? sharedByName.filter(name => name !== VERDICT_CHECK) : sharedByName).filter(name => !failsOtherTests(red, name, baseFailed))
}

// The failing findings of checks main does not share, and every finding that names a file the lane changed: a shared check's red entries and findings named by it are left out otherwise.
function ownFailing({ shared, red = [], failing = [], files = [] }) {
  const sharedFindingKeys = new Set(red.filter(job => shared.includes(job.name)).flatMap(job => job.findings.map(entry => `${entry.where}\n${entry.rule}`)))
  const inChangedFile = entry => files.includes(findingPath(entry.where))
  return failing.filter(entry => inChangedFile(entry) || (!sharedFindingKeys.has(`${entry.where}\n${entry.rule}`) && ![entry.where, String(entry.rule).replace(CI_CHECK_RULE_PREFIX, '')].some(name => shared.includes(name))))
}

const readFailure = (read, command) => read.code === 0 ? null : `${command} exited ${read.code}: ${read.err ?? ''}`

// An accepted dry run settles the verdict whatever its log says, so only another outcome needs the log read.
const verdictLogError = (jobLog, door) => {
  if (jobLog?.code === 0 || door?.code === 0) return null
  const reason = jobLog ? jobLog.err || `gh run view exited ${jobLog.code}` : 'it has no job link'
  return `the verdict check is red on head and on the base tip, but its job log could not be read: ${reason}`
}

// The first reason the ci step's readings cannot prove the state, in words.
const ciReadError = ({ runsError, changedError, rulesError, verdictLogError: logError }) => [
  runsError && `the workflow runs of the pull request head could not be read: ${runsError}`,
  changedError && `the changed files of the pull request could not be listed: ${changedError}`,
  rulesError && `the required checks of the base branch could not be read: ${rulesError}`,
  logError,
].find(Boolean)

// Whether the CI read proves green, by the listing and every reading it needs: the watcher's green on checks that are not only late, or, for a watcher that names nothing, the read alone once no run of the head is open.
function greenProof({ watched, unnamed, sharedRerun, open, rules, missingRequired, listed, headruns, changed }) {
  const onlyLate = onlyLateChecks({ watched, sharedRerun, open, rules, missingRequired })
  const watcherGreen = watched.green && !sharedRerun && !onlyLate
  const claimed = watcherGreen || (unnamed && !(headruns.open || []).length)
  const unproven = watcherGreen || onlyLate ? listed : null
  const rulesError = readFailure(rules, 'gh api')
  const runsError = readFailure(headruns, 'gh run list')
  const changedError = readFailure(changed, 'gh api')
  const proven = claimed && !listed && !rulesError && !runsError && !changedError
  const green = watcherGreen || proven
  return { green, unproven, proven, rulesError, runsError, changedError }
}

// Why the CI read is still pending, or null once it is green or has a red to answer.
function pendingOf({ checks, headruns, open, missingRequired, green, failing }) {
  const settled = green || failing.length || open.some(c => c.bucket === 'fail')
  return settled ? null : pendingReason([...open.filter(c => c.bucket === 'pending').map(c => c.name), ...(headruns.open || []), ...missingRequired], noCheckDelivered(checks, headruns))
}

// What a round's stop reports: a round this read alone settles says what it cannot show, any other the reading that failed.
const readReasons = ({ unnamed, readError, proven, pending, listed }) => ({
  readError: unnamed ? null : readError,
  unshown: unnamed && !proven && !pending ? readError || listed : null,
})

// What the lane reads from the ci step: the head, the paths aco check names outside the claim, the red shared with main, the red a fixer may not remove, why the listing does not prove green, and the watcher's verdict corrected by the printed listing.
export function readCi({ values, sentPaths, watched, rerun }) {
  // The printer names the changed files among the sent paths by their positions.
  const { checks, rules, headruns, changed, head, uncovered, unclosed_parent: unclosedParent, shared: sharedByName, base_failed: baseFailed, files, log: jobLog, door } = { files: values.changed_index.map(position => sentPaths?.[position]).filter(Boolean), ...values }
  // The verdict collects many causes under one name: a pull-request-only cause in its closing line is the lane's own, whatever main's red.
  const sharedGate = sharedByName?.includes(VERDICT_CHECK)
  const shared = sharedWithMain({ sharedByName, jobLog, red: watched.red, baseFailed })
  // The printer reads a job log only for the red verdict check; its values name the red a fixer may not remove and the cause only a pull request has.
  const listed = unprovenGreen({ checks, rules })
  const open = checks.open
  // A re-run watches only the jobs it re-ran: its green leaves a red shared with main in the listing, which stays red, not unproven.
  const sharedRerun = Boolean(rerun) && watched.green && open.length > 0 && open.every(c => c.bucket === 'fail' && shared?.includes(c.name))
  // Unfinished CI is no finding: a watcher entry the listing does not back (nothing failed, something still runs) waits unless it is the merge conflict.
  const missingRequired = missingRequiredChecks(checks, rules)
  const stillRunning = open.some(c => c.bucket === 'pending') || (headruns.open || []).length > 0 || missingRequired.length > 0
  const failing = watcherDecides({ watched, sharedRerun, open, stillRunning }) ? watched.failing : failedCheckFindings(open)
  const withheld = withheldAdvisory(failing, files)
  const ownRed = ownFailing({ shared, red: watched.red, failing: failing.filter(entry => !withheld.includes(entry)), files })
  // A watcher that is not green and names nothing, over a listing without a failed check, leaves this read alone to settle the round: green, pending, or neither.
  const unnamed = !watched.green && !watched.failing?.length && !open.some(c => c.bucket === 'fail')
  const { green, proven, unproven, rulesError, runsError, changedError } = greenProof({ watched, unnamed, sharedRerun, open, rules, missingRequired, listed, headruns, changed })
  const readError = ciReadError({ runsError, changedError, rulesError, verdictLogError: sharedGate ? verdictLogError(jobLog, door) : null })
  const names = failing.map(f => `"${f.where}"`).join(', ')
  const state = ciState(proven, names)
  const pending = pendingOf({ checks, headruns, open, missingRequired, green, failing })
  return withDoor({
    head, uncovered, unclosedParent, shared, withheld, failing, ownRed, green, unproven, pending, proven,
    ...readReasons({ unnamed, readError, proven, pending, listed }),
    verdict: ciVerdict(proven, pending),
    sharedOnly: shared.length + withheld.length > 0 && ownRed.length === 0,
    state,
  }, { door, open, jobLog })
}

const watcherDecides = ({ watched, sharedRerun, open, stillRunning }) => {
  const unbackedFinding = stillRunning && !open.some(c => c.bucket === 'fail') && !watched.failing?.some(f => f.where === MERGEABLE_WHERE)
  return !sharedRerun && (watched.green || (watched.failing?.length && !unbackedFinding))
}
// A required check that appears only after the others finished is missing from a readable listing, which is pending, not red.
const missingRequiredChecks = (checks, rules) => !checks.count ? [] : Object.entries(rules.required || {}).filter(([, bucket]) => bucket === 'missing').map(([name]) => name)
// gh pr checks exits 1 with "no checks reported" when the head has no check at all; an empty listing exits 0.
const noCheckDelivered = (checks, headruns) => {
  const noCheckListed = checks.code === 0 || (checks.code === 1 && /no checks reported/.test(checks.err || ''))
  return noCheckListed && !checks.count && !(headruns.open || []).length
}
const onlyLateChecks = ({ watched, sharedRerun, open, rules, missingRequired }) => watched.green && !sharedRerun && open.length === 0 && missingRequired.length > 0 && missingRequired.length === Object.keys(rules.required).length

// Why the CI read is pending: the names still waiting, or that no check registered within the delivery bound, or null when none waits.
function pendingReason(waiting, undelivered) {
  if (undelivered && !waiting.length) return 'No CI check registered on the head within the delivery bound of about 20 minutes after the push; GitHub delivered no run.'
  const names = [...new Set(waiting)].map(name => `"${name}"`)
  return names.length ? `CI has not finished and the watcher's budget ended: ${names.join(', ')} still pending.` : null
}

function ciState(proven, names) {
  if (proven) return 'green'
  return names ? `red (${names})` : 'not green'
}

// The word the history keeps for one CI read.
function ciVerdict(proven, pending) {
  if (proven) return 'GREEN'
  return pending ? 'PENDING' : 'RED'
}

// What the merge door's dry run (the ci step's door value, absent when the printer did not ask it) makes of the CI read: exit 0 accepts the red, so no red entry is a finding for a fixer;
// a refusal with Sonar green and a verdict log of only declared loosenings is the head's, since no fixer can remove a declared loosening; every other read keeps the routing of the red checks.
function withDoor(ci, { door, open, jobLog }) {
  if (!door) return ci
  if (door.code === 0) return { ...ci, doorOpens: true, failing: [], ownRed: [], verdict: DOOR_VERDICT, state: 'the merge door accepts the red' }
  const sonarRed = open.some(check => check.name === SONAR_CHECK)
  return !sonarRed && jobLog?.code === 0 && jobLog.loosenings ? { ...ci, doorRefusal: { code: door.code, line: door.err ?? '' } } : ci
}

// An advisory finding names a package and a manifest or lockfile: when the pull request does not change that path, a base that moved on caused it, so the lane withholds it as it withholds a shared check's findings.
const withheldAdvisory = (failing, files) => failing.filter(entry => entry.advisory === true && findingPath(entry.where) !== '' && !files.includes(findingPath(entry.where)))

// The printed values, not the watcher's word, decide whether CI counts as green; null means they prove it.
function unprovenGreen({ checks, rules }) {
  if (checks.code !== 0 || !checks.count) return `no checks are listed for the pull request head (gh pr checks exited ${checks.code}: ${checks.err ?? ''})`
  return [
    ...checks.open.map(c => `check "${c.name}" is ${c.bucket}, not pass or skipping`),
    ...Object.entries(rules.required || {}).filter(([, bucket]) => bucket !== 'pass').map(([name, bucket]) => bucket === 'missing' ? `required check "${name}" is missing from the listing` : `required check "${name}" is ${bucket}, not pass`),
  ].join('; ') || null
}

// A watcher that answers red without quoting a log leaves the fixer nothing to act on; the printed listing still names the red checks.
function failedCheckFindings(openChecks = []) {
  return openChecks.filter(c => c.bucket === 'fail').map(c => ({
    where: c.name, kind: 'defect', rule: `${CI_CHECK_RULE_PREFIX}${c.name}`, text: `The check "${c.name}" is red, and the CI watcher quoted no log for it.`, evidence: `The relay's ci line lists "${c.name}" in the fail bucket; read its log with gh run view.`,
  }))
}
