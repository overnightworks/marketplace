// The run's arguments and every setting derived from them; no other part reads args. It is evaluated before the input refusal is returned, so no argument may make it throw.
// A JSON object with its own toString key has no string form, so every coercion of it throws; it is given the one any other object has, and each check then refuses it as any other object.
const withStringForm = (_, value) => value !== null && typeof value === 'object' && Object.hasOwn(value, 'toString')
  ? Object.defineProperty(value, Symbol.toPrimitive, { value: () => '[object Object]' })
  : value
const A = JSON.parse(JSON.stringify(args || {}), withStringForm)
const OPERATOR_WORD = A.operatorWord
const PULL_RUN = isPullRun(A)
const E2E_AFTER_CI = A.e2eAfterCi === true
const E2E_NONE = A.e2eNone
const R = A.repo ? ` -R ${A.repo}` : ''
const IN_REPO = A.repo ? ` in ${A.repo}` : ''
const REPO_API = `repos/${A.repo || '{owner}/{repo}'}`  // the REST path of the repository; the printer derives its own
const TAG = `wf-${A.item}`
// Separate budgets per phase plus one total: review usually needs 2-4 rounds, a tester or CI rarely more than 2.
const B = { review: 5, test: 2, ci: 3, total: 8, ...A.budgets }
const LEDGERS = A.ledgers || []
const GENERATED = Object.entries(A.generated || {})
const { material: MATERIAL, modelProvider: MODEL_PROVIDER, reviewer: REVIEWER_PROVIDER, defaults: DEFAULT_ROUTING } = routingTables(A)
const ROUTING = Object.fromEntries(Object.entries(DEFAULT_ROUTING).map(([role, chosen]) => [role, { ...chosen, ...A.routing?.[role] }]))
const MECHANICAL = { agentType: 'atelier:relay', ...ROUTING.mechanical }
// The relay re-read copies a line of about 500 characters, which the mechanical tier garbles.
const COPY = { agentType: 'atelier:relay', ...ROUTING.copy }
const claudeRole = (role) => ({ model: ROUTING[role].model, effort: ROUTING[role].effort })
