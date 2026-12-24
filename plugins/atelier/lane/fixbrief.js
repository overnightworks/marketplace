// What a fixer is asked: the schema of its answer, its brief, the merge instruction and the rule sentences of that brief, and the words its round and its test reports are told in.

import { MERGEABLE_WHERE } from './ci.js'
import { IN_PLACE_RULE } from './schemas.js'
import { stoppedStepFacts } from './stopped.js'

// The one finding the lane writes when a builder ends without a result (checkpointOrFail) and a fixer reading it may find already met.
export const CHECKPOINT_FINDING_WHERE = 'the build brief'
// What the fixer reports of a regression test on either side of its fix: it ran and passed, ran and failed, or was not run on this machine.
export const TEST_STATES = { passed: 'passed', failed: 'failed', notRun: 'not run' }
const TEST_STATE = { type: 'string', enum: Object.values(TEST_STATES) }

// What a fix round is, which decides how its fixer merges main and whether a disputed CI batch is a flake: a review round, a batch the head carried over,
// a batch of CI findings only, or CI findings together with the tester's or a carried batch. A sync conflict is no CI finding.
export const ROUND = { review: 'review', head: 'head', ci: 'ci', mixed: 'mixed' }
const isCiRound = (round) => round === ROUND.ci || round === ROUND.mixed

export const WHOLE_FILE_FINDING_RULE = `A scanner finding whose message covers the whole file (for example "in this file") is fixed at every occurrence in that file, not only at the reported line.`
export const PROBE_REPORT_RULE = `a probe you saw fail and then acted on is reported before the entry that passes, and the last entry per finding is its proof`
export const FOLLOWUPS_ONLY_TASK = 'There are no blocking findings; your whole task is the follow-ups below:'
export const RESOLVE_CONFLICTS = `resolve conflicts so both sides' behaviour holds, and set mergeResolvedLaneConflict true when files this lane changed needed resolution`
// How a fixer resolves the merge, for every branch that merges main: a merge commit stays a pure merge, and sides that cannot both hold go back to the head.
export const MERGE_RULES = `Keep both sides' intent in every hunk. The merge commit holds only conflict resolutions and regenerated generated files; adaptations to main's change and fixes the static checks ask for go in commits after the merge, and the static checks run after the last merge. ` +
  `When both sides change the meaning of the same lines incompatibly, run \`git merge --abort\`, commit nothing and answer blocked, naming the path, the hunk and both sides' intent.`

// A round without blocking findings is no integration step: a CI fixer's mergeable finding owns the merge of main.
function mergeInstruction(blocking, ciRound) {
  if (!blocking) return 'Do not merge origin/main: this round asks for the follow-ups only.'
  if (ciRound) return `Merge origin/main only for a finding whose where is "${MERGEABLE_WHERE}" (a merge commit; ${RESOLVE_CONFLICTS}). ${MERGE_RULES} For any other CI finding, fix the red in commits; when it lies outside the diff or passed on your own re-run, dispute it with your evidence (name the main commit that fixes it, if one does), commit nothing and never answer it with a merge of main: the head decides whether a merge answers it. A red the lane withheld as red on main too (a shared check, an advisory finding in a file this pull request does not change) is not in your findings and not yours to fix: change no dependency, override or lockfile for it.`
  return `Merge origin/main if it moved, before or after your fixes (a merge commit; ${RESOLVE_CONFLICTS}). ${MERGE_RULES}`
}

export const FIX = {
  type: 'object',
  required: ['mergeResolvedLaneConflict', 'files', 'disputed', 'regression', 'blocked'],
  properties: {
    mergeResolvedLaneConflict: { type: 'boolean' },
    files: { type: 'array', items: { type: 'string' } },
    disputed: {
      type: 'array',
      description: 'findings you did not fix because the evidence contradicts them',
      items: { type: 'object', required: ['finding', 'where', 'text', 'counterEvidence'], properties: { finding: { type: 'integer', minimum: 1, description: 'the number of the blocking finding in the list you were given' }, where: { type: 'string' }, text: { type: 'string' }, counterEvidence: { type: 'string' } } },
    },
    resolved: {
      type: 'array',
      description: 'fold-ins you found already done: left in the worktree by an earlier fixer whose fix was not accepted, or already satisfied by the lane tip, each by its number in the fold-in list (foldIn); a blocking finding the tip already meets carries its number (finding)',
      items: { type: 'object', required: ['where', 'text', 'evidence'], properties: { finding: { type: 'integer', minimum: 1, description: 'the number of the blocking finding in the list you were given' }, foldIn: { type: 'integer', minimum: 1, description: 'the number of the fold-in in the list you were given' }, where: { type: 'string' }, text: { type: 'string' }, evidence: { type: 'string', description: 'the test, probe cell or line that already satisfies it' } } },
    },
    declined: { type: 'array', description: `fold-ins you leave undone because they do not meet the in-place rule (${IN_PLACE_RULE}); each by its number in the fold-in list (foldIn) with the reason`, items: { type: 'object', required: ['foldIn', 'reason'], properties: { foldIn: { type: 'integer', minimum: 1, description: 'the number of the fold-in in the list you were given' }, where: { type: 'string' }, reason: { type: 'string' } } } },
    outside: { type: 'array', description: 'blocking findings and fold-ins you answered by editing the item body, posting an item comment or returning the amended pull request text in body, with no commit: a blocking finding by its number in the blocking list (finding), a fold-in by its number in the fold-in list (foldIn), and the body section or comment URL (where)', items: { type: 'object', required: ['where'], properties: { finding: { type: 'integer', minimum: 1 }, foldIn: { type: 'integer', minimum: 1 }, where: { type: 'string' } } } },
    regression: {
      type: 'array',
      description: "empty only when no blocking finding needs a proof; otherwise every test you add, strengthen or keep for a blocking finding, and every probe cell you run for it, under that finding's number in the blocking list you were given",
      items: { type: 'object', required: ['finding', 'test', 'before', 'after'], properties: { finding: { type: 'integer', minimum: 1, description: 'the number of the blocking finding in the list you were given' }, resolution: { type: 'string', enum: ['removed'], description: 'for a finding of any kind whose fix only deletes dead code or a test that pins no behaviour, instead of changing behaviour or adding a test' }, test: { type: 'string' }, before: TEST_STATE, after: TEST_STATE, notRun: { type: 'string', description: 'required when before or after is not run, except for a test-gap whose test passed after the fix and names a mutation: why this machine could not run the test (a refused command, a machine another lane holds); CI on the pushed tip is its proof' }, mutation: { type: 'string', description: 'for a test-gap finding: the production change, made and reverted, under which the test fails; it goes here and not inside test' } } },
    },
    noBehaviourChange: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'the numbers of the blocking findings whose fix changes no behaviour of the code (formatting, lint, a ratchet baseline, a clone pair, a coverage floor, a code-smell rule, an ID marker); leave out a finding whose fix changes behaviour, and list none when unsure' },
    briefMet: { type: 'boolean', description: `true only when the one finding is the unfinished checkpoint of the build brief (where "${CHECKPOINT_FINDING_WHERE}") and the checkpoint already meets the brief with its checks green, so you changed nothing` },
    body: { type: 'string', description: 'only when your fix changes what the pull request body says: the whole amended proof text, which the lane screens for local paths and posts, so it names only repository-relative paths; never patch the body yourself' },
    summary: { type: 'string' }, blocked: { type: 'boolean' }, blockedReason: { type: 'string' },
  },
}

const fixerSubject = (pr, branch) => (pr ? `PR #${pr}` : `branch ${branch}`)
const acoCheckDuty = (pr) => (pr ? ` Run \`aco check ${pr}\` from the worktree; closing a parent item is the head's, so add no closing line for one.` : '')

export function fixerBrief({ facts, branch, pr, bodyDuty, tip, source, round, blocking, foldIns, answers, worktree }) {
  const git = `git -C '${worktree}'`
  const task = blocking
    ? `Then answer exactly these blocking findings from ${source}, and nothing else:\n${blocking}`
    : FOLLOWUPS_ONLY_TASK
  const foldInBrief = foldIns
    ? `\n\nAlso fold in these follow-ups, only because each sits in a file this lane already changed and cannot change behaviour; one commit for all of them. ` +
    `One that is already done — left in the worktree by an earlier fixer, or already satisfied by the lane tip — you do not redo; list it in resolved with its evidence (the test, probe cell or line that satisfies it), under its fold-in's number in foldIn. ` +
    `One that the item body, the pull request body or an item comment answers goes in outside under its fold-in's number in foldIn; commit nothing for it. One that does not meet the in-place rule (${IN_PLACE_RULE}) you leave undone and list in declined with the reason, under its fold-in's number in foldIn. When that leaves you nothing to change, change nothing:\n${foldIns}`
    : ''
  const mergeBrief = mergeInstruction(blocking, isCiRound(round))
  const answersBrief = answers ? `The head's answers on findings it settled, to read before you answer one of them:\n${answers}\n` : ''
  return (
    `${facts}\nYou are a fresh fixer for ${fixerSubject(pr, branch)} (lane tip ${tip}). ${mergeBrief} ${stoppedStepFacts(tip)} Commit each finding as soon as it is green. A blocking finding the lane tip already meets (for example by an earlier fixer's commit) is not redone: list it in resolved with its evidence, under its finding's number. List in noBehaviourChange the number of each blocking finding whose fix changes no behaviour of the code, and only those. Then commit what is green and return what is left in blockedReason with blocked true. ${task}${foldInBrief}\n\n` +
    `Each finding names the rule it breaks and its evidence. ${WHOLE_FILE_FINDING_RULE} Check the evidence yourself first. If it does not hold — the rule is not broken, or the evidence is wrong — ` +
    `do not change code for it: list it in disputed with your counter-evidence, under its finding's number. Report every test you add, strengthen or keep for a blocking finding, and every probe cell you run for it, in regression under that finding's number in the list above; the number counts only for the blocking list, ${PROBE_REPORT_RULE}; a follow-up needs no regression entry. Run the mutation you name, do not reason about it. You never add or widen a quality loosening or allowance (a [[gate.loosened]] declaration, an [[advisories.allow]] or another allowance in quality/config.toml; quality's docs/gate.md lists them): only the operator rules one, and a red that only a loosening would clear goes in blockedReason for the head. ` +
    `A defect's test fails before your fix and passes after it; a defect with a test draft needs one. A defect in test code (hygiene) needs no regression test: the diff is its proof. before and after each say whether the test passed, failed or was not run on this machine, before as a run of the committed tree before your fix and after as a run of the tree you commit after it; a run with a mutation applied is never before or after and goes only in mutation; a test not run carries its reason in notRun, and the delta re-check judges it from its text while CI on the pushed tip runs it. A test-gap finding means a behaviour has no test, the code is already right, and it always needs a test: it passes before and after, ` +
    `so name in the mutation field (not inside test) the production change, made and reverted, under which the test fails; a test that fails on the pre-fix code counts as such a mutation (before failed). When a finding is answered by deleting dead code or a test that pins no behaviour (a test-gap's vacuous cell, an unreachable guard), no test is needed: report resolution removed and commit the removal: the lane reads its diff from your commits, so do not copy it. No failing-first or passing-after bar applies. A fix that changes behaviour is no removal and keeps its test. A docs finding needs no test. When the only finding is that the pull request conflicts with main, the merge is the whole fix. ` +
    `Otherwise one commit per finding. Push with \`${git} push origin '${branch}'\`, ${bodyDuty} A finding answered by editing the item body${pr ? ' or by the amended text you return in body' : ''} is reported in outside, never as removed; removed is only for code or a test deleted in your commits.${acoCheckDuty(pr)} ` +
    answersBrief +
    `Return files: the output of \`${git} log --name-only --format= --first-parent --remerge-diff ${tip}..HEAD\` (of \`${git} diff --name-only ${tip}..HEAD\` when mergeResolvedLaneConflict is true). Last, whatever happened,`
  )
}
