// For the agents that may run a drive (the builder and the fixer); the tester already writes under its own scratch directory.
const rescopeFacts = `When the work needs a path outside the claim scope, edit it and list it with the reason in your summary: the head adds it to the claim with aco rescope before landing, and a review still judges whether the change belongs in the lane. A file that \`aco brief\` lists as lane-shared counts as inside the scope: \`aco brief <item>\` prints it on its \`lane-shared:\` line (a stale \`quality/baseline.toml\` entry is lowered in place). Never touch a value another lane holds exclusively.`

const BUILD_REUSE_FIELD = 'the owner you extended (module and function), or the search you ran and why nothing found fits'
// Runs the builder of one lane and returns its answer, or null when the builder ended without a result; the lane judges the answer itself.
export async function laneBuild(A) {
  const BUILD = {
    type: 'object',
    required: ['pr', 'tip', 'reuse', 'blocked'],
    properties: { pr: { type: 'number', minimum: 1, description: 'the number of the open pull request you opened for this lane' }, tip: { type: 'string', pattern: SHA.source, description: 'a commit sha from git rev-parse, nothing else' }, summary: { type: 'string' }, reuse: { type: 'string', description: BUILD_REUSE_FIELD }, blocked: { type: 'boolean' }, blockedReason: { type: 'string' } },
  }

  // An end without a result is a null the lane reports; so is an unblocked answer without an open pull request, which the schema's minimum names but a runtime need not enforce.
  const { answer } = await settledAgent(
    `${A.delegatedLine}\n${A.laneFacts} ${A.driveFacts} ${A.rescopeFacts} ${A.localCheckFacts}\nYou are the builder. ${A.build}\n${stoppedStepFacts('origin/main')}\nCommit each goal as soon as its targeted tests pass — never hold more than one goal uncommitted. Merge origin/main into the lane before pushing (a merge commit). ` +
    `Open the pull request as the build RULES say, run \`aco check <pr>\`, and return pr, tip, summary and reuse: ${BUILD_REUSE_FIELD}.`,
    { label: 'build', phase: 'Build', schema: BUILD, agentType: 'atelier:code-worker', ...A.routing })
  return answer?.blocked || (Number.isInteger(answer?.pr) && answer.pr >= 1) ? answer : null
}
