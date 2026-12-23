// The one table of every role's model and effort (docs/contract/HEAD.md, "Model routing"), by the lane's risk: the models and the efforts each provider accepts,
// with what the operator's word adds, and the effort cap per model that the word lifts (opus medium, others high).
const LANE_MODEL_PROVIDER = { haiku: 'claude', sonnet: 'claude', opus: 'claude', 'gpt-6-astra': 'codex', 'gemini-4-neon': 'antigravity' }
const OPERATOR_WORD_MODEL_PROVIDER = { fable: 'claude' }
const LANE_PROVIDER_EFFORTS = { claude: ['low', 'medium', 'high'], codex: ['low', 'medium', 'high'], antigravity: ['high'] }
const OPERATOR_WORD_PROVIDER_EFFORTS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'] }
const EFFORT_CAP = { opus: 'medium' }
// The one Claude gate: opus at high stands in while Codex is at its usage limit or refuses the gate model (docs/contract/HEAD.md, Reviews and gates); it is the one effort above medium opus may have.
export const GATE_STAND_IN = { model: 'opus', effort: 'high' }
export const isGateStandIn = (role, model, effort) => role === 'gate' && model === GATE_STAND_IN.model && effort === GATE_STAND_IN.effort
const HARD_ROW = { model: 'sonnet', effort: 'high' }
const defaultRouting = (material, reviewer) => {
  const writer = material ? HARD_ROW : { model: 'sonnet', effort: 'medium' }
  const claudeReview = material ? { model: 'opus', effort: 'medium' } : { model: 'sonnet', effort: 'high' }
  const codexReview = { model: 'gpt-6-astra', effort: material ? 'high' : 'medium' }
  return {
    mechanical: { model: 'haiku', effort: 'low' },
    copy: { model: 'sonnet', effort: 'low' },
    build: writer, fix: writer,
    rework: HARD_ROW,
    test: { model: 'sonnet', effort: material ? 'high' : 'medium' },
    review: reviewer === 'codex' ? codexReview : claudeReview,
    gate: { model: 'gpt-6-astra', effort: 'high' },
  }
}
// What one run's routing starts from and is judged by.
export const routingTables = ({ risk, reviewer, operatorWord }) => {
  const reviewerProvider = reviewer || 'claude'
  const material = risk === 'material'
  return {
    material,
    reviewer: reviewerProvider,
    operatorWord,
    modelProvider: operatorWord ? { ...LANE_MODEL_PROVIDER, ...OPERATOR_WORD_MODEL_PROVIDER } : LANE_MODEL_PROVIDER,
    providerEfforts: operatorWord ? { ...LANE_PROVIDER_EFFORTS, ...OPERATOR_WORD_PROVIDER_EFFORTS } : LANE_PROVIDER_EFFORTS,
    wordHint: operatorWord ? '' : '; more needs the operator\'s word, passed as operatorWord and quoted in the item',
    defaults: defaultRouting(material, reviewerProvider),
  }
}

// The refusals of a routing override against these tables.
// The provider each role must run on: reviews on the reviewer provider, the gate on any provider but the builder's or the Opus stand-in, every other role on Claude.
function providerAllowed(role, model, effort, tables) {
  const provider = tables.modelProvider[model]
  if (role === 'gate') return provider !== 'claude' || isGateStandIn(role, model, effort)
  return provider === (role === 'review' ? tables.reviewer : 'claude')
}

// Why the resolved effort of one role is refused: not accepted by the provider, or above the model's cap without the operator's word; or null.
function effortRefusal(role, model, effort, { modelProvider, providerEfforts, operatorWord, wordHint }) {
  const efforts = providerEfforts[modelProvider[model]]
  if (!efforts.includes(effort)) return `routing for ${role} sets effort "${effort}"; ${modelProvider[model]} accepts ${efforts.join(', ')}${modelProvider[model] in OPERATOR_WORD_PROVIDER_EFFORTS ? wordHint : ''}`
  const cap = EFFORT_CAP[model] || 'high'
  if (!operatorWord && efforts.indexOf(effort) > efforts.indexOf(cap) && !isGateStandIn(role, model, effort)) return `routing for ${role} sets ${model} to effort "${effort}"; ${model} is capped at ${cap}${wordHint}`
  return null
}

// Why a role on its resolved model and effort breaks the provider it must run on, or null.
function providerRefusal(role, model, effort, tables) {
  if (providerAllowed(role, model, effort, tables)) return null
  return `routing for ${role} puts it on ${tables.modelProvider[model]}, which breaks ${role === 'gate' ? 'gate provider separation from the builder; the one Claude gate is the stand-in opus at high effort' : 'the role\'s provider'}`
}

// Why one role's override is refused, or null.
function roleChoiceRefusal(role, choice, tables) {
  if (!Object.hasOwn(tables.defaults, role)) return `routing names an unknown role "${role}"`
  if (typeof choice !== 'object' || choice === null) return `routing for ${role} must be {model, effort}`
  const knownModel = typeof choice.model === 'string' && Object.hasOwn(tables.modelProvider, choice.model)
  if (choice.model !== undefined && !knownModel) return `routing for ${role} names an unknown model "${choice.model}"${Object.hasOwn(OPERATOR_WORD_MODEL_PROVIDER, choice.model) ? tables.wordHint : ''}`
  const model = choice.model || tables.defaults[role].model
  const effort = choice.effort || tables.defaults[role].effort
  return effortRefusal(role, model, effort, tables) ?? providerRefusal(role, model, effort, tables)
}

// Why a routing override is refused, or null. An override never bypasses reviewer independence or gate provider separation beyond the Opus stand-in, and bypasses the per-model effort caps only with the operator's word.
export function routingRefusal(overrides, tables) {
  if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) return 'routing must be an object of roles'
  return Object.entries(overrides).map(([role, choice]) => roleChoiceRefusal(role, choice, tables)).find(Boolean) ?? null
}
