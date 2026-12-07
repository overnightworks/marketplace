// For the agents that may run a drive (the builder and the fixer); the tester already writes under its own scratch directory.
const scopeFacts = `When the work needs a path outside the claim scope, edit it and list it with the reason in your summary: a review still judges whether the change belongs in the lane. A file that \`aco brief\` lists as lane-shared counts as inside the scope: \`aco brief <item>\` prints it on its \`lane-shared:\` line (a stale \`quality/baseline.toml\` entry is lowered in place). Never touch a value another lane holds exclusively.`

// For every brief whose text becomes the pull request body: the body is posted publicly and the printer's screen refuses a local path.
const PROOF_PUBLIC = 'The proof text is posted publicly as the pull request body: name only repository-relative paths in it, and refer to evidence outside the repository as the lane record or by what it shows, never by its path.'

const BUILD_REUSE_FIELD = 'the owner you extended (module and function), or the search you ran and why nothing found fits'
// Runs the builder of one lane and returns its answer, or null when the builder ended without a result; the lane judges the answer itself.
export async function laneBuild(A) {
  const BUILD = {
    type: 'object',
    required: ['tip', 'body', 'reuse', 'blocked'],
    properties: { tip: { type: 'string', pattern: SHA.source, description: 'a commit sha from git rev-parse, nothing else' }, body: { type: 'string', description: "the pull request body's proof text: what you verified and how" }, summary: { type: 'string' }, reuse: { type: 'string', description: BUILD_REUSE_FIELD }, blocked: { type: 'boolean' }, blockedReason: { type: 'string' } },
  }

  // An end without a result is a null the lane reports; so is an unblocked answer without a tip, which the schema requires but a runtime need not enforce.
  const { answer } = await settledAgent(
    `${A.delegatedLine}\n${A.laneFacts} ${A.driveFacts} ${A.scopeFacts} ${A.localCheckFacts}\nYou are the builder. ${A.build}\n${stoppedStepFacts('origin/main')}\nCommit each goal as soon as its targeted tests pass — never hold more than one goal uncommitted. Merge origin/main into the lane before pushing (a merge commit). ` +
    `Never run \`gh pr create\` and open no pull request, though the build RULES say to: the lane opens it once the review approves. Push the branch, and return tip, body, summary and reuse: body is the pull request body's proof text (what you verified and how). ${PROOF_PUBLIC} Also return reuse: ${BUILD_REUSE_FIELD}.`,
    { label: 'build', phase: 'Build', schema: BUILD, agentType: 'atelier:code-worker', ...A.routing })
  return answer?.blocked || answer?.tip ? answer : null
}
