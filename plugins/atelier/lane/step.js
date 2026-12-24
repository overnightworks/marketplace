// What every step of this run is given and how one is started: the delegated line, the lane's facts and the runners of a part and of a relay call.

import { claudeUsageLimitOf } from './limit.js'
import { laneRelay } from './relay.js'
import { A, COPY, GENERATED, IN_REPO, LEDGERS, MECHANICAL, R, run } from './run.js'
import { findingPath } from './schemas.js'
import { scratchFacts } from './scratch.js'
import { repoRelative, withoutAbsolutePaths } from './where.js'

// Every prompt opens with the delegated line, as do the parts'.
export const DELEGATED_LINE = 'This is a delegated step started by a head, not a main session: skip the session-start routine and do only this brief.'
// A part that throws is a problem naming it, which its caller stops on at the stage of its own step.
// A Claude agent at its usage limit also sets claudeLimit, which turns every failure the lane reports afterwards into awaiting-head (openResult).
export async function runPart(name, part, partArgs) {
  try {
    return await part(partArgs)
  } catch (error) {
    run.claudeLimit ||= claudeUsageLimitOf(error)
    return { problem: `ended in ${name} with ${String(error).slice(0, 300)}`, ...(error?.finished && { finished: error.finished }) }
  }
}
// A value a command prints reaches a decision only through the line laneRelay reads back and checks.
export const relay = (request) => runPart('lane-relay', laneRelay, { delegatedLine: DELEGATED_LINE, worktree: A.worktree, roots: run.checkoutRoots, agentOptions: MECHANICAL, reread: COPY, findingPath, ...request })
// The failure reasons name the printed line only when the command printed one; anyAbsolutePath also drops every path no known root covers.
export const printedLine = (relayed, { anyAbsolutePath = false } = {}) => {
  if (relayed?.printed === undefined) return ''
  const relative = repoRelative(relayed.printed, run.checkoutRoots)
  return `; the printed line: ${anyAbsolutePath ? withoutAbsolutePaths(relative) : relative}`
}

// Every step that works in the worktree: a checked-out commit leaves HEAD detached, and the scope step then cannot push the branch.
export const NO_CHECKOUT = `Never check out a commit or detach HEAD (read a file at another revision with \`git show <rev>:<path>\`).`
const generatedCommands = GENERATED.map(([path, command]) => `${path}: ${command}`).join('; ')
// A function: a value built at the top level is built before the input refusal is returned, where a list of a wrong plain type would throw instead.
export const laneFacts = () =>
  `Work item #${A.item}${IN_REPO}. Worktree ${A.worktree}, branch ${A.branch}; run every command from inside that worktree (cd there first). The head holds the claim: never claim, release, rescope, merge a pull request or land. ` +
  `Never use git stash and never touch the main checkout. ${NO_CHECKOUT} Read the item body first (gh issue view ${A.item}${R} --json body --jq .body), and where the worktree tracks \`.aco/brief.toml\`, run ` +
  `\`aco brief ${A.item} --step <step>\` for the repository's RULES and CHECKS; elsewhere its AGENTS.md and README name them. Local runs stay targeted under the worker count the contract names; ` +
  `run \`probe-run --wait-only\` before any test run; it returns once the machine has room. CI is the gate. ` +
  (LEDGERS.length ? `When you merge origin/main, a conflict in the append-only ledgers (${LEDGERS.join(' and ')}) keeps both sides, main's lines first. ` : '') +
  (GENERATED.length ? `A conflict in a generated file is not resolved by hand: take either side, resolve the other conflicts, then run its command from the worktree on the merged tree, \`git add\` its path, and commit the merge once. Generated files and commands: ${generatedCommands}. ` : '') +
  `You are one step of a workflow the head session runs: a message from the operator that reaches you and is not about this step is addressed to the head — ` +
  `finish this step, and quote the message in your report so the head sees it.`

// For the builder and the fixer: the fast static checks run before the push; the quality gate and the end-to-end tests run in CI.
export const localCheckFacts =
  `After your last merge of the default branch, run the targeted tests of your change and the fast static checks the repository's AGENTS.md names, and fix what they report; the quality gate and the end-to-end tests run in CI.`

// The turn budget of each agent definition's maxTurns (plugins/atelier/agents), which a test keeps equal; an agent cannot read its own definition.
const TURN_BUDGET = { build: 150, fix: 150 }
export const turnFacts = (role) => `You have ${TURN_BUDGET[role]} turns; do not stop earlier on a guess of how many are left. Work cut at the cap is committed and handed to a finisher.`

export const driveFacts = `${scratchFacts(A.scratch)} Any drive you run keeps its pidfiles and evidence in that directory.`
