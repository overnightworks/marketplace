import { MERGEABLE_WHERE } from './ci.js'
import { FULL_SHA } from './record.js'
import { PRINTED_PATH_LIMIT } from './relayline.js'

export const SYNC_TRIES = 3  // merges of origin/main the sync makes while each one is clean and trunk has moved on again

// A clean sync that leaves the tip without origin/main: no problem, no note, no conflict in git's merge of the two. Trunk moved while the sync merged, so merging again is the cure.
export const trunkMovedDuringSync = (synced) => Boolean(synced) && !synced.problem && !synced.commandFailed && !synced.note && synced.values.main.code === 1 && synced.values.conflict?.code === 0

// A merge conflict the sync could not resolve by its own rules (ledgers, generated files) becomes a finding for a fresh fixer, the way CI's conflict finding does.
const SYNC_CONFLICT_RULE = 'the lane contains origin/main before its review'
const isSyncConflictFinding = (f) => f.where === MERGEABLE_WHERE && f.rule === SYNC_CONFLICT_RULE
export const conflictedPathsOf = (blocking) => blocking.filter(isSyncConflictFinding).flatMap(f => f.paths ?? [])

// The conflict of the sync's merge-tree read, or null when the sync keeps its escalation: no conflict read (an error, a clean merge, a first line that is no tree),
// or every conflicted path is one the sync's own rules resolve and the list is complete.
export function syncConflictOf(values, covered) {
  const read = values.conflict
  if (read?.code !== 1 || !FULL_SHA.test(read.tree || '') || !read.paths?.length) return null
  const cut = read.count > read.paths.length
  return !cut && read.paths.every(path => covered.includes(path)) ? null : { paths: read.paths, cut }
}

export const syncConflictFinding = ({ paths, cut }) => ({ where: MERGEABLE_WHERE, kind: 'defect', text: `the lane conflicts with origin/main in ${paths.join(', ')}${cut ? ' and more' : ''}`, rule: SYNC_CONFLICT_RULE, evidence: paths.join(', '), paths })

// The sentences that make a reviewer read a merge fix as the merge it is: each conflicted path against both sides, and every other path the merge commits change.
export function mergeReading({ conflicted, merged, mergedCut, generatedPaths }) {
  if (!conflicted.length) return ''
  const others = merged.filter(path => !conflicted.includes(path) && !generatedPaths.includes(path))
  return ` The fix merges origin/main, which conflicted in ${conflicted.join(', ')}: for each of those paths check that main's change survives (git diff M^1 M -- <path>) and that the lane's survives (git diff M^2 M -- <path>), M being the merge commit; a lost intent or behaviour neither side had is blocking.` +
    others.map(path => ` The merge commit also changes ${path}; check that it keeps main's change and adds no behaviour.`).join('') +
    (mergedCut ? ` The list of paths the merge commits change is cut at ${PRINTED_PATH_LIMIT}: read the rest with git log --first-parent --merges --remerge-diff --name-only --format=.` : '')
}

export const SYNC_ANSWER = { properties: { note: { type: 'string', description: 'what stopped the merge: the conflicting paths, or the failed command and its output' } } }

// The sync step's brief: merge main into the lane and hand every conflict that is no ledger or generated file back.
export function syncBrief({ facts, branch, hasLedgers, hasGenerated, worktree }) {
  const git = `git -C '${worktree}'`
  const either = hasLedgers || hasGenerated
  const andGeneratedFiles = hasGenerated ? ' and the generated files' : ''
  const runGenerators = hasGenerated ? `run each generated file's command, then \`${git} add\` its path yourself (the command need not stage it), ` : ''
  const resolveConflicts = either
    ? `Conflicts only in the append-only ledgers${andGeneratedFiles}: resolve them as the lane facts say, ${runGenerators}commit the merge, run \`${git} push origin '${branch}'\`. `
    : ''
  return (
    `${facts}\nBring the lane up to date with main and change nothing else. Run each command exactly as written, with its -C option. Run \`${git} fetch origin && ${git} merge-base --is-ancestor origin/main HEAD\`; when it exits 0, the lane already contains main: change nothing. ` +
    `Otherwise run \`${git} merge origin/main\`; when it merges cleanly, run \`${git} push origin '${branch}'\`. ` +
    resolveConflicts +
    (hasGenerated ? `Only when a command fails, or its path is still unmerged after \`${git} add\`, run \`${git} merge --abort\` and put the command and its output in note. ` : '') +
    (either ? `Any other conflict: ` : `Any conflict: `) +
    `run \`${git} merge --abort\`, confirm \`${git} status --porcelain\` is empty, push nothing, and put the conflicting paths in note. Last, whatever happened,`
  )
}
