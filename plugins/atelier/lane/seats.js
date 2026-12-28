import { REVIEWER_RULES } from './baked.js'
import { printerCall } from './relay.js'

// The phrase Codex prints when the account is out of usage (typographic apostrophe in "You’ve", so the match starts after it).
const USAGE_LIMIT = 'hit your usage limit'
// The line Codex prints, as its last line, when the account does not serve the routed model.
const refusalStart = model => `ERROR: The '${model}' model is not supported`

// A limit or a refusal counts only as the reason of a failed Codex run that exited above 0; a refusal only for a lane that names a stand-in for it (the gate and the review seat alike);
// anywhere else it is a courier's mistake and dropped. Only the refusal line's start is checked: the courier read the last line, as it did for the limit.
export function guardCourierStop(answer, reviewer, gateStandIn) {
  if (!answer?.limit && !answer?.refusal) return answer
  const { limit, refusal, ...rest } = answer
  const failedCodexRun = reviewer.provider === 'codex' && answer.verdict === 'failed' && answer.codexExit > 0
  if (failedCodexRun && typeof limit?.line === 'string' && limit.line.includes(USAGE_LIMIT)) {
    return { ...rest, limit: { role: reviewer.key, model: reviewer.routing.model, line: limit.line, resetsAt: limit.resetsAt ?? null } }
  }
  const refused = failedCodexRun && gateStandIn && typeof refusal?.line === 'string' && refusal.line.startsWith(refusalStart(reviewer.routing.model))
  return refused ? { ...rest, refusal: { seat: reviewer.key, model: reviewer.routing.model, line: refusal.line } } : rest
}

// The Antigravity run's session settings (the providers skill's read-only reviewer): no MCP tool and no URL read.
const AGY_SETTINGS = JSON.stringify({ permissions: { allow: [], deny: ['read_url(*)', 'mcp(*)'] } })
// agy takes the brief as one argument, which the kernel limits to 128 KiB (one byte for the terminator).
const AGY_ARGUMENT_LIMIT = 131072
// The diff of the whole lane and its numstat for a seat that runs no git, as the one file of a directory the seat is given: a delta round gets it too, its range text names what to look at closely.
// agy cuts a long prompt without failing, so the diff never travels in the brief.
const diffDirectoryOf = base => `${base}-diff`
const diffFileOf = base => `${diffDirectoryOf(base)}/lane.diff`
// The commands run in the worktree outside the seat's sandbox; the brief gets the file's path and line count, and the start line fails when it would still pass the argument limit.
const diffAsFile = base => {
  const file = diffFileOf(base)
  return [
    `mkdir -p ${diffDirectoryOf(base)}`,
    `{ git diff --numstat origin/main...HEAD && git diff origin/main...HEAD; } > ${file}`,
    String.raw`printf '\n\n-----\nThe diff of the whole lane is in the file %s, %s lines: the output of git diff --numstat origin/main...HEAD, then of git diff origin/main...HEAD. Read it whole with your file tool, in as many ranges as it needs, before judging; the range text above names the part to judge closely.\n' ` +
      `${file} "$(wc -l < ${file})" >> ${base}-brief.md`,
    `{ [ "$(wc -c < ${base}-brief.md)" -lt ${AGY_ARGUMENT_LIMIT} ] || { echo 'the brief passes the 128 KiB argument limit of agy' >&2; false; }; }`,
  ]
}

// The CLI detail of each provider's review seat, one row each, that the shared courier fills in: its name, what the brief says of its sandbox, the files it leaves, the command lines of the courier's start, what the courier does when it fails.
// A seat's run ends by writing its exit status to the marker, and a clean run leaves its verdict as valid JSON in ${base}-out.json.
export const SEATS = {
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
      `4. If ${base}-run.log says the model is at capacity, wait 5 minutes and start again from step 1, once, with the same model. Never switch models: a gate stays on its model. Never retry a usage limit (step 5).\n`,
    stopLines: (base, routing) =>
      `   When the exit status is above 0, also run: grep -v '^[[:space:]]*$' ${base}-run.log | tail -n 1\n` +
      `   Only that last non-empty line counts, because the log echoes the brief. If it contains "${USAGE_LIMIT}", Codex is out of usage: add limit to the answer, with line that line verbatim and resetsAt the text after "try again at" (any case) to the end of the line without a final period, or null when the line has none. Never wait for the reset and never retry a limit.\n` +
      `   If that last non-empty line instead starts with "${refusalStart(routing.model)}", Codex refuses the model: add refusal to the answer, with line that line verbatim. Never retry a refusal.\n`,
  },
  // The command of the providers skill's Antigravity reviewer (read-only): a write is stopped by the bind, a seat's usage limit and refusal shapes are unobserved, so a failed run is only failed.
  antigravity: {
    name: 'Antigravity',
    sandboxIntro: 'Read-only sandbox: read the files of the worktree with your file tools and do not run tests; a tool call that needs a permission no rule grants is denied and ends your run, so run no shell command, git included: the whole lane\'s diff is in the file the end of this brief names, and the range below names the part to judge closely.',
    sandboxLimits: 'The filesystem is read-only and you must use no network; report a check you cannot make as not verified, never as a blocking finding.',
    rules: `The rules you apply, from the code-reviewer agent:\n${REVIEWER_RULES}\n\n`,
    leftovers: base => ` ${base}-envelope.json ${base}-settings.json ${diffFileOf(base)}`,
    prepare: base => [`printf %s '${AGY_SETTINGS}' > ${base}-settings.json`],
    afterBodies: diffAsFile,
    run: (base, routing, worktree) => {
      const envelope = `${base}-envelope.json`
      const judge = printerCall(worktree, 'judge', envelope, `${base}-out.json`, `${base}-schema.json`, 'judge')
      return `bwrap --ro-bind / / --dev-bind /dev /dev --bind "$HOME/.gemini" "$HOME/.gemini" agy -p "$(cat ${base}-brief.md)" --model ${routing.model}-${routing.effort} --mode plan --sandbox --add-dir ${diffDirectoryOf(base)} --settings ${base}-settings.json --output-format json --json-schema ${base}-schema.json > ${envelope} && ${judge}`
    },
    afterFailure: () => `4. Never start the seat again yourself after a failed run and never switch models: a gate stays on its model.\n`,
    stopLines: () => '',
  },
}

// What the courier reports when it killed a run whose run log stayed silent; each seat's note names its provider.
export const hungNote = seat => `${seat.name} run silent past the threshold and killed`
