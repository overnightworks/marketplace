// The phrase Codex prints when the account is out of usage (typographic apostrophe in "You’ve", so the match starts after it).
const USAGE_LIMIT = 'hit your usage limit'
// The line Codex prints, as its last line, when the account does not serve the routed model.
const refusalStart = model => `ERROR: The '${model}' model is not supported`

// A limit or a refusal counts only as the reason of a failed Codex run that exited above 0; a refusal only for a lane that names a stand-in for it (the gate and the review seat alike);
// anywhere else it is a courier's mistake and dropped. Only the refusal line's start is checked: the courier read the last line, as it did for the limit.
function guardCourierStop(answer, reviewer, gateStandIn) {
  if (!answer?.limit && !answer?.refusal) return answer
  const { limit, refusal, ...rest } = answer
  const failedCodexRun = reviewer.provider === 'codex' && answer.verdict === 'failed' && answer.codexExit > 0
  if (failedCodexRun && typeof limit?.line === 'string' && limit.line.includes(USAGE_LIMIT)) {
    return { ...rest, limit: { role: reviewer.key, model: reviewer.routing.model, line: limit.line, resetsAt: limit.resetsAt ?? null } }
  }
  const refused = failedCodexRun && gateStandIn && typeof refusal?.line === 'string' && refusal.line.startsWith(refusalStart(reviewer.routing.model))
  return refused ? { ...rest, refusal: { seat: reviewer.key, model: reviewer.routing.model, line: refusal.line } } : rest
}

const TEST_LAYER_RULE_D1 = `D1 (one behaviour, one test, at the lowest layer that can prove it; a flow test proves a path once, its variants are parametrized unit or integration tests; a branch a flow test reaches gets no mirror unit test)`
const TEST_SHAPE_RULE_D3 = `D3 (cases that differ only in data are one parametrized test whose case ids state the behaviour; shared arrangement lives in fixtures and builders)`
const REUSE_JUDGMENT_RULE = `Judge it: new code that repeats existing code the search should have found is a blocking finding.`
const COURIER_REVISE_IS_VALID_RULE = `APPROVE, REVISE and architectural are all valid review results, and a REVISE with blocking findings is never failed — the lane sends those findings to a fixer. Copy them verbatim from the out.json into the StructuredOutput call.`
const READ_BODIES_LIVE_RULE = `Read the item body and the pull request body live`
// How a reviewer or fixer reads the pull request body: live while the pull request exists, else as the lane holds it, because the lane opens the pull request only after the review approves.
const pullBodyReading = ({ pr, repoFlag, pullBody }) => pr
  ? `the pull request body (gh pr view ${pr}${repoFlag} --json body --jq .body)`
  : `the pull request body, which does not exist yet (the lane opens the pull request after the review approves, with this text):\n<pull-request-body>\n${pullBody}\n</pull-request-body>\n`
const STRUCTURED_OUTPUT_ONLY_LINE = `Your only final action is the StructuredOutput call; never write a text answer first.`
const SPEC_ID_LINE = `For each spec ID whose rule sentence or citing test the range adds, changes or deletes (\`git grep -w <ID>\` finds both): ` +
  `a change to the sentence that no line of the Contract states is a blocking finding; ` +
  `so is a citing test that does not prove its sentence, reported only with one behaviour change that breaks the sentence while its citing tests pass.`

const appendedPullBody = (pr, repoFlag) => (pr ? String.raw` && printf '\n\n-----\nThe current pull request body (gh pr view):\n' && gh pr view ${pr}${repoFlag} --json body --jq .body` : '')

// The Antigravity run's session settings (the providers skill's read-only reviewer): no MCP tool and no URL read.
const AGY_SETTINGS = JSON.stringify({ permissions: { allow: [], deny: ['read_url(*)', 'mcp(*)'] } })
// The judge of the Antigravity envelope, fail closed: only a SUCCESS status, no denied action and a structured_output valid against the schema file (required keys, closed objects, enums, types, array items) write the out file; any other envelope, a non-JSON stdout included, ends non-zero.
const AGY_JUDGE = [
  'import json, pathlib, sys',
  'envelope = json.load(open(sys.argv[1]))',
  'schema = json.load(open(sys.argv[3]))',
  'kinds = {"object": dict, "array": list, "string": str, "boolean": bool}',
  'valid = lambda value, shape: isinstance(value, kinds[shape["type"]]) and value in shape.get("enum", [value]) and (shape["type"] != "object" or (set(shape["required"]) <= set(value) <= set(shape["properties"]) and all(valid(value[key], shape["properties"][key]) for key in value))) and (shape["type"] != "array" or all(valid(item, shape["items"]) for item in value))',
  'verdict = envelope.get("structured_output")',
  'ok = envelope.get("status") == "SUCCESS" and not envelope.get("denied_actions") and valid(verdict, schema)',
  'ok and pathlib.Path(sys.argv[2]).write_text(json.dumps(verdict))',
  'sys.exit(0 if ok else "the envelope is no clean verdict: status=%s denied_actions=%s" % (envelope.get("status"), envelope.get("denied_actions")))',
].join('; ')

// agy takes the brief as one argument, which the kernel limits to 128 KiB (one byte for the terminator).
const AGY_ARGUMENT_LIMIT = 131072
// The diff of the whole lane and its numstat as text for a seat that runs no git: a delta round gets it too, its range text names what to look at closely.
// The commands run in the worktree outside the seat's sandbox and fail the start line when the brief would pass the argument limit.
const diffAfterBodies = base => [
  String.raw`{ printf '\n\n-----\nThe diff of the whole lane, as git prints it, since you run no command: git diff --numstat origin/main...HEAD, then git diff origin/main...HEAD:\n' && git diff --numstat origin/main...HEAD && git diff origin/main...HEAD; } >> ${base}-brief.md`,
  `{ [ "$(wc -c < ${base}-brief.md)" -lt ${AGY_ARGUMENT_LIMIT} ] || { echo 'the brief with the diff passes the 128 KiB argument limit of agy' >&2; false; }; }`,
]

// The CLI detail of each provider's review seat, one row each, that the shared courier fills in: its name, what the brief says of its sandbox, the files it leaves, the command lines of the courier's start, what the courier does when it fails.
// A seat's run ends by writing its exit status to the marker, and a clean run leaves its verdict as valid JSON in ${base}-out.json.
const SEATS = {
  codex: {
    name: 'Codex',
    sandboxIntro: 'Read-only sandbox: read files and run read-only commands freely; do not run tests.',
    sandboxLimits: 'The sandbox has no network and cannot write, /tmp included; report a command you cannot run as not verified, never as a blocking finding.',
    rules: '',
    leftovers: () => '',
    prepare: () => [],
    afterBodies: () => [],
    run: (base, routing, worktree) => `codex exec -s read-only -C ${worktree} -m ${routing.model} -c model_reasoning_effort=${routing.effort} --output-schema ${base}-schema.json -o ${base}-out.json - < ${base}-brief.md`,
    afterFailure: base =>
      `5. If ${base}-run.log says the model is at capacity, wait 5 minutes and start again from step 1, once, with the same model. Never switch models: a gate stays on its model. Never retry a usage limit (step 6).\n`,
    stopLines: (base, routing) =>
      `   When the exit status is above 0, also run: grep -v '^[[:space:]]*$' ${base}-run.log | tail -n 1\n` +
      `   Only that last non-empty line counts, because the log echoes the brief. If it contains "${USAGE_LIMIT}", Codex is out of usage: add limit to the answer, with line that line verbatim and resetsAt the text after "try again at" (any case) to the end of the line without a final period, or null when the line has none. Never wait for the reset and never retry a limit.\n` +
      `   If that last non-empty line instead starts with "${refusalStart(routing.model)}", Codex refuses the model: add refusal to the answer, with line that line verbatim. Never retry a refusal.\n`,
  },
  // The command of the providers skill's Antigravity reviewer (read-only): a write is stopped by the bind, a seat's usage limit and refusal shapes are unobserved, so a failed run is only failed.
  antigravity: {
    name: 'Antigravity',
    sandboxIntro: 'Read-only sandbox: read the files of the worktree with your file tools and do not run tests; a tool call that needs a permission no rule grants is denied and ends your run, so run no shell command, git included: the whole lane\'s diff follows this brief as the output of the git commands its header names, and the range below names the part to judge closely.',
    sandboxLimits: 'The filesystem is read-only and you must use no network; report a check you cannot make as not verified, never as a blocking finding.',
    rules: `The rules you apply, from the code-reviewer agent:\n${REVIEWER_RULES}\n\n`,
    leftovers: base => ` ${base}-envelope.json ${base}-settings.json ${base}-judge.py`,
    prepare: base => [`printf %s '${AGY_SETTINGS}' > ${base}-settings.json`, `printf %s '${AGY_JUDGE}' > ${base}-judge.py`],
    afterBodies: diffAfterBodies,
    run: (base, routing) => `bwrap --ro-bind / / --dev-bind /dev /dev --bind "$HOME/.gemini" "$HOME/.gemini" agy -p "$(cat ${base}-brief.md)" --model ${routing.model}-${routing.effort} --mode plan --sandbox --settings ${base}-settings.json --output-format json --json-schema ${base}-schema.json > ${base}-envelope.json && python3 ${base}-judge.py ${base}-envelope.json ${base}-out.json ${base}-schema.json`,
    afterFailure: () => `5. Never start the seat again yourself after a failed run and never switch models: a gate stays on its model.\n`,
    stopLines: () => '',
  },
}

// The error Codex prints when the courier started it without writing the output schema first.
const SCHEMA_READ_ERROR = 'Failed to read output schema file'
const LIMIT = {
  type: 'object',
  required: ['line', 'resetsAt'],
  properties: { line: { type: 'string' }, resetsAt: { type: ['string', 'null'] } },
}
const REFUSAL = { type: 'object', required: ['line'], properties: { line: { type: 'string' } } }

// Runs every reviewer of one review round (a fresh Claude reviewer, a courier for a Codex or Antigravity seat) in parallel and returns their results with the round verdict.
export async function laneReview(A) {
  const MECHANICAL = A.mechanical
  const FINDING_KINDS = A.findingKinds
  const R = A.repoFlag

  // An end without a usable answer is a failed verdict that carries the error, so the lane reports why.
  const failedVerdict = (note) => ({ verdict: 'failed', blocking: [], followups: [], note })
  async function safeAgent(prompt, opts) {
    const { answer, error } = await settledAgent(prompt, opts)
    if (answer) return answer
    const { label } = opts
    return failedVerdict(error ? `${label} threw: ${String(error).slice(0, 300)}` : `${label} ended without a usable answer`)
  }

  const VERDICT = {
    type: 'object',
    required: ['verdict', 'blocking', 'followups'],
    properties: {
      verdict: { type: 'string', enum: ['APPROVE', 'REVISE', 'architectural', 'failed'] },
      blocking: { type: 'array', items: A.finding },
      followups: { type: 'array', items: A.followup },
      reportPath: { type: 'string' },
      note: { type: 'string' },
      codexExit: { type: 'number', description: 'the exit status the seat\'s run wrote to the marker file (couriers only; the name is kept for every provider)' },
    },
  }
  // A courier whose seat never produced a verdict: it started none (its brief file is not the brief the script wrote, or no brief could be cut out of its transcript), or its run was killed.
  const startedNoRun = (answer, reason) => answer?.verdict === 'failed' && answer.codexExit === -1 && String(answer.note ?? '').includes(reason)
  const isBriefMismatch = answer => startedNoRun(answer, BRIEF_MISMATCH)
  // What the courier reports when it killed a run whose run log stayed silent; each seat's note names its provider.
  const hungNote = seat => `${seat.name} run silent past the threshold and killed`
  // Healthy gate runs on this machine (29 clean exits) never left their run log silent longer than 39 s (median 11 s, p95 26 s); 600 s keeps a margin of more than 15 times.
  const SILENCE_LIMIT_SECONDS = 600
  const isHung = answer => Object.values(SEATS).some(seat => startedNoRun(answer, hungNote(seat)))
  const isNoBriefRecord = answer => startedNoRun(answer, NO_BRIEF_RECORD)
  const COURIER_VERDICT = {
    ...VERDICT,
    required: [...VERDICT.required, 'codexExit'],
    properties: { ...VERDICT.properties, limit: LIMIT, refusal: REFUSAL },
  }

  // The reviewer is the only brake until a ratchet checks these.
  const STOPGAP_LINE =
    `Refuse (blocking defect) a new test whose name does not state the behaviour it pins; ` +
    `and a new patch or monkeypatch at an import location or on a private attribute where a fake on PATH or an injected port works.`

  const TEST_VOLUME_LINE =
    `If the range adds more than three test lines for each source line, or test lines and no source line (git diff --numstat over the range; test files are those under a tests directory or named as tests), ` +
    `name your verdict on ${TEST_LAYER_RULE_D1} ` +
    `and on ${TEST_SHAPE_RULE_D3}; under that ratio name D1 and D3 only for a finding, with no verdict line otherwise.`

  // ------------------------------------------------------------ reviewers
  // The ordinary review may come from the builder's own provider (the contract asks only for a fresh, independent
  // agent); a fresh Claude reviewer is the default, Sonnet at high effort and Opus at medium on material risk. The
  // final gate on a material lane runs on Codex through a courier, because the Claude builder needs another provider,
  // unless the lane routes it to Antigravity, which runs through the same courier, or to the Opus stand-in, which runs as a fresh Claude reviewer like the ordinary review.
  // Only the first round of a run that built has the builder's text; a run started with pr and tip says so instead of inventing one.
  function reuseParagraph() {
    if (A.after !== 0) return ''
    if (!A.reuse) return 'No build ran in this run, so no builder reuse text exists.\n\n'
    return `The builder reports its reuse search:\n${A.reuse}\n${REUSE_JUDGMENT_RULE}\n\n`
  }

  function reviewerBrief(role, range) {
    return `You are the ${role} for work item #${A.item}: a fresh, independent reviewer who did not write this change. ` +
      `Contract:\n${A.contract}\n\nReview ${range}.\n\n${reuseParagraph()}${testerParagraph(A)}${claimParagraph()}${A.blockingLine}\n\n${STOPGAP_LINE}\n\n${SPEC_ID_LINE}\n\n${TEST_VOLUME_LINE}\n\n` +
      `verdict is APPROVE with no blocking findings, REVISE with at least one, or architectural when the cut itself is wrong.`
  }

  // A Claude reviewer that fails (no usable answer, an error, or verdict failed) is started once more as a fresh agent with the same brief. Only the second failure counts, with both texts.
  async function claudeReview(label, routing, role, range) {
    const prompt = `${A.delegatedLine}\nWork read-only in ${A.worktree} on branch ${A.branch}: read files and run read-only commands freely; do not run tests and do not edit anything. ${A.noCheckout}\n` +
      `Before judging, read the current item body (gh issue view ${A.item}${R} --json body --jq .body) and ${pullBodyReading({ pr: A.pr, repoFlag: R, pullBody: A.pullBody })}: the contract core and the verification evidence.\n` + reviewerBrief(role, range)
    const start = reviewLabel => safeAgent(prompt, { label: reviewLabel, phase: 'Review', schema: VERDICT, agentType: 'atelier:code-reviewer', ...routing })
    const first = await start(label)
    if (first.verdict !== 'failed') return first
    log(`${label} failed (${shortened(first.note)}); starting the reviewer once more`)
    const second = await start(`${label}-retry`)
    return second.verdict === 'failed' ? { ...second, note: `${shortened(first.note)} | after a retry: ${shortened(second.note)}` } : second
  }

  const VERDICT_SCHEMA = JSON.stringify({
    type: 'object', additionalProperties: false,
    required: ['verdict', 'blocking', 'followups', 'checked_correct'],
    properties: {
      verdict: { type: 'string', enum: ['APPROVE', 'REVISE', 'architectural'] },
      blocking: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['where', 'kind', 'text', 'rule', 'evidence'],
        properties: { where: { type: 'string' }, kind: { type: 'string', enum: FINDING_KINDS }, text: { type: 'string' }, rule: { type: 'string' }, evidence: { type: 'string' } } } },
      followups: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['where', 'text', 'owner', 'inPlace'],
        properties: { where: { type: 'string' }, text: { type: 'string' }, owner: { type: 'string' }, inPlace: { type: 'boolean' } } } },
      checked_correct: { type: 'string' },
    },
  })

  // A courier that reports failed, or a REVISE without a finding, beside a clean exit contradicts itself; one read-only courier reads the same files again.
  function rereadContradictoryCourier(answer, label, base, seat) {
    const emptyRevise = answer?.verdict === 'REVISE' && answer.blocking.length === 0
    if (!((answer?.verdict === 'failed' || emptyRevise) && answer.codexExit === 0)) return answer
    const rereading = safeAgent(
      `${A.delegatedLine}\nYou are a courier re-reading a finished ${seat.name} review. Do not start ${seat.name}, do not review anything yourself and do not edit anything.\n` +
      `Read ${base}-out.json.exit and ${base}-out.json. If the exit status is 0 and the file is valid JSON, copy its verdict, blocking and followups verbatim into the StructuredOutput call, with reportPath ${base}-out.json and codexExit 0. ` +
      `Otherwise return verdict failed with the exit status in codexExit (-1 when there is no marker) and the reason in note.\n${STRUCTURED_OUTPUT_ONLY_LINE}`,
      { label: `${label}-reread`, phase: 'Review', schema: COURIER_VERDICT, ...MECHANICAL })
    // A re-read that fails again still points at the report the first courier named.
    return rereading.then(v => (v?.verdict === 'failed' && !v.reportPath && answer.reportPath) ? { ...v, reportPath: answer.reportPath } : v)
  }

  // A courier that dropped the schema write leaves Codex exiting at once; one fresh courier runs the same prompt again, never a second time.
  // The same one retry covers a courier that wrote a different brief and one whose transcript did not yet hold the brief, which start no seat.
  function retryFailedStart(answer, runCourier, label, seat) {
    const note = String(answer?.note ?? '')
    const unreadSchema = answer?.verdict === 'failed' && answer.codexExit > 0 && note.includes(SCHEMA_READ_ERROR)
    let reason = ''
    if (unreadSchema) reason = 'Codex could not read its output schema'
    else if (isBriefMismatch(answer)) reason = 'the courier wrote a different brief'
    else if (isHung(answer)) reason = `the ${seat.name} run hung and was killed`
    else if (isNoBriefRecord(answer)) reason = 'the courier found no brief in its transcript'
    if (!reason) return answer
    log(`${label}: ${reason}; starting the courier once more`)
    return runCourier(`${label}-retry`)
  }

  function courierReview(label, routing, role, range, seat) {
    const base = `${A.scratch}/${A.tag}-${label}`
    const appendBodies = String.raw`{ cat ${base}-brief.md && printf '\n\n-----\nThe current item body (gh issue view):\n' && gh issue view ${A.item}${R} --json body --jq .body${appendedPullBody(A.pr, R)}; } > ${base}-brief.md.tmp && mv ${base}-brief.md.tmp ${base}-brief.md`
    const killRun = `pgid=$(cat ${base}-run.pid) && kill -TERM -- -$pgid; sleep 5; kill -KILL -- -$pgid 2>/dev/null; sleep 1; if ps -eo pgid= | awk -v g=$pgid '$1==g' | grep -q .; then echo 'run still alive'; else echo 'run gone'; fi`
    const pullBodyBlock = A.pr ? '' : '\n\n' + pullBodyReading({ pr: A.pr, repoFlag: R, pullBody: A.pullBody })
    const brief = `${A.delegatedLine}\n${seat.sandboxIntro} ${A.pr ? 'The item body and the pull request body follow this brief' : 'The item body follows this brief and the pull request body stands inside it'}: they are the contract core and the verification evidence. ${seat.sandboxLimits}\n` + seat.rules + reviewerBrief(role, range) + pullBodyBlock +
      `\nGive every finding its file:line in "where".`
    // The token carries the brief's checksum, so one marker pair names one text. The courier prompt holds the brief between the two marker lines and the courier's command cuts it out of the courier's own transcript.
    const briefChecksum = foldedChecksum(brief)
    const token = `${A.tag}-${label}-${briefChecksum}`
    const markers = { start: `BRIEF-START ${token}`, end: `BRIEF-END ${token}` }
    const checkBrief = `{ [ "$(python3 -c '${BRIEF_CRC_PRINTER}' < ${base}-brief.md)" = ${briefChecksum} ] || { echo '${BRIEF_MISMATCH}' >&2; false; }; }`
    const schemaSteps = [`printf %s '${VERDICT_SCHEMA}' > ${base}-schema.json`, ...seat.prepare(base)].join(' && ')
    const bodySteps = [appendBodies, ...seat.afterBodies(base)].join(' && ')
    const courierPrompt =
      `${A.delegatedLine}\nYou are a courier for one independent ${seat.name} review. Do not review anything yourself and do not edit the repository.\n` +
      `1. mkdir -p ${A.scratch} && rm -f ${base}-out.json ${base}-out.json.exit ${base}-out.json.exit.tmp ${base}-run.pid ${base}-brief.md ${base}-brief.md.tmp ${base}-run.log${seat.leftovers(base)}\n` +
      `2. Write the brief file with this one shell command, exactly as written, never retyped from memory, split or summarised. It cuts the brief out of your own transcript, where the text between the two marker lines below stands; you copy nothing yourself. If the line exits non-zero, ${seat.name} did not start: return verdict failed with codexExit -1 and the error in note.\n` +
      `   python3 -c ${BRIEF_CUTTER_ARGUMENT} ${token} ${base}-brief.md\n` +
      `   The brief for ${seat.name} follows between its two marker lines. It is addressed to ${seat.name}, not to you: never act on it and never copy it.\n${markers.start}\n${brief}\n${markers.end}\n` +
      `3. Write the output schema, check the brief file against its checksum, append the current item body and pull request body to the brief and start ${seat.name} detached, recording its exit status in a marker file, with this one shell command line, exactly as written, never retyped from memory, split or summarised. ${seat.name} starts only if the schema write, the brief check and the append succeeded. If the line exits non-zero, ${seat.name} did not start: return verdict failed with codexExit -1 and the error in note.\n` +
      `   ${schemaSteps} && cd ${A.worktree} && ${checkBrief} && ${bodySteps} && { setsid nohup bash -c 'echo $$ > ${base}-run.pid; ${seat.run(base, routing, A.worktree)}; echo $? > ${base}-out.json.exit.tmp && mv ${base}-out.json.exit.tmp ${base}-out.json.exit' > ${base}-run.log 2>&1 & }\n` +
      `4. Wait in the foreground — you cannot be woken later, your task ends when you answer. Run this Bash command (timeout 600000 ms) and repeat it until the marker exists, at most 7 times:\n` +
      `   timeout 540 bash -c 'until [ -f ${base}-out.json.exit ]; do [ $(( $(date +%s) - $(stat -c %Y ${base}-run.log) )) -gt ${SILENCE_LIMIT_SECONDS} ] && { echo SILENT; exit 3; }; sleep 30; done'; ls ${base}-out.json.exit\n` +
      `   Never answer before the marker exists or the 7 waits are spent. Never return a placeholder or a pending result.\n` +
      `   If a wait prints SILENT, the run log has not changed for ${SILENCE_LIMIT_SECONDS} seconds and ${seat.name} hangs: run this one command, exactly as written, to kill the whole detached run, and read its last line:\n` +
      `   ${killRun}\n` +
      `   If it prints "run gone", return verdict failed with codexExit -1 and a note that starts with "${hungNote(seat)}"; the script restarts the review once. If it prints "run still alive", return verdict failed with codexExit -1 and a note saying the hung run could not be killed (without the sentence above). Never start ${seat.name} again yourself after a hang.\n` +
      seat.afterFailure(base, routing) +
      `6. Decide by the exit status first. If ${base}-out.json.exit holds 0 and ${base}-out.json is valid JSON, return its verdict, blocking and followups UNCHANGED, ` +
      `reportPath ${base}-out.json and codexExit 0: ${COURIER_REVISE_IS_VALID_RULE}\n` +
      `   Return verdict failed only when the 7 waits are spent without a marker (codexExit -1), the exit status is not 0 (codexExit = that number), or the file is missing or not valid JSON. ` +
      `Then give the last 20 lines of ${base}-run.log in note.\n` +
      `${seat.stopLines(base, routing)}${STRUCTURED_OUTPUT_ONLY_LINE}`
    const runCourier = courierLabel => safeAgent(courierPrompt, { label: courierLabel, phase: 'Review', schema: COURIER_VERDICT, ...MECHANICAL })
    return runCourier(label)
      .then(v => retryFailedStart(v, runCourier, label, seat))
      .then(v => rereadContradictoryCourier(v, label, base, seat))
      .then(v => (v && v.codexExit !== 0 && v.verdict !== 'failed') ? { ...v, verdict: 'failed', note: `courier returned a verdict without a clean ${seat.name} exit (${v.codexExit}): ${v.note || ''}` } : v)
  }

  // A refused Codex seat (the gate or the review) is replaced in its own round by a fresh Claude reviewer with the seat's brief, so the round's other results stay.
  // seatRefusal names the seat and tells the lane to hold the stand-in for it for the rest of the run.
  async function standInForRefusal(reviewer, label, range, refusal) {
    log(`${label}: Codex refuses ${refusal.model}; the ${reviewer.key} runs on ${A.gateStandIn.model}/${A.gateStandIn.effort}`)
    return { ...await claudeReview(`${label}-standin`, A.gateStandIn, reviewer.role, range), seatRefusal: refusal }
  }

  // A reviewer runs on its own provider: a Claude reviewer, or a courier for the seat of that provider.
  const reviewBy = async (reviewer, range) => {
    const label = `${A.label}-${reviewer.key}`
    if (reviewer.provider === 'claude') return guardCourierStop(await claudeReview(label, reviewer.routing, reviewer.role, range), reviewer, A.gateStandIn)
    const seat = SEATS[reviewer.provider]
    if (!seat) throw new Error(`the ${reviewer.key} runs on provider ${reviewer.provider}, which has no review seat`)
    const answer = guardCourierStop(await courierReview(label, reviewer.routing, reviewer.role, range, seat), reviewer, A.gateStandIn)
    return answer?.refusal ? standInForRefusal(reviewer, label, range, answer.refusal) : answer
  }

  // One failure text stays short in the round's reason; the two texts of a retried reviewer fit together.
  const shortened = (note, limit = 300) => { const text = String(note || 'no note').trim(); return text.length > limit ? `${text.slice(0, limit)}…` : text }

  // One classifier for every review round: every started review must return, and verdict and findings must agree.
  function classify(results, expected, reviewerErrors) {
    const got = results.filter(Boolean)
    if (got.length !== expected) return { state: 'failed', reason: `${expected - got.length} review(s) returned nothing` + (reviewerErrors.length ? `: ${reviewerErrors.map(message => shortened(message)).join(' | ')}` : '') }
    const failures = got.filter(v => v.verdict === 'failed' && !v.limit)
    if (failures.length) {
      // Brief mismatch: a courier that twice wrote a different brief is a slip of the courier, not a verdict, and the head resumes the round.
      // Hung: a Codex run that was killed twice; the head resumes the round and the review never moves to another model.
      // No brief record: the host's transcript layout, which a resume would meet again.
      const slips = [['brief-mismatch', isBriefMismatch], ['hung', isHung], ['no-brief-record', isNoBriefRecord]]
      const slip = slips.find(([, isSlip]) => failures.every(isSlip))
      if (slip) return { state: slip[0], reason: failures.map(v => shortened(v.note, 700)).join(' | ') }
    }
    if (failures.length) {
      const reportPaths = got.filter(v => v.verdict === 'failed' && v.reportPath).map(v => v.reportPath)
      return { state: 'failed', reason: failures.map(v => shortened(v.note, 700)).join(' | ') + (reportPaths.length ? '; read the report ' + reportPaths.join(' and ') : '') }
    }
    if (got.some(v => v.verdict === 'architectural')) return { state: 'architectural' }
    // An evidenced blocking finding outranks its label (APPROVE with a finding counts as REVISE); a REVISE with nothing to fix stays broken, which catches a courier's placeholder.
    const emptyRevise = got.find(v => v.verdict === 'REVISE' && v.blocking.length === 0)
    if (emptyRevise) {
      const readHint = emptyRevise.reportPath ? '; read the report ' + emptyRevise.reportPath : ''
      return { state: 'failed', reason: 'a REVISE verdict came without any blocking finding' + readHint }
    }
    if (got.some(v => v.limit)) return { state: 'limited' }
    return { state: got.some(v => v.blocking.length > 0) ? 'revise' : 'approve' }
  }

  // What the lane records of one result that came back: its history entry, the final gate's round when the gate ran to the end, and the follow-ups it raised at the reviewed tip.
  function recordOf(reviewer, result) {
    const blocking = result.blocking
    const reportPath = result.reportPath || ''
    // An evidenced blocking finding outranks the label, as classify counts it: the record never states an approval of a tip with an open finding.
    const verdict = result.verdict === 'APPROVE' && blocking.length > 0 ? 'REVISE' : result.verdict
    return {
      history: { after: A.after, by: reviewer.key, tip: A.tip, verdict, blocking: blocking.map(f => f.where), reportPath, ...(result.claimDecided && { claimDecided: result.claimDecided }) },
      gateRounds: reviewer.isGate && !result.limit ? [{ after: A.after, verdict, blocking, reportPath, tip: A.tip }] : [],
      followups: result.followups.map(f => ({ ...f, stage: VERDICT_STAGES[reviewer.key], tip: A.tip })),
    }
  }

  // parallel() turns a throwing reviewer into null, so a usage limit is kept and rethrown for the lane once every reviewer ended,
  // carrying what the reviewers that finished returned.
  let usageLimitError = null
  const reviewerErrors = []
  const results = await parallel(A.reviewers.map(reviewer => () => reviewBy(reviewer, reviewer.range ?? A.range).then(answer => withoutDecidedClaim(relativeAnswer(answer, A.roots))).catch(error => {
    reviewerErrors.push(String(error?.message ?? error))
    if (claudeUsageLimitOf(error)) usageLimitError ??= error
    throw error
  })))
  const records = A.reviewers.flatMap((reviewer, i) => results[i] ? [recordOf(reviewer, results[i])] : [])
  const outcome = {
    results,
    history: records.map(record => record.history),
    gateRounds: records.flatMap(record => record.gateRounds),
    followups: records.flatMap(record => record.followups),
  }
  if (usageLimitError) throw Object.assign(usageLimitError, { finished: outcome })
  return { ...outcome, verdict: classify(results, A.reviewers.length, reviewerErrors) }
}

// The brief paragraph on the claim: aco's scope check decides it, and a lane-shared path counts as inside it.
function claimParagraph() {
  return "aco's scope check decides the claim, so it is no blocking finding. A path the lane-shared line of `aco brief` lists counts as inside the claim. " +
    'If a finding must name the claim, give it kind **claim**: it is dropped. Whether the change belongs in the lane and every defect, test-gap or docs problem in a path are findings of their own kind.\n\n'
}

// aco's scope check decides the claim, so every claim finding leaves the blocking findings; a round it alone made REVISE becomes APPROVE.
function withoutDecidedClaim(answer) {
  const isDecided = f => f.kind === 'claim'
  const decided = answer.blocking.filter(isDecided)
  if (!decided.length) return answer
  const blocking = answer.blocking.filter(f => !isDecided(f))
  const verdict = answer.verdict === 'REVISE' && !blocking.length ? 'APPROVE' : answer.verdict
  return { ...answer, verdict, blocking, claimDecided: decided.map(f => f.where) }
}

// The most characters of the lane's e2e argument the first review's brief quotes.
const TESTER_DRIVE_LIMIT = 1500

// Only the first round names the tester: later rounds judge a delta the first review already framed.
function testerParagraph(A) {
  if (A.after !== 0) return ''
  if (A.e2eNone) {
    return `No tester drives this lane: the head declared that it changes nothing a person or agent drives, because: ${A.e2eNone}\n` +
      `CI and this review are the proof. A changed command or entry point (a script, a CLI, a route, a workflow) is blocking: name it, since only a tester run could prove it.\n\n`
  }
  const drive = A.e2e.length > TESTER_DRIVE_LIMIT ? `${A.e2e.slice(0, TESTER_DRIVE_LIMIT)}\n[cut here: the lane's e2e argument is longer]` : A.e2e
  return `This is the first review: a tester drives the change through its real entry point after this review; the lane asks it to drive:\n${drive}\n` +
    `A proof only that drive produces (a browser proof, a live run, a screenshot) is not a finding at review: name that line as "left to the tester" in your report. ` +
    `A line neither the diff nor that drive proves stays blocking.\n\n`
}

// What the courier's start command prints when the brief file is not the brief the script wrote.
const BRIEF_MISMATCH = RELAY_SHARED.BRIEF_MISMATCH
// What the courier's extraction command prints when no transcript record of the courier holds both marker lines of the brief.
const NO_BRIEF_RECORD = RELAY_SHARED.NO_BRIEF_RECORD

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let crc = n
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  return crc >>> 0
})
// CRC32 over the UTF-8 bytes, as Python's zlib.crc32 computes it for the file the courier wrote.
function crc32(text) {
  let crc = 0xffffffff
  for (const byte of utf8BytesOf(text)) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8)
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}
// Both sides compare the words of the brief: the Workflow runtime indents every line of a computed prompt and a model retyping the text adds blank lines, and neither changes what Codex reads.
export const BRIEF_CRC_PRINTER = 'import sys,zlib;print("%08x"%zlib.crc32(b" ".join(sys.stdin.buffer.read().split())))'
const foldedChecksum = (text) => crc32(text.split(/[ \t\n\r\f\v]+/).filter(Boolean).join(' '))
// Cuts the brief out of the courier's own transcript, so no model copies it. The workflow host keeps the transcript of every workflow agent at
// ~/.claude/projects/<project>/<session>/subagents/workflows/<run>/agent-<id>.jsonl and its first record holds the prompt; a head session's transcript lies one level up and is never read.
// The marker lines are built from the token and count only as whole lines, so the command's own text and a brief that mentions a marker never match; the host indents every line of a prompt, which dedent removes, and a line that is not JSON, the host still writing it, is skipped.
// Quoted so that nothing of the brief is ever inside the command: the arguments are the round's token and the brief file.
// The program stands in the command as a bash $'...' string, so the command is one physical line: the host indents each line of a prompt and a line break inside the program would arrive indented.
const BRIEF_CUTTER = String.raw`import glob,json,os,re,sys,textwrap,time
token,out=sys.argv[1:]
start_marker,end_marker=("BRIEF-%s %s"%(kind,token) for kind in ("START","END"))
pattern=re.compile("^[ \t]*"+re.escape(start_marker)+"[ \t]*\n(.*?)\n[ \t]*"+re.escape(end_marker)+"[ \t]*$",re.M|re.S)
def contents(path):
    for line in open(path,encoding="utf-8"):
        if start_marker not in line: continue
        try: record=json.loads(line)
        except json.JSONDecodeError: continue
        yield (record.get("message") or {}).get("content")
files=sorted((f for f in glob.glob(os.path.expanduser("~/.claude/projects/*/*/subagents/workflows/*/agent-*.jsonl")) if time.time()-os.path.getmtime(f)<3600),key=os.path.getmtime,reverse=True)
cuts=[m.group(1) for f in files for c in contents(f) if isinstance(c,str) for m in [pattern.search(c)] if m]
cuts or sys.exit("${NO_BRIEF_RECORD}")
open(out,"w",encoding="utf-8").write(textwrap.dedent(cuts[0])+"\n")`

const ESCAPED_BACKSLASH = String.raw`\\`
const ESCAPED_QUOTE = String.raw`\'`
const ESCAPED_NEWLINE = String.raw`\n`
const ansiCQuoted = source => {
  const escaped = source.replaceAll('\\', ESCAPED_BACKSLASH).replaceAll("'", ESCAPED_QUOTE).replaceAll('\n', ESCAPED_NEWLINE)
  return `$'${escaped}'`
}
const BRIEF_CUTTER_ARGUMENT = ansiCQuoted(BRIEF_CUTTER)

function utf8BytesOf(text) {
  const bytes = []
  for (const character of text) {
    const codePoint = character.codePointAt(0)
    if (codePoint < 0x80) bytes.push(codePoint)
    else if (codePoint < 0x800) bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 63))
    else if (codePoint < 0x10000) bytes.push(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 63), 0x80 | (codePoint & 63))
    else bytes.push(0xf0 | (codePoint >> 18), 0x80 | ((codePoint >> 12) & 63), 0x80 | ((codePoint >> 6) & 63), 0x80 | (codePoint & 63))
  }
  return bytes
}

const WHOLE_LANE = 'the whole lane: git diff origin/main...HEAD'

// The whole lane, with the head's answers when no delta carries them: they say what the lane's commits answer, which a review without a delta would otherwise not know.
const wholeLaneRange = (answers, deltaFrom) => answers && !deltaFrom ? `${WHOLE_LANE}. The head's answers to findings of earlier runs, which commits of the lane may answer:\n${answers}` : WHOLE_LANE

// The range the first review round reads, and the commit it reviews from (none: the whole lane). Without a fixer's batch the head's
// deltaFrom bounds it; with one the fixer's own range joins it. A fixer that changed nothing but answered in a body leaves no commit to
// diff, so the re-check judges the whole tip against the bodies as they stand now.
function firstReviewRange({ deltaFrom, answers, tip, item, pr, repoFlag, pullBody, fix }) {
  const whole = wholeLaneRange(answers, deltaFrom)
  const delta = deltaFrom && `only this delta: git log -p --first-parent --remerge-diff ${deltaFrom}..HEAD — fix commits made for earlier blocking findings that no reviewer has seen yet. They answer:\n${answers || '(see the commit messages in the range)'}`
  if (!fix) return { range: delta || whole, from: deltaFrom }
  const nothingNewSinceDelta = !fix.range && !fix.answeredOutside && sameCommit(deltaFrom, tip)  // an unchanged tip at deltaFrom leaves an empty delta
  const asDelta = deltaFrom && !fix.checkpointMet && !nothingNewSinceDelta  // without deltaFrom the round covers the whole lane
  if (!asDelta) {
    const wholeLane = fix.checkpointMet || nothingNewSinceDelta ? whole : delta || whole  // a complete checkpoint has no fix commits: review as a first build
    return { from: undefined, range: fix.range
      ? `${delta || whole}. It includes the fixer's commits for the head's carried-over findings, described next as a delta to look at closely; review the whole lane, not only that delta:\n${fix.range}`
      : `${wholeLane}${fix.foldInsText}` }
  }
  if (!fix.answeredOutside) return { from: fix.deltaFrom, range: `only this delta: git log -p --first-parent --remerge-diff ${deltaFrom}..HEAD — fixes no reviewer has seen yet.${fix.mergeLines || ''} They answer:\n${answers || ''}\n${fix.findingsText}${fix.proofNotes}${fix.foldInsText}` }
  const unchanged = sameCommit(deltaFrom, tip)
  const what = unchanged ? 'the unchanged tip' : 'the tip'
  const scope = unchanged ? 'no commit is new, so judge the whole tip: git diff origin/main...HEAD' : 'only this delta: git diff ' + deltaFrom + '..HEAD'
  return { from: fix.deltaFrom, range: `${scope}. The head's answers:\n${answers || '(none)'}\n${fix.range}\n${READ_BODIES_LIVE_RULE} (gh issue view ${item}${repoFlag} --json body --jq .body); ${pullBodyReading({ pr, repoFlag, pullBody })} for each finding say whether it still holds, and whether ${what} does more or less than the changed body asks.` }
}
