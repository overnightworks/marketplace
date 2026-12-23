import { routingTables } from './choice.js'
import { carriesEntries, isPullRun } from './inputs.js'

// The run's arguments and every setting derived from them; no other part reads args. It is evaluated before the input refusal is returned, so no value of a wrong plain type may make it throw.
export const A = args || {}
export const OPERATOR_WORD = A.operatorWord
export const PULL_RUN = isPullRun(A)
export const E2E_AFTER_CI = A.e2eAfterCi === true
export const E2E_NONE = A.e2eNone
export const R = A.repo ? ` -R ${A.repo}` : ''
export const IN_REPO = A.repo ? ` in ${A.repo}` : ''
export const REPO_API = `repos/${A.repo || '{owner}/{repo}'}`  // the REST path of the repository; the printer derives its own
export const TAG = `wf-${A.item}`
// Separate budgets per phase plus one total: review usually needs 2-4 rounds, a tester or CI rarely more than 2.
export const B = { review: 5, test: 2, ci: 3, total: 8, ...A.budgets }
export const LEDGERS = A.ledgers || []
export const GENERATED = Object.entries(A.generated || {})
const TABLES = routingTables(A)
export const MATERIAL = TABLES.material
export const MODEL_PROVIDER = TABLES.modelProvider
export const REVIEWER_PROVIDER = TABLES.reviewer
export const ROUTING = Object.fromEntries(Object.entries(TABLES.defaults).map(([role, chosen]) => [role, { ...chosen, ...A.routing?.[role] }]))
export const MECHANICAL = { agentType: 'atelier:relay', ...ROUTING.mechanical }
// The relay re-read copies a line of about 500 characters, which the mechanical tier garbles.
export const COPY = { agentType: 'atelier:relay', ...ROUTING.copy }
export const claudeRole = (role) => ({ model: ROUTING[role].model, effort: ROUTING[role].effort })

// The state several parts share, written field by field: the object itself is never reassigned, so a part handed `run` reads the current values.
export const run = {
  // Every path the lane stores or prints is repo-relative against these roots: the worktree, and once the lane has read them its symlink-resolved path and the main checkout.
  checkoutRoots: [A.worktree],
  pr: A.pr || null,
  // The pull request the branch has when the run starts: a stop before the open step names it in the resume, since the stopped run may have opened it.
  branchPull: undefined,
  tip: A.tip || null,
  runId: null,  // minted by the branch relay step: the id this run has on the claim in aco lane-record begin and add
  claudeLimit: null,
  history: [],
  followups: [],
  disputed: [],
  spent: { review: 0, test: 0, ci: 0, total: 0 },
  buildReuse: null,
  // A batch of CI findings only, every one disputed with counter-evidence and nothing committed, is a flake the lane re-runs once before the head sees it.
  flakeRerunUsed: false,
  productionSinceTest: false,  // any fix since the last end-to-end test touched production
  needTest: !E2E_NONE,  // the tip needs a tester round
  productionSinceGate: false,  // any fix since the last unlimited gate result touched production
  gateRefused: false,  // a Codex gate refused its model in this run, so the stand-in ran for that reason
  reviewRefused: false,  // a Codex review seat refused its model in this run, so the stand-in ran for that reason
  gateUnseen: null,  // the range a stand-in reviewer re-checked for a gate at its usage limit: {seenTip, findings, limit}, and every result adds tip
  carriedOver: A.fixFirst || [],
  carriesBatch: carriesEntries(A),
}
