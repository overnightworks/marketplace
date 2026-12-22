const SYNC_TRIES = 3  // merges of origin/main the sync makes while each one is clean and trunk has moved on again

// A clean sync that leaves the tip without origin/main: no problem, no note, no conflict in git's merge of the two. Trunk moved while the sync merged, so merging again is the cure.
const trunkMovedDuringSync = (synced) => Boolean(synced) && !synced.problem && !synced.commandFailed && !synced.note && synced.values.main.code === 1 && synced.values.conflict?.code === 0

// A merge conflict the sync could not resolve by its own rules (ledgers, generated files) becomes a finding for a fresh fixer, the way CI's conflict finding does.
const SYNC_CONFLICT_RULE = 'the lane contains origin/main before its review'
const isSyncConflictFinding = (f) => f.where === MERGEABLE_WHERE && f.rule === SYNC_CONFLICT_RULE
const conflictedPathsOf = (blocking) => blocking.filter(isSyncConflictFinding).flatMap(f => f.paths ?? [])

// The conflict of the sync's merge-tree read, or null when the sync keeps its escalation: no conflict read (an error, a clean merge, a first line that is no tree),
// or every conflicted path is one the sync's own rules resolve and the list is complete.
function syncConflictOf(values, covered) {
  const read = values.conflict
  if (read?.code !== 1 || !FULL_SHA.test(read.tree || '') || !read.paths?.length) return null
  const cut = read.count > read.paths.length
  return !cut && read.paths.every(path => covered.includes(path)) ? null : { paths: read.paths, cut }
}

const syncConflictFinding = ({ paths, cut }) => ({ where: MERGEABLE_WHERE, kind: 'defect', text: `the lane conflicts with origin/main in ${paths.join(', ')}${cut ? ' and more' : ''}`, rule: SYNC_CONFLICT_RULE, evidence: paths.join(', '), paths })

// git merged the two parents of the merge cleanly, or every path it could not merge is one the sync's own rules resolve and the list is complete.
const conflictsCovered = (read, covered) => read?.code === 0 || (read?.code === 1 && read.count === read.paths?.length && read.paths.every(path => covered.includes(path)))

// A pull run's merge is mechanical when it is the one commit on the approved tip, brings in a commit of origin/main, conflicted only in generated files and ledgers and changes no other path beyond git's own merge.
// The remerge diff alone shows nothing for a modify/delete or binary conflict resolved to the side git left in the tree, so git's merge of the parents is read too.
function isMechanicalMerge(values, approved, covered) {
  const { parents, second_parent_in_main: secondParent, merged } = values
  const paths = merged.paths ?? []
  return mergedOnto(values, approved) && parents.out.split('\n').length === 2 && secondParent.code === 0 && conflictsCovered(values.remerge, covered) &&
    merged.code === 0 && (merged.count ?? 0) === paths.length && paths.every(path => covered.includes(path))
}

// The sentences that make a reviewer read a merge fix as the merge it is: each conflicted path against both sides, and every other path the merge commits change.
function mergeReading({ conflicted, merged, mergedCut, generatedPaths }) {
  if (!conflicted.length) return ''
  const others = merged.filter(path => !conflicted.includes(path) && !generatedPaths.includes(path))
  return ` The fix merges origin/main, which conflicted in ${conflicted.join(', ')}: for each of those paths check that main's change survives (git diff M^1 M -- <path>) and that the lane's survives (git diff M^2 M -- <path>), M being the merge commit; a lost intent or behaviour neither side had is blocking.` +
    others.map(path => ` The merge commit also changes ${path}; check that it keeps main's change and adds no behaviour.`).join('') +
    (mergedCut ? ` The list of paths the merge commits change is cut at ${PRINTED_PATH_LIMIT}: read the rest with git log --first-parent --merges --remerge-diff --name-only --format=.` : '')
}
