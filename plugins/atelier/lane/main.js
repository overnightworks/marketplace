// ---------------------------------------------------------------- inputs
const A = args || {}
const need = ['item', 'worktree', 'branch', 'contract', ...(A.e2eNone === undefined ? ['e2e'] : []), 'scratch']
const missing = need.filter(k => !A[k])
if (missing.length) return { status: 'failed', stage: 'input', reason: `missing args: ${missing.join(', ')}` }
if (!/^[1-9]\d*$/.test(String(A.item))) return { status: 'failed', stage: 'input', reason: 'item must be a GitHub issue number: the lane carries only issue items, and an issue-less claim runs by hand' }
if (A.pr && !A.tip) return { status: 'failed', stage: 'input', reason: 'with pr, pass tip (the PR head sha) so the first delta range is right' }
if (A.build && (A.pr || A.tip)) return { status: 'failed', stage: 'input', reason: 'build starts a lane, tip alone continues one that has no pull request yet and pr + tip start a new run on an open pull request; pass one of them' }
if (!A.tip && !A.build) return { status: 'failed', stage: 'input', reason: 'pass build (a brief), tip, or pr + tip' }
const landProblem = landInputProblem(A)
if (landProblem) return { status: 'failed', stage: 'input', reason: landProblem }
const isCommandMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([path, command]) => path.length > 0 && typeof command === 'string' && command.length > 0)
const isPathList = (value) => Array.isArray(value) && value.every(path => typeof path === 'string' && path.length > 0)
if (A.productionPaths !== undefined && !isPathList(A.productionPaths)) return { status: 'failed', stage: 'input', reason: 'productionPaths must be a list of path prefixes' }
if (A.ledgers !== undefined && !isPathList(A.ledgers)) return { status: 'failed', stage: 'input', reason: 'ledgers must be a list of file paths' }
if (A.generated !== undefined && !isCommandMap(A.generated)) return { status: 'failed', stage: 'input', reason: 'generated must map file paths to regenerate commands' }
// A misspelled choice must never fall back to its default: a misspelled risk would silently drop the material lane's final gate.
if (A.risk !== undefined && !['normal', 'material'].includes(A.risk)) return { status: 'failed', stage: 'input', reason: 'risk must be "normal" or "material"' }
if (A.reviewer !== undefined && !['claude', 'codex'].includes(A.reviewer)) return { status: 'failed', stage: 'input', reason: 'reviewer must be "claude" or "codex"' }
// The tag is a value the lane record stores (aco's docs/specs/lane-record.spec.md owns the schema), so a malformed one fails here.
if (A.experiment !== undefined && !/^[a-z0-9-]{1,40}$/.test(A.experiment)) return { status: 'failed', stage: 'input', reason: 'experiment must be 1 to 40 lowercase letters, digits or hyphens' }
// The head's word that this run is the first after a re-cut or a redone landing; a stray string must never count as true.
if (A.recut !== undefined && typeof A.recut !== 'boolean') return { status: 'failed', stage: 'input', reason: 'recut must be true or false' }
// The head's word that the lane's e2e drives nothing locally, so its tester starts after the CI read; a stray string must never count as true.
if (A.e2eAfterCi !== undefined && typeof A.e2eAfterCi !== 'boolean') return { status: 'failed', stage: 'input', reason: 'e2eAfterCi must be true or false' }
// The head's word, with its reason, that the lane changes nothing a person or agent drives, so no tester runs; the lane never infers it from prose.
if (A.e2eNone !== undefined && !(typeof A.e2eNone === 'string' && /\S/.test(A.e2eNone))) return { status: 'failed', stage: 'input', reason: 'e2eNone must be a non-empty string: the reason no entry point is driven' }
if (A.e2eNone !== undefined && (A.e2e || A.e2eAfterCi !== undefined)) return { status: 'failed', stage: 'input', reason: 'e2eNone excludes e2e and e2eAfterCi: a lane drives something or it does not' }
// The operator's words, as the item quotes them; the lane's one entry to routing above the effort cap and to models the table lacks.
if (A.operatorWord !== undefined && !(typeof A.operatorWord === 'string' && /\S/.test(A.operatorWord))) return { status: 'failed', stage: 'input', reason: 'operatorWord must be a non-empty string: the operator\'s words as the item quotes them' }
const OPERATOR_WORD = A.operatorWord
const MATERIAL = A.risk === 'material'
const E2E_AFTER_CI = A.e2eAfterCi === true
const E2E_NONE = A.e2eNone
// Every gh call names the repository explicitly: agents start in the head's own checkout, which may be another repository.
if (A.repo && !/^[\w.-]+\/[\w.-]+$/.test(A.repo)) return { status: 'failed', stage: 'input', reason: 'repo must be owner/name' }
const R = A.repo ? ` -R ${A.repo}` : ''
const IN_REPO = A.repo ? ` in ${A.repo}` : ''
const REPO_API = `repos/${A.repo || '{owner}/{repo}'}`  // the REST path of the repository; the printer derives its own
const TAG = `wf-${A.item}`
// Separate budgets per phase plus one total: review usually needs 2-4 rounds, a tester or CI rarely more than 2.
const B = { review: 5, test: 2, ci: 3, total: 8, ...A.budgets }
const LEDGERS = A.ledgers || []
const GENERATED = Object.entries(A.generated || {})
// The one table of every role's model and effort (docs/contract/HEAD.md, "Model routing"), by the lane's risk: the models and the efforts each provider accepts,
// with what the operator's word adds, and the effort cap per model that the word lifts (opus medium, others high).
const LANE_MODEL_PROVIDER = { haiku: 'claude', sonnet: 'claude', opus: 'claude', 'gpt-6-astra': 'codex', 'gemini-4-neon': 'antigravity' }
const OPERATOR_WORD_MODEL_PROVIDER = { fable: 'claude' }
const LANE_PROVIDER_EFFORTS = { claude: ['low', 'medium', 'high'], codex: ['low', 'medium', 'high'], antigravity: ['high'] }
const OPERATOR_WORD_PROVIDER_EFFORTS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'] }
const MODEL_PROVIDER = OPERATOR_WORD ? { ...LANE_MODEL_PROVIDER, ...OPERATOR_WORD_MODEL_PROVIDER } : LANE_MODEL_PROVIDER
const PROVIDER_EFFORTS = OPERATOR_WORD ? { ...LANE_PROVIDER_EFFORTS, ...OPERATOR_WORD_PROVIDER_EFFORTS } : LANE_PROVIDER_EFFORTS
const EFFORT_CAP = { opus: 'medium' }
const WORD_HINT = OPERATOR_WORD ? '' : '; more needs the operator\'s word, passed as operatorWord and quoted in the item'
// The one Claude gate: opus at high stands in while Codex is at its usage limit or refuses the gate model (docs/contract/HEAD.md, Reviews and gates); it is the one effort above medium opus may have.
const GATE_STAND_IN = { model: 'opus', effort: 'high' }
const isGateStandIn = (role, model, effort) => role === 'gate' && model === GATE_STAND_IN.model && effort === GATE_STAND_IN.effort
const REVIEWER_PROVIDER = A.reviewer || 'claude'
const HARD_ROW = { model: 'sonnet', effort: 'high' }
const WRITER = MATERIAL ? HARD_ROW : { model: 'sonnet', effort: 'medium' }
const CLAUDE_REVIEW = MATERIAL ? { model: 'opus', effort: 'medium' } : { model: 'sonnet', effort: 'high' }
const CODEX_REVIEW = { model: 'gpt-6-astra', effort: MATERIAL ? 'high' : 'medium' }
const DEFAULT_ROUTING = {
  mechanical: { model: 'haiku', effort: 'low' },
  copy: { model: 'sonnet', effort: 'low' },
  build: WRITER, fix: WRITER,
  rework: HARD_ROW,
  test: { model: 'sonnet', effort: MATERIAL ? 'high' : 'medium' },
  review: REVIEWER_PROVIDER === 'codex' ? CODEX_REVIEW : CLAUDE_REVIEW,
  gate: { model: 'gpt-6-astra', effort: 'high' },
}
const routingProblem = A.routing === undefined ? null : routingRefusal(A.routing)
if (routingProblem) return { status: 'failed', stage: 'input', reason: routingProblem }
const ROUTING = Object.fromEntries(Object.entries(DEFAULT_ROUTING).map(([role, chosen]) => [role, { ...chosen, ...A.routing?.[role] }]))
const MECHANICAL = { agentType: 'atelier:relay', ...ROUTING.mechanical }
// The relay re-read copies a line of about 500 characters, which the mechanical tier garbles.
const COPY = { agentType: 'atelier:relay', ...ROUTING.copy }
const claudeRole = (role) => ({ model: ROUTING[role].model, effort: ROUTING[role].effort })

// Every prompt opens with the delegated line, as do the parts'.
const DELEGATED_LINE = 'This is a delegated step started by a head, not a main session: skip the session-start routine and do only this brief.'

// Every path the lane stores or prints is repo-relative against these roots: the worktree, and once the lane has read them its symlink-resolved path and the main checkout.
const checkoutRoots = [A.worktree]
const entryProblem = badEntry('fixFirst', A.fixFirst, FINDING) || badEntry('foldIn', A.foldIn, FOLLOWUP)
if (entryProblem) return { status: 'failed', stage: 'input', reason: entryProblem }
// A part that throws is a problem naming it, which its caller stops on at the stage of its own step.
// A Claude agent at its usage limit also sets claudeLimit, which turns every failure the lane reports afterwards into awaiting-head (openResult).
let claudeLimit = null
async function runPart(name, part, partArgs) {
  try {
    return await part(partArgs)
  } catch (error) {
    claudeLimit ||= claudeUsageLimitOf(error)
    return { problem: `ended in ${name} with ${String(error).slice(0, 300)}`, ...(error?.finished && { finished: error.finished }) }
  }
}
// The path of a finding is the first word of its `where` when that word is a path (it holds a slash or an extension), cut at a comma, a parenthetical label or its first colon (a line number or a symbol follows); a `where` that starts with free text, such as a CI check name, has none and gives ''. The one rule the printer's match, the lane's own-finding match and the printer's input digest share.
const findingPath = (where) => {
  const text = String(where).trim()
  const word = /^[^\s,(]*/.exec(text)[0]
  const isPath = word.includes('/') || /\.\w+(?=:|$)/.test(word)
  return isPath ? word.split(':', 1)[0].toWellFormed() : ''
}
// A value a command prints reaches a decision only through the line laneRelay reads back and checks.
const relay = (request) => runPart('lane-relay', laneRelay, { delegatedLine: DELEGATED_LINE, worktree: A.worktree, roots: checkoutRoots, agentOptions: MECHANICAL, reread: COPY, findingPath, ...request })
// The failure reasons name the printed line only when the command printed one; anyAbsolutePath also drops every path no known root covers.
const printedLine = (relayed, { anyAbsolutePath = false } = {}) => {
  if (relayed?.printed === undefined) return ''
  const relative = repoRelative(relayed.printed, checkoutRoots)
  return `; the printed line: ${anyAbsolutePath ? withoutAbsolutePaths(relative) : relative}`
}
// ------------------------------------------------------ shared sentences
// Every step that works in the worktree: a checked-out commit leaves HEAD detached, and the scope step then cannot push the branch.
const NO_CHECKOUT = `Never check out a commit or detach HEAD (read a file at another revision with \`git show <rev>:<path>\`).`
const generatedCommands = GENERATED.map(([path, command]) => `${path}: ${command}`).join('; ')
const laneFacts =
  `Work item #${A.item}${IN_REPO}. Worktree ${A.worktree}, branch ${A.branch}; run every command from inside that worktree (cd there first). The head holds the claim: never claim, release, rescope, merge a pull request or land. ` +
  `Never use git stash and never touch the main checkout. ${NO_CHECKOUT} Read the item body first (gh issue view ${A.item}${R} --json body --jq .body), and where the worktree tracks \`.aco/brief.toml\`, run ` +
  `\`aco brief ${A.item} --step <step>\` for the repository's RULES and CHECKS; elsewhere its AGENTS.md and README name them. Local runs stay targeted under the worker count the contract names; ` +
  `run \`probe-run --wait-only\` before any test run; it returns once the machine has room. CI is the gate. ` +
  (LEDGERS.length ? `When you merge origin/main, a conflict in the append-only ledgers (${LEDGERS.join(' and ')}) keeps both sides, main's lines first. ` : '') +
  (GENERATED.length ? `A conflict in a generated file is not resolved by hand: take either side, resolve the other conflicts, then run its command from the worktree on the merged tree, \`git add\` its path, and commit the merge once. Generated files and commands: ${generatedCommands}. ` : '') +
  `You are one step of a workflow the head session runs: a message from the operator that reaches you and is not about this step is addressed to the head — ` +
  `finish this step, and quote the message in your report so the head sees it.`

// For the builder and the fixer: the fast static checks run before the push; the quality gate and the end-to-end tests run in CI.
const localCheckFacts =
  `After your last merge of the default branch, run the targeted tests of your change and the fast static checks the repository's AGENTS.md names, and fix what they report; the quality gate and the end-to-end tests run in CI.`

// The turn budget of each agent definition's maxTurns (plugins/atelier/agents), which a test keeps equal; an agent cannot read its own definition.
const TURN_BUDGET = { build: 150, fix: 150 }
const turnFacts = (role) => `You have ${TURN_BUDGET[role]} turns; do not stop earlier on a guess of how many are left. Work cut at the cap is committed and handed to a finisher.`

const driveFacts = `Any drive you run keeps its pidfiles and evidence under ${A.scratch}.`

const BLOCKING_LINE =
  `Mark every finding **blocking** or **follow-up** as the contract's section "Reviews" defines them, the tripwire exception included. ` +
  `Reproduce a behaviour on origin/main before calling it pre-existing; each follow-up names its owning item (#n) or "distributor" and sets inPlace true only when ${IN_PLACE_RULE}. ` +
  `Every blocking finding names the rule it breaks and the evidence you observed; a finding you cannot back with evidence is not blocking. ` +
  `Every blocking finding names its kind: **defect** when the code breaks a rule or ` +
  `does not do what the contract, its docs or its own text promise — a mismatch between promise and code is defect unless the contract says the code is right, ` +
  `and then it is **docs**, as is any finding where only documentation or a comment is wrong; **test-gap** when the code already does what the contract says ` +
  `and a behaviour has no test that pins it, ${TEST_GAP_ENTRY_POINT_RULE} ${TEST_HYGIENE_RULE} ` +
  `Kind **claim** is for any remark about the claim, which aco's scope check decides: a review's or gate's claim finding is dropped, so a real problem in a file is a defect, test-gap or docs finding instead.`

const findingKey = (f) => `${f.where}::${f.text}`
// A finding from a run that predates kinds (a resumed run) keeps the rule it was raised under.
const kindOf = (f) => f.kind || 'defect'
const listFindings = (list) => list.map((f, i) =>
  `${i + 1}. ${f.where} — ${f.text}\n   kind: ${kindOf(f)}\n   rule: ${f.rule}\n   evidence: ${f.evidence}` +
  (f.repro ? `\n   repro: ${f.repro}` : '') + (f.testDraft ? `\n   test draft: ${f.testDraft}` : '')).join('\n')

// ------------------------------------------------------------ reviewers
// The ordinary review may come from the builder's own provider (the contract asks only for a fresh, independent agent); a fresh Claude reviewer is the
// default, Sonnet at high effort and Opus at medium on material risk. The final gate on a material lane runs on Codex through a courier, because the
// Claude builder needs another provider; routing.gate may name Antigravity, which runs through the same courier, or the Opus stand-in, which runs as a fresh Claude reviewer, and a gate Codex refuses for its model is replaced by it in the lane's own round. laneReview runs one round and classifies it.

// ------------------------------------------------------------ state
const history = []
const followups = []
const disputed = []
let pr = A.pr || null
// The pull request the branch has when the run starts: a stop before the open step names it in the resume, since the stopped run may have opened it.
let branchPull
let tip = A.tip || null
const moveTip = (next) => { tip = next }
let buildReuse = null
// The body the lane opens the pull request with: its own classification lines, then the builder's proof text (amended by a fixer) without any classification or closing line of its own, or the pointer to the lane record when the run did not build.
const CLASSIFICATION_LINE = /^\s*(Work-Item:|Closes\s+#|No-Item:)/i
const pullRequestBody = () => {
  const proof = proofBody === null ? `The proof of this change lives in the lane record of item #${A.item} (aco lane-record show ${A.item}).` : proofBody.split('\n').filter(line => !CLASSIFICATION_LINE.test(line)).join('\n').trim()
  return `Work-Item: #${A.item}\nCloses #${A.item}\n\n${proof}`
}
let proofBody = null  // the builder's proof text for the pull request body, or a fixer's amendment of it; a run that did not build has none
const setProofBody = (next) => { proofBody = next }
const spent = { review: 0, test: 0, ci: 0, total: 0 }
const fixRolesRun = []  // the role of each fixer that ran, in order
let syncedTip = null  // the head the sync read: the start tip of a pr/tip run's begin
let runId = null  // minted by the branch relay step: the id this run has on the claim in aco lane-record begin and add
const fixRoundsByStage = zeroCounts()  // the stage whose findings each fix round answered
const seen = new Map()  // finding key -> how often it came back after a fix
let productionSinceTest = false  // any fix since the last end-to-end test touched production
let productionSinceGate = false  // any fix since the last unlimited gate result touched production
const markProductionTouched = () => { productionSinceTest = true; productionSinceGate = true }
// A batch of CI findings only, every one disputed with counter-evidence and nothing committed, is a flake the lane re-runs once before the head sees it.
let flakeRerunUsed = false
let gateRefused = false  // a Codex gate refused its model in this run, so the stand-in ran for that reason
let reviewRefused = false  // a Codex review seat refused its model in this run, so the stand-in ran for that reason
let gateUnseen = null  // the range a stand-in reviewer re-checked for a gate at its usage limit: {seenTip, findings, limit}, and every result adds tip
// The provider is the lane's reviewer, which a refused Codex review seat changes to the stand-in for the rest of the run.
const REVIEW = { key: 'review', get provider() { return reviewRefused ? 'claude' : REVIEWER_PROVIDER }, role: 'independent reviewer' }
// The provider follows the routed gate, which a refused Codex gate changes to the stand-in for the rest of the run.
const GATE = { key: 'gate', get provider() { return MODEL_PROVIDER[ROUTING.gate.model] }, role: 'final gate (architecture, data safety, public contract)' }
const STANDIN = { key: 'standin', provider: 'claude', role: "stand-in reviewer (the final gate's provider is at its usage limit)" }
const ALL = MATERIAL ? [REVIEW, GATE] : [REVIEW]
function openFollowups() {
  const open = new Map()
  followups.forEach(f => { if (!folded.has(findingKey(f)) && !open.has(findingKey(f))) open.set(findingKey(f), declined.has(findingKey(f)) ? { ...f, declined: declined.get(findingKey(f)) } : f) })
  return [...open.values()]
}
const raisedBeforeTip = (open) => open.filter(f => f.tip && !sameCommit(f.tip, tip))
const gateUnseenView = () => gateUnseen ? { gateUnseen: { ...gateUnseen, tip } } : {}
// The range a material lane's tip holds past the last tip a gate judged, when no stand-in already names it: commits no gate saw, which only a mechanical or test-only delta may be.
const lastGateTip = () => gateRounds.at(-1)?.tip
const gateMissedRange = () => MATERIAL && !gateUnseen && lastGateTip() && !sameCommit(lastGateTip(), tip) ? `${lastGateTip()}..${tip}` : null
// The one owner of the next run's form: the arguments that replace this run's build, pr, tip, deltaFrom, answers, fixFirst, foldIn and land as a whole (lane.md, Awaiting-head results).
// A stop names only what its next review would have been told: its batch as fixFirst or foldIn, its delta as deltaFrom with the answers that go with it; without them the next run reviews the whole lane.
// A deltaFrom at the tip with no batch is the pull run, which only a stop that names it (pullRun) hands on; a blocked fixer's answer reads no tip, so its resume has none.
function resumeOf(next) {
  if (!tip) return { build: A.build }
  const resumeTip = next.tip ?? tip
  const hasBatch = Boolean(next.fixFirst?.length || next.foldIn?.length)
  const deltaFrom = hasBatch || next.withoutTip || next.pullRun || !sameCommit(next.deltaFrom, resumeTip) ? next.deltaFrom : undefined
  return Object.fromEntries(Object.entries({ pr: pr ?? branchPull, tip: next.withoutTip ? undefined : resumeTip, fixFirst: next.fixFirst, foldIn: next.foldIn, deltaFrom, answers: next.answers, land: next.land }).filter(([, value]) => value && value.length !== 0))
}
// What a stop before any work hands back: the run's own arguments again. A build run has run its builder by every stop that calls it, so it resumes at tip, and at pr and tip once the pull request is open.
const headsRunForm = () => A.build ? {} : { tip: A.tip, deltaFrom: A.deltaFrom, answers: A.answers, fixFirst: A.fixFirst, foldIn: A.foldIn, land: A.land, ...(PULL_RUN && { pullRun: true }) }
const claudeLimitResetText = () => claudeLimit.resetsAt ? 'The account resets ' + claudeLimit.resetsAt + '.' : 'The error names no reset time.'
const claudeLimitReason = (stage) =>
  `a Claude agent hit its usage limit at stage ${stage}; the lane never moves a role to another model or provider. ${claudeLimitResetText()} After the reset`
const claudeLimitOwnReason = (extra) => ' The stage\'s own reason: ' + extra.reason
// How the head goes on from an end, the one place that decides it: a resume from what the stop passes as next, or the noResume it names.
// An awaiting-head end carries exactly one of them; another end carries a resume only when its stop passes next. An end that aco's refused add turned into awaiting-head and no stop continues says so in its noResume.
const withNextRun = (status, stage, { next, ...extra }, refusedAdd) => {
  if (extra.noResume) return extra
  if (next || status === 'awaiting-head') return { ...extra, resume: resumeOf(next ?? {}) }
  return refusedAdd ? { ...extra, noResume: `the lane ended ${status} at stage ${stage}, which no single run continues; the head reads the reason and decides first` } : extra
}
// The host cuts a long result and keeps the rest in a file, so the fields the head acts on come first and the echoed routing and the long history last.
const RESULT_KEYS_FIRST = new Set(['status', 'stage', 'reason', 'requiredHeadActions', 'resume', 'noResume', 'pr', 'tip', 'followups', 'raisedBeforeTip', 'folded', 'disputed', 'record', 'recordProblem', 'missesGap', 'storedRuns'])
const RESULT_KEYS_LAST = new Set(['routing', 'history'])
const resultInOrder = (result) => {
  const middle = Object.keys(result).filter(key => !RESULT_KEYS_FIRST.has(key) && !RESULT_KEYS_LAST.has(key))
  return Object.fromEntries([...RESULT_KEYS_FIRST, ...middle, ...RESULT_KEYS_LAST].filter(key => key in result).map(key => [key, result[key]]))
}
const openResult = async (status, stage, extra = {}) => {
  if (status === 'failed' && claudeLimit) return openResult('awaiting-head', stage, { ...extra, claudeLimit, next: { fixFirst: extra.lastBlocking, ...(stage === 'input' && headsRunForm()), ...extra.next }, reason: `${claudeLimitReason(stage)} start a new run with the arguments in resume.${claudeLimitOwnReason(extra)}` })
  const { unusable, ...tester } = await settleTesterAtStop()
  const written = claudeLimit || stage === 'input' ? null : await writeRecord()
  const refusedAdd = await addRecord(written)
  const { status: endStatus, stage: endStage, extra: endExtra } = openEnd({ status, stage, extra: withNextRun(status, stage, extra, refusedAdd), refusedAdd, abandon: abandonActions(A.item, written) })
  const open = openFollowups()
  return resultInOrder({
    status: endStatus, stage: endStage, pr, tip, spent, routing: ROUTING, ...(OPERATOR_WORD && { operatorWord: OPERATOR_WORD }), ...recordView(written, began), history,
    followups: open, raisedBeforeTip: raisedBeforeTip(open), folded: foldedFollowups(), disputed, ...gateUnseenView(), ...sampledView(), ...tester, ...endExtra,
    ...(unusable && { reason: [endExtra.reason, unusable].filter(Boolean).join('; ') }),
  })
}

let carriedOver = A.fixFirst || []
// The batch a head carries in may come from a run that printed absolute paths.
const carriedBatchRelative = () => ([A.fixFirst, A.foldIn, carriedOver] = [A.fixFirst, A.foldIn, carriedOver].map(entries => relativeEntries(entries, checkoutRoots)))
carriedBatchRelative()
let carriesBatch = carriedOver.length || A.foldIn?.length
let syncRaisedConflict = false  // the sync's conflict is the first finding of the carried batch
if (A.deltaFrom && !SHA.test(A.deltaFrom)) return await openResult('failed', 'input', { reason: 'deltaFrom is not a sha' })
// pr, tip and deltaFrom = tip without a batch is the pull run: the head's word that the lane is approved at tip and needs main.
const PULL_RUN = Boolean(A.pr) && sameCommit(A.deltaFrom, A.tip) && !carriesBatch
// Without a pull request, fixFirst or foldIn an empty delta has no reviewer to satisfy, and the lane cannot verify an earlier approval; the head names the honest resume. With a batch, the fixer's commits are the delta.
if (sameCommit(A.deltaFrom, A.tip) && !carriesBatch && !PULL_RUN) return await openResult('failed', 'input', { reason: 'deltaFrom is the tip, so the delta is empty and nothing is reviewed. Start the run again without deltaFrom for a full review, name the commit before the commits no reviewer has seen as deltaFrom, or pass fixFirst or foldIn for a run that starts at the fixer.' })

// A builder or fixer that ends without a result may leave commits or uncommitted work in the worktree. The lane saves
// it (commit and push) and hands the head a resumable awaiting-head result; a worktree with nothing new keeps the failed result.
// A cut build whose work is saved returns null instead, when no usage limit is set: the run goes on at the fix round with the checkpoint finding.
async function checkpointOrFail(stage, startRef, failure, fixer) {
  const failed = () => openResult('failed', stage, failure)
  phase('Checkpoint')
  const nonce = `checkpoint-${stage}-${spent.total}`
  const saved = await relay({ label: `checkpoint-${stage}`, phase: 'Checkpoint', step: 'sync', relayArgs: [nonce], nonce, answerKind: 'checkpoint', agentOptions: COPY, facts: laneFacts, stage, startRef, branch: A.branch, item: A.item })
  if (!saved || saved.problem || saved.commandFailed || !saved.work) return await failed()
  const checkpointTip = saved.values.head.out
  if (!SHA.test(checkpointTip) || (stage === 'fix' && sameCommit(checkpointTip, tip))) return await failed()
  tip = checkpointTip
  history.push({ after: spent.total, by: 'checkpoint', stage, tip })
  const origin = fixer ? scopeOrigin(fixer.carried, fixer.tipBeforeFix) : {}
  const next = checkpointNext(fixer, origin)
  const pushStop = await pushAndCheckScope(`scope-checkpoint-${stage}-${spent.total}`, next, next)
  if (pushStop) return pushStop.stop
  // A cut build goes on in this run as the carried batch of a fix round, so a fresh fixer finishes it; a usage limit would cut that fixer too.
  if (!fixer && !claudeLimit) {
    carriedOver = next.fixFirst
    carriesBatch = true
    return null
  }
  return await openResult('awaiting-head', stage, {
    reason: `the ${fixer ? 'fixer' : 'builder'} returned no result; the lane committed its work as an unfinished checkpoint at ${tip}, pushed ${A.branch}. Start a new run with ${runForm()} and the fixFirst in resume.`,
    ...(fixer && { lastBlocking: fixer.blocking }), next,
  })
}
// The batch a checkpoint hands on: the fixer's own findings, or its fold-ins at the delta its round started from; a build checkpoint hands on the brief as a finding.
function checkpointNext(fixer, origin) {
  if (!fixer) return { fixFirst: [{ where: CHECKPOINT_FINDING_WHERE, kind: 'defect', text: 'The builder ended without a result, so the checkpoint is unfinished: complete the build brief against it; when it already meets the brief with its checks green, change nothing and report briefMet. The brief follows.', rule: CHECKPOINT_FINDING_WHERE, evidence: `the builder's work is committed on ${A.branch} at ${tip} and the brief is not yet met:\n${A.build}` }] }
  const { deltaFrom, answers } = origin
  return fixer.blocking.length ? { fixFirst: fixer.blocking, answers } : { foldIn: fixer.foldIn, deltaFrom, answers }
}

// ------------------------------------------------------- worktree and branch
// A script older than the installed plugin carries defects the plugin has fixed; a resume keeps the script it began with, so a stale script resumed with resumeFromRunId passes this check, and only a fresh run from the installed file leaves a stale build. Why the installed lane.js does not match this script, or null.
function installedLaneProblem(installedLane) {
  if (installedLane.mark === LANE_BUILD) return null
  const installedAt = installedLane.path ? ` at ${installedLane.path}` : ''
  if (installedLane.mark) return `this lane script is build ${LANE_BUILD}, the installed plugin's lane.js${installedAt} is build ${installedLane.mark}; copy that file into this session's scratchpad and start it there with scriptPath and the same arguments, since the Workflow tool accepts a scriptPath only inside the working directory or the scratchpad and the file is too large to pass inline (a run resumed with resumeFromRunId replays the steps of the build its first run began on)`
  return `the installed plugin's lane.js could not be read${installedAt}: ${installedLane.err}; install the plugin, then copy its lane.js into this session's scratchpad and start it there with scriptPath and the same arguments (this script is build ${LANE_BUILD})`
}
// A worktree that is missing or holds another branch costs a whole builder run before the scope step notices, so the relay reads it first.
phase('Worktree')
// A landing run that an earlier one began lands from the checkout that one kept: aco removes the merged worktree, so no step runs in it.
const earlierLanding = A.land ? await keptCheckout() : null
if (earlierLanding?.stop) return earlierLanding.stop
if (earlierLanding) {
  const staleLane = installedLaneProblem(earlierLanding.installed)
  if (staleLane) return resultInOrder({ status: 'failed', stage: 'input', reason: staleLane })
  checkoutRoots.push(earlierLanding.root)
  runId = earlierLanding.run
  return await landRun(earlierLanding.root)
}
// With the operator's word the same printer run reads the item body, so a forgotten or mistyped quote stops the lane before any builder or reviewer starts.
const wordRelay = OPERATOR_WORD ? { relayArgs: [A.item, A.repo || '', wordArgument(OPERATOR_WORD), 'branch'] } : { relayArgs: [A.item, A.repo || '', '', 'branch'] }
const checkedBranch = await relay(commandRequest({ label: 'branch', phase: 'Worktree', step: 'branch', nonce: 'branch', ...wordRelay, facts: laneFacts }))
const printedRoot = (read) => (read?.code === 0 ? read.out : '')
checkoutRoots.push(printedRoot(checkedBranch?.values?.top), printedRoot(checkedBranch?.values?.common).replace(/\/\.git$/, ''))
const branchRead = checkedBranch?.values?.branch
let foundBranch = branchRead?.out
if (!checkedBranch) foundBranch = 'no answer from the check'
else if (checkedBranch.problem) foundBranch = `no readable line (the check ${checkedBranch.problem}${printedLine(checkedBranch, { anyAbsolutePath: true })})`
else if (branchRead.code !== 0) foundBranch = `git exited ${branchRead.code}: ${branchRead.err}`
if (foundBranch !== A.branch) return await openResult('failed', 'input', { reason: `worktree ${A.worktree} must exist with branch ${A.branch} checked out; found ${foundBranch}` })
const installedProblem = installedLaneProblem(checkedBranch.values.installed)
if (installedProblem) return await openResult('failed', 'input', { reason: installedProblem })
runId = checkedBranch.values.run.out
if (Number.isInteger(checkedBranch.values.number)) branchPull = checkedBranch.values.number
carriedBatchRelative()
if (OPERATOR_WORD) {
  const itemRead = checkedBranch.values.item
  if (checkedBranch.unreachable) return await openResult('awaiting-head', 'input', { reason: `${checkedBranch.unreachable} The lane could not read item #${A.item} for the operator's word. Start the lane again once it answers.`, next: headsRunForm() })
  if (itemRead.code !== 0) return await openResult('failed', 'input', { reason: `reading item #${A.item} for the operatorWord failed: gh exited ${itemRead.code}: ${itemRead.err}` })
  if (checkedBranch.values.quoted !== true) return await openResult('failed', 'input', { reason: `the body of item #${A.item} does not quote the operatorWord between quotation marks ("…", „…“ or “…”); quote the operator's words there, then start the lane again` })
}

// ---------------------------------------------------------------- landing run
// The head's approval of the tip it looked at: the landing never reaches the build, the review or any record.
if (A.land) return await landRun(checkoutRoots.at(-1))

// ---------------------------------------------------------------- build
let mechanicalMerge = false  // the pull run's sync merged main and changed nothing of the lane by hand
if (A.build) {
  const beginStop = await beginRun()
  if (beginStop) return beginStop
  phase('Build')
  startedStages.build = true
  const built = await runPart('lane-build', laneBuild, { delegatedLine: DELEGATED_LINE, laneFacts, driveFacts, scopeFacts, localCheckFacts: `${localCheckFacts} ${turnFacts('build')}${surfaceFacts()}`, build: A.build, routing: claudeRole('build') })
  if (built?.problem && !claudeLimit) return await openResult('failed', 'build', { reason: `the builder step ${built.problem}` })
  if (!built || built.problem) {
    const checkpointStop = await checkpointOrFail('build', 'origin/main', { reason: `the builder returned no result; inspect ${A.worktree} for uncommitted work, checkpoint it, and hand it to a fresh finisher` })
    if (checkpointStop) return checkpointStop
  } else {
    if (built.blocked) return await openResult('escalated', 'build', { reason: blockedReasonOf(built) })
    if (!SHA.test(built.tip || '')) return await openResult('failed', 'build', { reason: `the builder returned a tip that is not a sha: ${String(built.tip).slice(0, 80)}` })
    tip = built.tip; buildReuse = built.reuse; proofBody = built.body?.trim() || null
    log(`built ${tip}`)
  }
} else {
  phase('Sync')
  const syncOnce = async (syncTries) => {
    const nonce = syncTries === 1 ? `sync-${tip}` : `sync-${tip}-${syncTries}`
    const attempt = await relay({ label: syncTries === 1 ? 'sync' : `sync-${syncTries}`, phase: 'Sync', step: 'sync', relayArgs: [...(PULL_RUN ? [A.tip] : []), nonce], nonce, answerKind: 'sync', facts: laneFacts, branch: A.branch, hasLedgers: LEDGERS.length > 0, hasGenerated: GENERATED.length > 0 })
    return syncTries < SYNC_TRIES && trunkMovedDuringSync(attempt) ? syncOnce(syncTries + 1) : attempt
  }
  const synced = await syncOnce(1)
  if (!synced) return await openResult('failed', 'sync', { reason: 'the sync agent returned no result' })
  const { values, problem } = synced
  if (problem || synced.commandFailed) return await openResult('failed', 'sync', { reason: `the sync's relay line ${problem || 'reports a failed git command'}${printedLine(synced)}` })
  if (values.main.code === 1) {
    const conflict = syncConflictOf(values, [...LEDGERS, ...GENERATED.map(([path]) => path)])
    if (!conflict && trunkMovedDuringSync(synced)) return await openResult('escalated', 'sync', { reason: `origin/main kept moving: the lane tip ${values.head.out} still does not contain it after ${SYNC_TRIES} merges, each clean` })
    if (!conflict) return await openResult('escalated', 'sync', { reason: synced.note || `the lane tip ${values.head.out} does not contain origin/main, and the sync named no cause` })
    syncRaisedConflict = true
    carriedOver = [syncConflictFinding(conflict), ...carriedOver.filter(f => f.where !== MERGEABLE_WHERE)]
    carriesBatch = true
    history.push({ after: 0, by: 'sync', conflict: conflict.paths, tip: values.head.out })
  }
  if (PULL_RUN && values.main.code === 0 && sameCommit(values.head.out, tip)) {
    tip = values.head.out
    return handToHead('sync', `the lane at ${tip} already holds origin/main, so there is nothing to pull: land it with the landing run in resume.`, { land: true })
  }
  mechanicalMerge = PULL_RUN && isMechanicalMerge(values, A.tip, [...LEDGERS, ...GENERATED.map(([path]) => path)])
  if (!sameCommit(values.head.out, tip) && !mergedOnto(values, tip)) history.push({ after: 0, by: 'sync', from: tip, tip: values.head.out })
  tip = values.head.out
  syncedTip = tip
  // A run that starts at a fixer has no scope check before its work, so it begins here; every other run begins after the scope check below.
  if (carriesBatch) {
    const beginStop = await beginRun(syncedTip)
    if (beginStop) return beginStop
  }
}

// ------------------------------------------------------- review / fix
const gateRounds = []
// A reviewer's row for the round; the gate carries the range a lost run owes it, which no other reviewer reads.
const reviewerRow = (r, owedRange) => ({ key: r.key, provider: r.provider, role: r.role, isGate: r === GATE, routing: claudeRole(REVIEWER_ROUTING_ROWS[r.key]), ...(r === GATE && owedRange && { range: owedRange }) })
// from is the tip where the round's delta starts (none for a whole-lane round); a limited round hands it back for the resume.
async function reviewRound(which, range, from, sampledLook) {
  const beginStop = await beginRun()
  if (beginStop) return { which, results: [], verdict: { state: 'stopped', stop: beginStop }, range, from }
  // The sampled look is the gate alone and may be skipped, so it never marks the review stage as started.
  if (!sampledLook) startedStages.review = true
  const after = sampledLook?.after ?? spent.total
  const owedRange = takeOwedGateRange()
  const reviewers = which.map(r => reviewerRow(r, owedRange))
  const answer = await runPart('lane-review', laneReview, { item: A.item, pr, repo: A.repo, repoFlag: R, after, tip, delegatedLine: DELEGATED_LINE, noCheckout: NO_CHECKOUT, worktree: A.worktree, roots: checkoutRoots, branch: A.branch, scratch: A.scratch, tag: TAG, label: `r${after}`, range, pullBody: pullRequestBody(), reuse: buildReuse, e2e: A.e2e, e2eNone: A.e2eNone, contract: A.contract, blockingLine: BLOCKING_LINE, reviewers, findingKinds: FINDING_KINDS, finding: FINDING, followup: REPORTED_FOLLOWUP, mechanical: MECHANICAL, gateStandIn: GATE_STAND_IN })
  // A Codex seat (gate or review) that refused its model was replaced in its round by the stand-in; the run keeps it, so a re-check has the seat's row and the record names the one reviewer that ran.
  // A skipped sampled look gave no verdict, so no gate ran and the stand-in is neither held nor named.
  const skippedLook = sampledLook && LOOK_WITHOUT_VERDICT.has(answer.verdict?.state)
  const refusedSeats = skippedLook ? [] : [answer.results, answer.finished?.results].flat().filter(Boolean).map(result => result.seatRefusal?.seat)
  if (refusedSeats.includes('gate')) { gateRefused = true; ROUTING.gate = { ...GATE_STAND_IN } }
  if (refusedSeats.includes('review')) { reviewRefused = true; ROUTING.review = { ...GATE_STAND_IN } }
  if (answer.problem) {
    // The reviewers that finished before a usage limit keep their records, so the resume carries their findings.
    const finished = answer.finished ?? { history: [], followups: [], gateRounds: [], results: [] }
    history.push(...finished.history); followups.push(...finished.followups); gateRounds.push(...finished.gateRounds)
    return { which, results: finished.results, verdict: { state: 'failed', reason: `the review round ${answer.problem}` }, range, from }
  }
  const { results, verdict } = answer
  if (sampledLook && LOOK_WITHOUT_VERDICT.has(verdict.state)) return { which, results, verdict, range, from, unrecorded: true }
  history.push(...answer.history)
  followups.push(...answer.followups)
  if (answer.gateRounds.length) productionSinceGate = false
  gateRounds.push(...answer.gateRounds)
  return { which, results, verdict, range, from, history: answer.history }
}

// The reason names the deltaFrom the resume holds, so the two never differ.
function newRunOf(next) {
  const { deltaFrom } = resumeOf(next)
  const withDelta = deltaFrom ? ` and deltaFrom ${deltaFrom}` : ''
  return `a new run with ${runFormKeys()}${withDelta}`
}
// The script, not the builder or fixer, makes sure the remote branch carries the lane tip, before the claim-scope check
// and every review. Never a force push: a rejected push stops the lane.
// The scope step pushes the branch and reads what origin and HEAD hold; the claim-scope check and the fixer-push retry differ only in label, phase and the values they read.
function scopeRelay(label, phaseName, nonce) {
  return relay(commandRequest({ label, phase: phaseName, step: 'scope', relayArgs: [A.item, A.branch, nonce], nonce, facts: laneFacts }))
}

// A fixer or reviewer may leave the worktree off the lane branch, or the branch behind what was pushed from a detached HEAD. The scope relay re-attaches a HEAD detached above the branch; this names every other state, with nothing pushed,
// and records the re-attach in the history. It returns the reason of a stop, or null when the lane branch is checked out at a tip that is not behind origin.
function checkBranchState(values) {
  const { remote, head, before, current, descends, attach, behind } = values
  if (current.out !== A.branch) {
    const detached = descends.code === 0 ? `re-attaching ${A.branch} failed: git checkout -B exited ${attach.code} (${attach.err})` : `which does not descend from the local ${A.branch}`
    const found = before.out ? `branch ${before.out} is checked out` : `HEAD is detached at ${head.out}, ${detached}`
    return `the worktree does not have ${A.branch} checked out: ${found}; nothing was pushed. Re-attach the branch to the work (git checkout -B ${A.branch} <tip>) and start the run again`
  }
  if (behind.code === 0 && !sameCommit(remote.out, head.out)) return `local ${A.branch} at ${head.out} is behind origin/${A.branch} at ${remote.out}; nothing was pushed. Fast-forward it (git merge --ff-only origin/${A.branch}) and start the run again`
  if (!before.out) history.push({ by: 'scope', reattached: head.out })
  return null
}

// A fix batch may leave a clean merge of origin/main on top of the tip; the lane goes on from that merge, never from any other difference.
function isAdoptedMerge(values) {
  const { push, remote, head, parents, second_parent_in_main: secondParent } = values
  return push.code === 0 && !sameCommit(remote.out, tip) && sameCommit(remote.out, head.out) && mergedOnto(values, tip) &&
    parents.out.split('\n').length === 2 && secondParent.code === 0
}

// unreachableNext is the next run of a stop for an unreachable forge; failureNext is the next run of a stop that failed: only a checkpoint's push names one.
async function pushAndCheckScope(label, unreachableNext, failureNext) {
  phase('Scope')
  const checked = await scopeRelay(label, 'Scope', `${label}-${tip}`)
  if (!checked) return { stop: await openResult('failed', 'scope', { reason: 'the push and claim-scope check returned no result' }) }
  const fail = async (stage, reason) => ({ stop: await openResult('failed', stage, { reason: `${reason}${printedLine(checked)}`, next: failureNext }) })
  const { values, problem } = checked
  if (problem) return fail('scope', `the push and claim-scope check ${problem}`)
  if (checked.unreachable) return { stop: await openResult('awaiting-head', 'scope', { next: unreachableNext, reason: `${checked.unreachable} Start ${newRunOf(unreachableNext)} once it answers.` }) }
  const { push, remote, head, brief } = values
  const branchState = checkBranchState(values)
  if (branchState) return fail('scope', branchState)
  const adoptedMerge = isAdoptedMerge(values)
  if (push.code !== 0 || !(adoptedMerge || sameCommit(remote.out, tip))) {
    return fail('push', `the remote branch ${A.branch} does not carry the lane tip ${tip}: git push exited ${push.code} (${push.err}), origin/${A.branch} is ${remote.out}, HEAD is ${head.out}`)
  }
  if (adoptedMerge) history.push({ by: 'scope', adoptedMerge: head.out, from: tip })
  // A builder may report a short sha; the verdicts and the record keep full ones, so the tip becomes git's full form once, here.
  tip = adoptedMerge ? head.out : remote.out
  if (brief.code !== 0) return fail('scope', `aco brief ${A.item} --json exited ${brief.code}: ${brief.err}`)
  noteSurfaces(values.surfaces)
  // A lane declared as driving nothing that now touches a surface needs a tester: the head restarts it with an e2e text.
  if (E2E_NONE && surfaced()) return { stop: await openResult('awaiting-head', 'scope', { reason: `the lane declared e2eNone (${E2E_NONE}), but aco brief lists a touched surface, which a tester drives like a user. Start a new run with ${runForm()} and e2e.` }) }
  if (!values.claimed) return fail('scope', 'the lane holds no live claim (aco brief reports claim null); a lane without a claim does not reach review')
  return null
}

// Review until clean. After every fix the delta goes back to whoever raised a finding, and the gate returns on a
// material lane when the fix touched production or resolved lane conflicts. REVISE is handled one way everywhere.
// A sampled look passes its own round settings and is skipped when the round gave no verdict.
async function reviewUntilClean(which, range, from, sampledLook) {
  phase('Review')
  const round = await reviewRound(which, range, from, sampledLook)
  if (round.unrecorded) return skipSampledLook(round)
  return await settleReview(round) ?? await storeProvenPoint() ?? await followUpBatch()
}

// A round the head resumes (a Codex reviewer out of usage, a courier whose brief never matched) repeats its range, so the review never moves to another provider.
const blockingOf = rr => rr.results.filter(Boolean).flatMap(v => v.blocking)
// The round's own start with its range as answers, and its blocking findings as the batch.
const reviewRoundNext = (rr, lastBlocking) => ({ fixFirst: lastBlocking, ...(rr.from ? { deltaFrom: rr.from, answers: rr.range } : { answers: A.answers }) })
async function awaitHead(rr, reason, extra = {}) {
  const lastBlocking = blockingOf(rr)
  const next = reviewRoundNext(rr, lastBlocking)
  const carried = ['deltaFrom', 'answers'].filter(key => next[key])
  const carriedText = carried.length ? `, ${carried.join(' and ')} as in resume` : ''
  const fixFirstText = lastBlocking.length ? ' and fixFirst carrying lastBlocking' : ''
  const resume = `start a new run with ${runFormKeys()}${carriedText}${fixFirstText}.`
  return openResult('awaiting-head', 'review', { ...extra, lastBlocking, next, reason: `${reason} ${resume}` })
}
async function awaitLimit(rr) {
  const limits = rr.results.filter(v => v?.limit).map(v => v.limit)
  const named = limits.filter(l => l.resetsAt).map(l => `${l.role} (${l.model}) at ${l.resetsAt}`).join('; ')
  const resetText = named ? `Codex named the reset time: ${named}.` : 'Codex named no reset time.'
  return awaitHead(rr, `a Codex reviewer hit its usage limit; the review never moves to another provider. ${resetText} After the reset`, { limits })
}

// A courier twice found no brief in its transcript: a defect of the plugin on this host that a run meets again until the head routes the gate to the stand-in, which the first action says.
const reportNoBriefRecord = rr => openResult('awaiting-head', 'review', {
  lastBlocking: blockingOf(rr), next: reviewRoundNext(rr, blockingOf(rr)), reason: `a Codex courier found no brief in its own transcript, twice, and started no Codex: ${rr.verdict.reason}.`,
  requiredHeadActions: ['report the defect to the marketplace repository: the courier of lane-review cannot read its brief from the workflow agent transcript', 'until it is repaired, run the gate through routing.gate (the Opus stand-in)'],
})
const awaitBrief = rr => awaitHead(rr, `a Codex courier wrote a different brief than the script composed, twice, and started no Codex: ${rr.verdict.reason}. Then`)

const awaitHung = rr => awaitHead(rr, `a gate hung twice, its run log silent past the threshold and the run killed each time; the gate never falls back to another model: ${rr.verdict.reason}. Then`)

// A fresh Claude reviewer stands in for a gate at its usage limit only on a delta that touched no production path,
// and only when every other result of the round is clean; anything else waits for the gate.
function standInAllowed(rr) {
  const gateResult = rr.results[rr.which.indexOf(GATE)]
  const othersClean = rr.results.every(v => v === gateResult || (v && !v.limit && !v.blocking.length))
  return MATERIAL && REVIEWER_PROVIDER === 'claude' && gateRounds.at(-1)?.verdict === 'REVISE' && !productionSinceGate && Boolean(gateResult?.limit) && othersClean
}

async function standIn(rr) {
  const last = gateRounds.at(-1)
  gateUnseen ||= { seenTip: last.tip, findings: last.blocking, limit: rr.results[rr.which.indexOf(GATE)].limit }
  const range = `only this delta: git diff ${last.tip}..HEAD — commits the final gate has not seen. They answer the gate's findings:\n${listFindings(last.blocking)}` +
    `\nThe limited round the gate would have re-checked was given this range, with the fixer's proof notes and fold-ins to judge:\n${rr.range}`
  phase('Review')
  return settleReview(await reviewRound([STANDIN], range, last.tip))
}
const settleLimit = rr => standInAllowed(rr) ? standIn(rr) : awaitLimit(rr)

// Each round judges the previous fix, so rounds run one after another; the fix budgets bound the recursion.
async function reviseAfter(rr) {
  const blocking = blockingOf(rr)
  const raised = rr.which.filter((r, i) => rr.results[i] && rr.results[i].blocking.length > 0)
  const gateStreak = gateRounds.slice(-3)
  if (gateStreak.filter(round => round.verdict === 'REVISE').length === 3) {
    return openResult('awaiting-head', 'review', { gateRevisions: gateStreak, lastBlocking: blocking, reason:
      'The final gate returned REVISE three times in a row; no fixer was started. Re-ask the pull question against gateRevisions first, ' +
      `then start a new run with ${runFormKeys()} and fixFirst, or re-cut the item.`, noResume: 'the head re-asks the pull question against gateRevisions first, then starts a run with fixFirst or re-cuts the item' })
  }
  // A reviewer that approved the tip has proven it, whichever other reviewer revises it; its verdict goes to the claim before the fixer can die.
  // Not when the approval follows a revision of the same tip: aco lands the last stored verdict, so that segment stays unstored until the fixer's commits are judged.
  if (rr.history.some(entry => entry.verdict === 'APPROVE') && !approvesRevisedTip(history)) {
    const stored = await storeProvenPoint()
    if (stored) return stored
  }
  const f = await fixRound(blocking, 'the review', ROUND.review, 'review', false, raised.some(r => VERDICT_STAGES[r.key] === 'gate') ? 'gate' : 'review')
  if (f.stop) return f.stop
  if (!f.range) return openResult('failed', 'review', { reason: 'a review finding was answered by a merge alone', lastBlocking: blocking })
  const next = f.gateAgain && !raised.includes(GATE) ? raised.concat([GATE]) : raised
  phase('Review')
  return settleReview(await reviewRound(next, f.range, f.deltaFrom))
}

async function settleReview(rr) {
  const settleSlip = { stopped: (stoppedRound) => stoppedRound.verdict.stop, limited: settleLimit, 'brief-mismatch': awaitBrief, 'no-brief-record': reportNoBriefRecord, hung: awaitHung, revise: reviseAfter }[rr.verdict.state]
  if (settleSlip) return settleSlip(rr)
  if (rr.verdict.state === 'failed') return claudeLimit ? awaitHead(rr, claudeLimitReason('review'), { claudeLimit }) : openResult('failed', 'review', { reason: rr.verdict.reason })
  if (rr.verdict.state === 'architectural') return openResult('escalated', 'review', { reason: 'architectural verdict' })
  return null
}

// A builder's work, and the commits a resumed run inherits, are checked against the claim before the first review, like every fixer's.
// A carried batch is checked after it instead: that check is branch-wide, and a fixer must be able to revert what the head names.
let firstScopeCheck = null
if (!carriesBatch && A.build) {
  firstScopeCheck = await pushAndCheckScope(`scope-${spent.total}`, {})
} else if (!carriesBatch) {
  firstScopeCheck = await pushAndCheckScope('scope-resume', headsRunForm())
}
if (firstScopeCheck?.stop) return firstScopeCheck.stop
const synchronizedBeginStop = syncedTip && !carriesBatch ? await beginRun(syncedTip) : null
if (synchronizedBeginStop) return synchronizedBeginStop
const dutyOfGate = await sampledDuty(firstBegan)
if (dutyOfGate.stop) return dutyOfGate.stop
// Re-entry after the head settled an awaiting-head result: review only the fix commits no reviewer has seen yet.
// Re-entry at the fix: the head hands over blocking findings from an earlier run (for example the tester's), and
// in-place follow-ups to fold in. The delta the fixer makes is reviewed before the test and CI run again.
let firstReview
if (carriesBatch) {
  followups.push(...(A.foldIn || []))
  // A conflict alone is the CI budget's round, as CI's own conflict finding is; joined to a carried batch it is that batch's round.
  const conflictOnly = syncRaisedConflict && carriedOver.length === 1 && !A.foldIn?.length
  let carriedFrom = 'the head (carried over from the previous run)'
  if (syncRaisedConflict) carriedFrom = conflictOnly ? 'the sync' : 'the sync and the head (carried over from the previous run)'
  const f = await fixRound(carriedOver, carriedFrom, carriedOver.some(isCiFinding) ? ROUND.mixed : ROUND.head, conflictOnly ? 'ci' : 'test', true)
  if (f.stop) return f.stop
  firstReview = firstReviewRange({ deltaFrom: A.deltaFrom, answers: A.answers, tip, item: A.item, pr, repoFlag: R, pullBody: pullRequestBody(), fix: { ...f, findingsText: listFindings(carriedOver), foldInsText: foldInsInRange(f.foldIn, f.declinedBy) } })
} else {
  firstReview = firstReviewRange({ deltaFrom: A.deltaFrom, answers: A.answers, pullRun: PULL_RUN })
}
const firstStages = dutyOfGate.owed ? [REVIEW, GATE] : ALL
const firstStop = await reviewUntilClean(firstStages, firstReview.range, firstReview.from)
if (firstStop) return firstStop
const lookStop = dutyOfGate.take ? await sampledLook() : null
if (lookStop) return lookStop

// ---------------------------- open the pull request
// The lane opens the pull request after the review approves and before the first CI read: the builder opens none, so no CI run starts on a tip no reviewer has seen.
// A pull request that already exists for the branch is adopted; a refused open ends at the open stage and the resume is the tip alone, which adopts whatever exists.
// The courier writes the pull request body to the file and the printer step screens and posts it.
async function relayBodyFile({ file, courierLabel, ...step }) {
  const { brief, before } = textCourier({ text: pullRequestBody(), subject: 'the pull request body of one lane', file, worktree: A.worktree, label: courierLabel })
  return await relay({ ...step, brief, before })
}
let unclosedParent = ''  // the parent aco check refused the pull request for leaving open, at the last read that answered
async function openPullRequest() {
  phase('Open')
  const file = `${A.scratch}/${TAG}-pr-body.md`
  const relayed = await relayBodyFile({ file, label: 'open', phase: 'Open', step: 'open', relayArgs: [A.item, A.branch, A.repo || '', file, 'open'], nonce: 'open', courierLabel: 'pr-body' })
  const problem = openProblem(relayed)
  if (problem) {
    const exists = Number.isInteger(relayed?.values?.number)
    let repair = `Run \`gh pr create --head ${A.branch} --title "$(gh issue view ${A.item}${R} --json title --jq .title)" --body-file ${file}${R}\` and \`aco check <pr>\``
    if (exists) repair = `Pull request #${relayed.values.number} exists: edit its body at ${file} until \`aco check ${relayed.values.number}\` accepts it`
    if (relayed?.values?.body?.code) repair = `Open it by hand with a body that names no local path (the body file is ${file})`
    return await openResult('awaiting-head', 'open', { reason: `the pull request did not open: ${problem}${printedLine(relayed)}. ${repair}, or start a new run with ${runForm()}, which adopts a pull request that exists.` })
  }
  pr = relayed.values.number
  unclosedParent = relayed.values.unclosed_parent
  log(`opened PR #${pr} at ${tip}`)
  return null
}
// A fixer's amended body goes onto the existing pull request by the lane, through the printer's screen: a worktree path is rewritten, any other local path stops the run before anything is posted.
async function patchPullRequestBody() {
  const file = `${A.scratch}/${TAG}-pr-body-${spent.total}.md`
  const nonce = `patch-${spent.total}-${tip}`
  const relayed = await relayBodyFile({ file, label: `patch-${spent.total}`, phase: 'Fix', step: 'patch', relayArgs: [pr, A.repo || '', file, nonce], nonce, courierLabel: `pr-body-${spent.total}` })
  const problem = patchProblem(relayed)
  if (!problem) return null
  return await openResult('awaiting-head', 'fix', { reason: `the fixer's amended pull request body was not posted: ${problem}${printedLine(relayed)}. Its commits are pushed; post the text at ${file} once it names no local path (REST PATCH with --input), then start a new run with ${runForm()}.` })
}
if (!pr) {
  const openStop = await openPullRequest()
  if (openStop) return openStop
}

// ---------------------------- end-to-end test and CI side by side
// laneTest returns the tester's answer, null when both agents ended without a result, or a problem the lane stops on.
const explore = (n, fixRange, ciRead) => runPart('lane-test', laneTest, { fixRange, ciRead, repoFlag: R, delegatedLine: DELEGATED_LINE, n, pr, tip, worktree: A.worktree, repoApi: REPO_API, roots: checkoutRoots, scratch: A.scratch, tag: TAG, e2e: A.e2e, removeTesterTrees: (prefix) => relay(commandRequest({ label: `untree-${n}`, phase: 'Test and CI', step: 'untree', relayArgs: [prefix, 'untree'], nonce: 'untree', facts: laneFacts })), contract: A.contract, laneFacts, surfaceFacts: surfaceTesterFacts(), surfaced: surfaced(), blockingLine: BLOCKING_LINE, finding: FINDING, followup: REPORTED_FOLLOWUP, routing: claudeRole('test') })
// The paths the watcher's findings name; the printer keeps those among the pull request's changed files.
const findingPaths = (failing = []) => [...new Set(failing.map(finding => findingPath(finding.where)).filter(Boolean))]
// Review and tester (when the run declares one) both passed on the tip, so a CI read that stays refused leaves only the check runs for the head to read.
const provenOnTip = () => approvedOn(history, tip) && !testBlocking.length && (E2E_NONE !== undefined || lastTestedTip === tip)
const unclosedParentActions = () => unclosedParent ? [`aco check refuses pull request #${pr} only because it closes the last open child of parent ${unclosedParent}: before landing, edit its body to add \`Closes ${unclosedParent}\` when that parent's Done when is met, otherwise cut or name the work left in the parent; then run \`aco check ${pr}\`, which also names the paths outside the claim of item #${A.item} that this refusal hid, and revert each one that does not belong to the item`] : []
// The actions of a stop after which the head reads the check runs by hand, then lands without a new run; what an unclosed parent asks before that landing comes first.
const restCheckActions = () => [...unclosedParentActions(), `without a new run: read the check runs of ${tip} with \`gh api ${REPO_API}/commits/${tip}/check-runs --paginate\` (REST, outside the GraphQL budget); once at least one exists and every one is completed and green, ${landingRunText()}`]
// The stop's reason names the shared checks and the withheld advisory findings; both are red on main too and fixed there.
const withheldPath = (withheld, where) => { const rules = withheld.filter(finding => finding.where === where).map(finding => finding.rule).filter(Boolean); return `"${where}"` + (rules.length ? ` (${rules.join(', ')})` : '') }
const redOnMainReason = (shared, withheld) => [
  shared.length && `the CI check(s) ${shared.map(name => '"' + name + '"').join(', ')} are red on the base branch tip too`,
  withheld.length && `the advisory finding(s) ${[...new Set(withheld.map(finding => finding.where))].map(where => withheldPath(withheld, where)).join(', ')} name a path this pull request does not change`,
].filter(Boolean).join(', and ') + ': red on main too, fix it on main, then start a new run with pr and tip; no fixer was launched. If this lane\'s item is that repair, add fixFirst.'
// A door that refuses a red of declared loosenings alone: no fixer can remove it, so the head acts on the door's own line.
const doorRefusalReason = ({ code, line }) => {
  const refusedWith = line ? `exit ${code}: ${line}` : `exit ${code}`
  return `the red checks are the quality verdict alone, red because the diff holds only declared loosenings, and quality's merge door, asked with --dry-run, refused it (${refusedWith}), so no fixer was launched. Remove the cause the line names, then ${landingRunText()}, as the Awaiting-head results of lane.md give; a lane behind main starts a new run with pr and tip. A repository whose gate pin is below quality v0.29.0 has no --head and answers no pull request <sha>, so its pin moves first.`
}
async function watchCi(n, rerun) {
  const watched = await runPart('lane-ci', laneCi, { delegatedLine: DELEGATED_LINE, pr, n, rerun, repo: A.repo, repoFlag: R, inRepo: IN_REPO, repoApi: REPO_API, worktree: A.worktree, roots: checkoutRoots, finding: FINDING, mechanical: MECHANICAL })
  if (!watched || watched.problem) return watched
  const nonce = `ci-${n}-${tip}`
  const sentPaths = findingPaths(watched.failing)
  const read = await relay(commandRequest({ label: `ci-read-${n}`, phase: 'Test and CI', step: 'ci', relayArgs: [pr, A.repo || '', pathsArgument(sentPaths), nonce], sentPaths, nonce, facts: laneFacts, watched, rerun: Boolean(rerun) }))
  if (!read) return { problem: 'ended without reading the CI values' }
  if (read.problem) return { problem: `read the CI values, but their relay line ${read.problem}${printedLine(read)}` }
  if (read.unreachable) return { unreachable: read.unreachable }
  const { view } = read.values
  if (view.code !== 0) return { problem: `could not read the pull request: gh api pulls exited ${view.code}: ${view.err ?? ''}` }
  return { ...watched, ...read.ci }
}

// A red CI starts the fixer at once; the tester's answer joins the next batch, and the round awaits the tester only when CI
// has nothing of its own to fix. The tester judges the tip it started on, which later fixes may move. One tester runs at a time.
let n = 0
let testCalls = 0
// A mechanical merge of main keeps a stored tester pass at the approved tip, unless a fix since touched production.
const testerPassStands = mechanicalMerge && !productionSinceTest && Boolean(firstBegan.tested?.some(sha => sameCommit(sha, A.tip)))
let needTest = !E2E_NONE && !testerPassStands
let uncoveredPaths = ''  // the paths aco check named outside the claim at the last CI read, or null when that read failed
let doorOpened = false  // the last CI read was a verdict red that quality's merge door accepted
let lockRetried = false
let rerunRed  // the red jobs a flake dispute hands to the next watch for one re-run
let firstPendingWatch  // the CI watch that ended pending and spent the run's one second watch: its number and tip
let ciSecondWatch  // what a ready-to-land result says when CI ended only in that second watch
const firstPendingWatchName = () => `ci-${firstPendingWatch.number} at ${firstPendingWatch.tip}`
// The stop for a CI that had not finished: how to go on and, on a proven tip, the head's way without a new run.
function pendingStop(read) {
  return openResult('awaiting-head', 'ci', { reason: `${read} Start a new run with ${runForm()} once CI has finished.`, ...(provenOnTip() && { requiredHeadActions: restCheckActions() }) })
}
// What the CI step read at this tip, for a tester that starts after it: the state and the red checks with their run and job ids.
function ciReadOf(ci) {
  const redChecks = ci.red.map(job => '"' + job.name + '" (run ' + (job.runId || 'none') + ', job ' + (job.jobId || 'none') + ')')
  const red = redChecks.length ? ` Red checks: ${redChecks.join(', ')}.` : ''
  return `CI at ${tip} has finished and the CI step read it: ${ci.state}.${red}`
}
function startTest(ci) {
  startedStages.test = true
  needTest = false
  productionSinceTest = false
  trackTest(tip, explore(testCalls++, fixRangeOfTest(), E2E_AFTER_CI ? ciReadOf(ci) : undefined))
}
// Judges the pending tester's answer; returns the result that stops the lane, or undefined. A lock-busy answer is retried once, awaited when CI has nothing of its own to fix.
async function settleTest(ci, awaitRetry = true) {
  let e2e = await takePendingTest()
  if (e2e?.verdict === 'failed' && e2e.lockBusy && !lockRetried) {
    lockRetried = true
    log('the load stayed above the limit; trying the end-to-end test once more')
    startTest(ci)
    if (!awaitRetry) return
    e2e = await takePendingTest()
  }
  const unusable = unusableTesterReason(e2e)
  if (unusable && e2e?.lockBusy && e2e.verdict === 'failed') {
    return openResult('awaiting-head', 'test', { reason: `load wait: the load stayed above the limit for both tries, so the end-to-end test did not run; CI of this round: ${ci && !ci.problem && !ci.unreachable ? ci.state : 'not readable'}. Start a new run with pr and tip once the load falls.` })
  }
  if (unusable) return openResult('failed', 'test', { reason: unusable })
  recordUsableTest(e2e, await storedRecording(e2e, relay))
  // A PASS on a tip a fix has since changed in production is stale: a new tester runs on the current tip.
  if (productionSinceTest) needTest = true
  if (e2e.verdict === 'PASS') return await storeProvenPoint()
}
while (true) {
  phase('Test and CI')
  const testBeginStop = needTest && !pendingTest ? await beginRun() : null
  if (testBeginStop) return testBeginStop
  const secondWatch = firstPendingWatch?.number === n - 1
  // The second watch starts no tester: a tip that needs one gets it once that watch is clear.
  if (needTest && !pendingTest && !E2E_AFTER_CI && !secondWatch) startTest()
  const rerunBatch = rerunRed
  const ci = await watchCi(n, rerunBatch?.red)
  rerunRed = undefined
  n++
  if (!ci || ci.problem || ci.unreachable) {
    const stop = pendingTest && await settleTest(ci)
    if (ci?.unreachable) return stop || await openResult('awaiting-head', 'ci', { reason: `${ci.unreachable} Start a new run with ${runForm()} once it answers.`, ...(provenOnTip() && { requiredHeadActions: restCheckActions() }) })
    if (stop) return stop
    const lost = ci ? `the CI watcher ${ci.problem}` : 'the CI watcher returned no result'
    const reason = secondWatch ? `CI was still pending at the first watch, ${firstPendingWatchName()}, and the second watch, ci-${n - 1}, gave no answer: ${lost}.` : lost
    // At a Claude usage limit no pending stop: the failed path turns it into the limit's own stop, which keeps the head from resuming into the limit.
    if (secondWatch && !claudeLimit) return await pendingStop(reason)
    return await openResult('failed', 'ci', { reason })
  }
  if (!sameCommit(ci.head, tip)) return await openResult('failed', 'ci', { reason: `the pull request head ${ci.head} is not the lane tip ${tip}` })
  const { shared, withheld = [], unproven, ownRed, sharedOnly } = ci
  uncoveredPaths = ci.uncovered
  if (ci.unclosedParent !== null) unclosedParent = ci.unclosedParent
  // A door that opens leaves no red for a fixer, as a green read does.
  const clear = ci.green || Boolean(ci.doorOpens)
  doorOpened = Boolean(ci.doorOpens)
  // With e2eAfterCi the tester starts on the first clear read of a finished CI, never beside the watcher.
  if (E2E_AFTER_CI && needTest && !pendingTest && clear && !ci.readError && !ci.pending && !ci.unproven) startTest(ci)
  if (pendingTest && (testSettled || clear || sharedOnly || ci.doorRefusal)) {
    const stop = await settleTest(ci, clear || sharedOnly || Boolean(ci.doorRefusal))
    if (stop) return stop
  }
  history.push({ after: spent.total, by: `ci-${n - 1}`, verdict: ci.verdict, blocking: ci.failing.map(f => f.where), deterministic: ci.failing.filter(f => f.deterministic === true).map(f => f.where) })
  if (ci.readError) return await openResult('failed', 'ci', { reason: ci.readError })
  if (ci.pending) {
    // Another watch after a re-run would re-run the job again, or lose the flake batch that is consumed by now.
    if (!firstPendingWatch && !ci.reran) {
      firstPendingWatch = { number: n - 1, tip }
      carryHeldFindingsToStop()
      log(`CI is still pending at ${tip}; watching it once more`)
      continue
    }
    const bothWatches = firstPendingWatch ? ` CI was still pending at two watches of this run, ${firstPendingWatchName()} and ci-${n - 1} at ${tip}.` : ''
    return await pendingStop(`${ci.pending}${bothWatches}`)
  }
  if (secondWatch) ciSecondWatch = `CI at ${tip} was still pending after ci-${n - 2} and ended only in the second watch, ci-${n - 1}`
  if (unproven) return await openResult('failed', 'ci', { reason: `CI reported green, but the check listing does not prove it: ${unproven}` })
  // The one re-run of a disputed flake came back red (a red shared with main aside): the disagreement between the fixer and CI is the head's.
  if (rerunBatch && !clear && !sharedOnly) return await awaitHeadOnDispute(rerunBatch.fixed, rerunBatch.blocking)
  if (testBlocking.length === 0 && clear) {
    if (!needTest) break
    continue
  }
  if (ci.doorRefusal && testBlocking.length === 0) {
    if (needTest && !E2E_AFTER_CI) continue
    return await openResult('awaiting-head', 'ci', { noResume: 'the head removes the cause the door names first, which the reason names; no run continues the lane', reason: doorRefusalReason(ci.doorRefusal), requiredHeadActions: unclosedParentActions() })
  }
  if (sharedOnly && testBlocking.length === 0) {
    return await openResult('awaiting-head', 'ci', { reason: redOnMainReason(shared, withheld) })
  }
  const taken = takeTestBlocking()
  const ciBlocking = clear || sharedOnly ? [] : ownRed
  const f = await fixRound(taken.concat(ciBlocking), taken.length ? 'the end-to-end test and CI' : 'CI', taken.length ? ROUND.mixed : ROUND.ci, clear || sharedOnly ? 'test' : 'ci')
  if (f.stop) return f.stop
  if (f.flakes) {
    const isOwn = finding => ownRed.some(own => own.where === finding.where && own.rule === finding.rule)
    const ownJobs = ci.red.filter(job => !shared.includes(job.name) && job.findings.some(isOwn))
    if (!(ownJobs.length && ownJobs.every(job => job.runId && job.jobId))) return await awaitHeadOnDispute(f.fixed, ciBlocking)
    flakeRerunUsed = true
    followups.push(...f.flakes)
    adoptFixerTip(f.fixed)
    rerunRed = { red: ownJobs, fixed: f.fixed, blocking: ciBlocking }
    continue
  }
  const stop = f.range && await reviewUntilClean(f.gateAgain ? ALL : [REVIEW], f.range, f.deltaFrom)
  if (stop) return stop
  // The tester runs again when it had failed or when any fix since its last run (a review fix included) touched production.
  // A clean merge of main alone does not re-run it: the integrated tree is then proven by CI, not by the tester. CI always runs again.
  needTest ||= !E2E_NONE && (taken.length > 0 || productionSinceTest)
}

// A pull run judges only what came after the approved tip, so the result names each approval its risk requires that the stored runs do not hold at that tip.
function unapprovedTipActions() {
  if (!PULL_RUN) return []
  const stages = [['review', firstBegan.approved], ...(MATERIAL ? [['gate', firstBegan.gateApproved]] : [])]
  const missing = stages.filter(([, shas]) => !shas?.some(sha => sameCommit(sha, A.tip))).map(([stage]) => stage)
  const unread = firstBegan.gap ? ` (${firstBegan.gap})` : ''
  return missing.length ? [`there is no stored ${missing.join(' and no stored ')} approval at ${A.tip}, the tip this pull run was given as approved${unread}: the run judged only ${A.tip}..${tip}, so before landing start a run with pr and tip, which reviews the whole lane`] : []
}
const stillOpen = openFollowups()
// A clean merge of main moves the tip without a verdict, and aco refuses a landing whose head the record's last verdict did not judge.
const lastJudged = lastVerdictSha(history)
if (lastJudged !== tip) return await openResult('awaiting-head', 'record', { reason: `the tip ${tip} carries commits no review or gate verdict judged (the last verdict judged ${lastJudged ?? 'nothing'}), so aco would refuse to land it. Start a new run with ${runForm()} for a review of the whole lane.` })
// A run that reaches ready-to-land stored its last proven point, so only a segment begun since then still needs a record; the landing takes none.
let finalRecord = lastWritten
if (segmentBegun) {
  finalRecord = await writeRecord()
  // The landing needs the file aco accepts, so a record that fails its check leaves the lane for the head.
  if (finalRecord.problem) return await openResult('awaiting-head', 'record', { reason: `${finalRecord.problem}. Start a new run with ${runForm()}.` })
  const refusedAdd = await addRecord(finalRecord)
  if (refusedAdd) return await openResult('awaiting-head', 'record', { reason: refusedAddReason(refusedAdd, 'ready-to-land') })
}
return resultInOrder({
  status: 'ready-to-land', pr, tip, spent, routing: ROUTING, ...(OPERATOR_WORD && { operatorWord: OPERATOR_WORD }), ...recordView(finalRecord, began), history, followups: stillOpen, raisedBeforeTip: raisedBeforeTip(stillOpen), folded: foldedFollowups(), disputed,
  ...gateUnseenView(), ...sampledView(), ...(ciSecondWatch && { ciSecondWatch }),
  requiredHeadActions: [
    ...unapprovedTipActions(),
    ...(OPERATOR_WORD ? [`quote the operatorWord with its source in the body of pull request #${pr}: the lane may have run above the effort cap or on fable on the operator's word`] : []),
    ...(gateRefused || (MATERIAL && isGateStandIn('gate', ROUTING.gate.model, ROUTING.gate.effort)) ? [`name the opus/high stand-in as the final gate in the body of pull request #${pr}: ${gateRefused ? 'Codex refused the gate model' : 'the lane ran no Codex gate'}`] : []),
    ...(reviewRefused ? [`name the opus/high stand-in as the independent reviewer in the body of pull request #${pr}: Codex refused the review model`] : []),
    ...(gateUnseen ? [`name ${gateUnseen.seenTip}..${tip} in the body of pull request #${pr}: the final gate, at its usage limit, did not see that range`] : []),
    ...(gateMissedRange() ? [`name ${gateMissedRange()} in the body of pull request #${pr}: the final gate did not see that range, so confirm it holds only mechanical or test-only changes before landing, or start a run with pr and tip so the gate judges it`] : []),
    ...unclosedParentActions(),
    ...(uncoveredPaths === null && !unclosedParent ? [`the ci step's aco check read failed, so paths outside the claim of item #${A.item} are unknown: run \`aco check ${pr}\` before landing and revert each path that does not belong to the item`] : []),
    ...(uncoveredPaths ? [`aco check names paths outside the claim of item #${A.item}: ${uncoveredPaths}. Revert each path that does not belong to the item and land the rest, which aco notes; the claim needs no rescope`] : []),
    ...(raisedBeforeTip(stillOpen).length ? ['re-check the follow-ups in raisedBeforeTip against the returned tip before routing them'] : []),
    ...(stillOpen.length ? [`route ${stillOpen.length} follow-up(s) to their owning items before landing: a pullable one of a container as an uncut [[slice]] row, else a body line`] : []),
    `${landingRunText()}, which runs \`aco land ${pr} --head ${tip}\` on the runs stored on the claim, only while the pull request head is still ${tip}${doorOpened ? '; the pull request is red only where quality\'s merge door accepts it, so aco land merges it through that door, which it runs itself and which needs the head to hold the base\'s tip' : ''}`,
  ],
})
