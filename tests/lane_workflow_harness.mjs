// Drives the atelier lane workflow script with a stub agent runner; shared by the lane workflow tests.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { routingTables } from '../plugins/atelier/lane/choice.js'
import { blobId } from '../scripts/build_lane.mjs'
import { fakeFile, installFake, installFakePrograms, loggedLines, printerEnvironment } from './lane_workflow_fakes.mjs'

export { installFake, loggedLines }
export { FAKE_GH, FAKE_QUALITY, FAKE_ACO, acoAnswer, MERGE_SHA, OPENED_PULL, STORED_DIGEST, doorEnvironment, storedOwnRun, storedEarlierRun, storedGateRun } from './lane_workflow_fakes.mjs'

// The generated bundle is the one script the Workflow runtime evaluates.
const LANE_BUNDLE = new URL('../plugins/atelier/workflows/lane.js', import.meta.url)
// `export ` becomes spaces, so the source keeps every character's offset.
export const laneSource = () => fs.readFileSync(LANE_BUNDLE, 'utf8').replace(/^export const meta/m, `${' '.repeat('export '.length)}const meta`)
// Puts the statements right behind the declaration in the bundle source.
const insertedAfter = (source, declaration, statements, missing) => {
  if (!source.includes(declaration)) throw new Error(missing)
  return source.replace(declaration, `${declaration}\n${statements}\n`)
}
// Makes the named part of the bundle (laneBuild, laneCi, laneRelay, laneReview, laneTest) run the given statements first, so a test can break one part.
export const partReplaced = (part, statements) => (source) => insertedAfter(source, `async function ${part}(A) {`, statements, `the bundle has no part ${part}`)
// Adds to every lane result a `probe` field holding the named values of one part, which the part's scope hides from the rest of the script.
export const resultProbed = (part, names) => ({
  transform: (source) => {
    const scope = source.indexOf(`\nconst ${part}_js = (() => {\n`)
    const exports = source.indexOf('\nreturn { ', scope)
    if (scope < 0 || exports < 0) throw new Error(`the bundle has no scope of ${part}.js`)
    const probed = `${source.slice(0, exports)}\nreturn { probed: { ${names.join(', ')} }, ${source.slice(exports + '\nreturn { '.length)}`
    return insertedAfter(probed, 'const resultInOrder = (result) => {', `  result.probe = ${part}_js.probed`, 'the bundle has no resultInOrder')
  },
})

// The marker lines and the brief between them in a Codex courier prompt.
export const courierBriefOf = (prompt) => {
  const [, start, brief, end] = prompt.match(/^(BRIEF-START \S+)\n([\s\S]*)\n(BRIEF-END \S+)\n3\. /m)
  return { start, brief, end }
}

// The transcript of a courier under a home of its own: the printer's cut step reads the courier's brief out of the prompt it holds.
export const writeCourierTranscript = (home, prompt, courier = 'courier') => {
  const transcript = path.join(home, `.claude/projects/p/s/subagents/workflows/w/agent-${courier}.jsonl`)
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  fs.writeFileSync(transcript, `${JSON.stringify({ message: { content: prompt } })}\n`)
}

const rewrittenLine = (change, signedCrc) => (line) => {
  const [, crc, payload] = /^\{"crc":"(\w+)","v":(.*)\}$/.exec(line)
  const changed = JSON.stringify(change(JSON.parse(payload)))
  return `{"crc":"${signedCrc(crc, changed)}","v":${changed}}`
}
// A relay line as one run of a copying agent edits it: the payload changes and the printed CRC stays.
export const copiedWith = (change) => rewrittenLine(change, (crc) => crc)
// A relay line with a changed payload under a CRC of its own, as if the printer had printed those values.
export const signedWith = (change) => rewrittenLine(change, (_, changed) => zlib.crc32(changed).toString(16).padStart(8, '0'))
// The payload of a relay line as a tidying copier leaves it: every entry that holds a falsy leaf (null, false, 0, an empty text or an empty list) is gone, in nested objects too.
const isEmptyEntry = ([, value]) => !value || (Array.isArray(value) && value.length === 0)
export const withoutEmptyEntries = (values) => Object.fromEntries(Object.entries(values)
  .filter(entry => !isEmptyEntry(entry))
  .map(([key, value]) => [key, value && typeof value === 'object' && !Array.isArray(value) ? withoutEmptyEntries(value) : value]))
export const withoutEmpty = copiedWith(withoutEmptyEntries)
// A relay command line whose arguments a harness rewrites on purpose (the scratch directory of a courier, the nonce a scenario prints), signed again with the CRC32 of the new arguments: only a scenario's typedCommand leaves its line unsigned.
const SHELL_WORD = /'(?:[^']|'\\'')*'|[^\s']+/g
const LAUNCHER_CALL = /atelier_relay\.py [0-9a-f]{40}/g
// The values the shell hands the program for these words: single-quoted ones and bare ones.
const shellValues = (words) => words.map(word => word.startsWith("'") ? word.slice(1, -1).replaceAll("'\\''", "'") : word)
const resignedCall = (call) => {
  const [, command, tail] = /^(.*atelier_relay\.py [0-9a-f]{40} )(.*)$/s.exec(call)
  const words = tail.match(SHELL_WORD)
  const values = shellValues(words.slice(0, -1))
  return `${command}${words.slice(0, -1).join(' ')} ${zlib.crc32(values.join('\0')).toString(16).padStart(8, '0')}`
}
// A line may chain launcher calls (a courier's brief cut, then its step), each under a CRC of its own.
export const resigned = (line) => line.split(' && ').map(resignedCall).join(' && ')
// A courier's line with a test's scratch directory in place of the lane's: in every call, or in the brief cut alone where the calls after it read no file.
const inTestScratch = (line, laneScratch, scratch, cutOnly) => {
  const moved = (calls) => resigned(calls.replaceAll(`'${laneScratch}'`, `'${scratch}'`).replaceAll(`'${laneScratch}/`, `'${scratch}/`))
  const [cut, ...rest] = line.split(' && ')
  return cutOnly ? [moved(cut), ...rest].join(' && ') : moved(line)
}

// The relay command runs the plugin's launcher, which finds the printer by its git blob id in the launcher's own plugin root. A test runs the real launcher in a temporary root of its own, whose printer.py is a transformed copy of
// the real one: the lane's worktree is absent in a test and the printer's sleeps would hold the run, so the copy skips both (a line-keeping edit, so a coverage run still attributes to the true lines), and a test may change the copy further
// (printerTransform, as withConstants does). The copy has another blob id, so the command names that one.
const LAUNCHER_FILE = new URL('../plugins/atelier/bin/atelier_relay.py', import.meta.url)
const PRINTER_FILE = new URL('../plugins/atelier/lane/printer.py', import.meta.url)
const PRINTER_SEAMS = [['existing_directory(worktree)', "'.'"], ['time.sleep(slept)', '0'], ['time.sleep(LAND_POLL_INTERVAL_SECONDS)', 'time.sleep(0.01)']]
const seamed = (printer) => PRINTER_SEAMS.reduce((text, [from, to]) => {
  if (!text.includes(from)) throw new Error(`printer.py no longer holds ${from}, so the harness cannot skip it`)
  return text.replace(from, to)
}, printer)
// The launcher also searches its root's sibling directories for a printer, so the roots of one test process share a parent of their own: no root another process left behind is ever a sibling.
const printerRoots = new Map()
let printerRootsParent
process.on('exit', () => printerRootsParent && fs.rmSync(printerRootsParent, { recursive: true, force: true }))
const printerRootOf = (printerTransform) => {
  const printer = printerTransform(seamed(fs.readFileSync(PRINTER_FILE, 'utf8')))
  if (!printerRoots.has(printer)) {
    printerRootsParent ??= fs.mkdtempSync(path.join(os.tmpdir(), 'lane-printers-'))
    const directory = fs.mkdtempSync(path.join(printerRootsParent, 'lane-printer-'))
    fs.mkdirSync(path.join(directory, 'bin'))
    fs.mkdirSync(path.join(directory, 'lane'))
    fs.copyFileSync(LAUNCHER_FILE, path.join(directory, 'bin', 'atelier_relay.py'))
    fs.writeFileSync(path.join(directory, 'lane', 'printer.py'), printer)
    printerRoots.set(printer, { directory, blob: blobId(Buffer.from(printer)) })
  }
  return printerRoots.get(printer)
}
// The relay command line of a lane step as an agent runs it with the plugin's bin directory on its PATH: the real launcher finds the real printer by its blob id and runs its commands in the real worktree, which a test that holds a real repository wants.
export const realRelayCommandOf = (line) => line.replace('atelier_relay.py', fileURLToPath(LAUNCHER_FILE))
// The relay command line of a lane step as it runs against the temporary root.
export const relayCommandOf = (line, printerTransform = (text) => text) => {
  const { directory, blob } = printerRootOf(printerTransform)
  assert.ok(line.match(LAUNCHER_CALL), 'the command line calls the launcher')
  return line.replace(LAUNCHER_CALL, `python3 ${directory}/bin/atelier_relay.py ${blob}`)
}

// A CI run that measures coverage (COVERAGE_RCFILE) measures every launcher call of the temporary root: the printer server's children in the server, and a line that runs as a process of its own under `coverage run`, which writes one data file per call.
const TEMPORARY_LAUNCHER = /python3 (?=\S*\/lane-printer-[^/\s]+\/bin\/atelier_relay\.py [0-9a-f]{40} )/g
// Every launcher call of the line: a chained line's later step is measured too.
export const underCoverage = (line) => process.env.COVERAGE_RCFILE ? line.replace(TEMPORARY_LAUNCHER, 'python3 -m coverage run --parallel-mode ') : line

// A line of launcher calls on the temporary roots, each with only quoted and bare words up to its CRC and chained by `&&`, means the same to the shell and to the printer server. Every other line (a pipe, a redirection, an expansion, the real launcher) runs as a process of its own.
const PLAIN_ARGUMENTS = /^(?:(?:'(?:[^']|'\\'')*'|[\w.-]+) )+[0-9a-f]{8}$/
const servedCall = (call) => {
  for (const { directory, blob } of printerRoots.values()) {
    const launched = `python3 ${directory}/bin/atelier_relay.py ${blob} `
    const words = call.slice(launched.length)
    if (call.startsWith(launched) && PLAIN_ARGUMENTS.test(words)) return [`${directory}/lane/printer.py`, shellValues(words.match(SHELL_WORD))]
  }
  return null
}
// Python and coverage.py read their settings when they start, so a forked child has the server's: a call that sets others runs as a process of its own.
const startSettings = (env) => JSON.stringify(Object.entries(env).filter(([name]) => /^(PYTHON|COVERAGE_)/.test(name)).sort())
const servedCalls = (line, env) => {
  const calls = line.split(' && ').map(servedCall)
  return calls.includes(null) || startSettings(env) !== startSettings(process.env) ? null : calls
}

// The printer server of this test process (lane_printer_server.py), started at the first call it serves. Its answers are read synchronously through two named pipes, so a run's agents keep their order, and it ends with this process, whose exit closes its input.
const PRINTER_SERVER = fileURLToPath(new URL('./lane_printer_server.py', import.meta.url))
let printerServer
const startPrinterServer = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-server-'))
  try {
    const [requests, answers] = ['requests', 'answers'].map(name => path.join(directory, name))
    assert.equal(spawnSync('mkfifo', [requests, answers]).status, 0, 'mkfifo made no pipes for the printer server')
    // The shell opens both pipes before it runs the server, so a server that fails to start ends the first read instead of leaving it waiting.
    const shell = spawn('sh', ['-c', 'exec python3 "$0" <"$1" >"$2"', PRINTER_SERVER, requests, answers], { stdio: ['ignore', 'ignore', 'inherit'] })
    assert.ok(shell.pid, 'the printer server did not start')
    shell.unref()
    return { requests: fs.openSync(requests, 'w'), answers: fs.openSync(answers, 'r') }
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
}
const askPrinterServer = (calls, cwd, env) => {
  printerServer ??= startPrinterServer()
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined).map(([name, value]) => [name, String(value)]))
  try {
    fs.writeFileSync(printerServer.requests, `${JSON.stringify({ calls, cwd, env: given })}\n`)
  } catch (error) {
    // A server that is gone takes no request; the read below ends at once and says so.
    if (error.code !== 'EPIPE') throw error
  }
  const chunks = []
  const buffer = Buffer.alloc(65536)
  do {
    const length = fs.readSync(printerServer.answers, buffer)
    if (!length) throw new Error('the printer server ended')
    chunks.push(Buffer.from(buffer.subarray(0, length)))
  } while (!chunks.at(-1).includes('\n'))
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
// A lane catches what its agents throw, so the server's failure is kept for runLane to reject with.
let printerServerFailure
const answeredByServer = (calls, cwd, env) => {
  try {
    return askPrinterServer(calls, cwd, env)
  } catch (error) {
    printerServerFailure = error
    throw error
  }
}
const editedBy = (scenario, printed) => scenario.edit ? scenario.edit(printed) : printed

// Runs a command line the way the agent does and returns what it printed (its error output when it printed nothing).
export const runCommandLine = (line, { cwd, env, shell = 'sh' }) => {
  const calls = servedCalls(line, env)
  const ran = calls ? answeredByServer(calls, cwd, env) : spawnSync(shell, ['-c', underCoverage(line)], { cwd, env, encoding: 'utf8' })
  return (ran.stdout || ran.stderr).trim()
}

// The printer line a scenario's typedCommand rewrites; a reread keeps the line unless the scenario types it always.
const typedLine = (scenario, reread, line) => scenario.typedCommand && (!reread || scenario.typedAlways) ? scenario.typedCommand(line) : line

// The keys of a run that a resume replaces as a whole (lane.md, Awaiting-head results).
const RUN_FORM_KEYS = ['build', 'pr', 'tip', 'deltaFrom', 'answers', 'fixFirst', 'foldIn', 'land']

// The lane's own start refuses an input no run can start from before its first agent, so a start that reaches an agent has passed every input check.
async function startsFrom(source, args) {
  let reachedAgent
  const reached = new Promise(resolve => { reachedAgent = resolve })
  const stalled = () => { reachedAgent('started'); return new Promise(() => {}) }
  const run = compileLane(source)(args, stalled, async () => [], async () => [], () => {}, () => {})
  return Promise.race([reached, run])
}

// Every awaiting-head result names how the lane goes on: a resume that replaces the run's own run-form arguments and passes the lane's input checks, or a noResume sentence.
// A resume with neither a build nor a tip belongs to a blocked fixer's continue line, which names the branch's current head as tip.
async function assertNamesHowToGoOn(source, args, result, branchHead) {
  if (result?.status !== 'awaiting-head') return
  const named = ['resume', 'noResume'].filter(key => result[key] !== undefined)
  assert.equal(named.length, 1, `an awaiting-head result at ${result.stage} holds exactly one of resume and noResume, not [${named}]: ${result.reason}`)
  if (named[0] === 'noResume') return assert.match(result.noResume, /\S/)
  const { resume } = result
  assert.deepEqual(Object.keys(resume).filter(key => !RUN_FORM_KEYS.includes(key)), [], 'resume holds only the run-form keys')
  const blockedFixer = !resume.build && !resume.tip
  if (blockedFixer) assert.ok(result.requiredHeadActions.some(action => /current head as tip/.test(action)), 'a resume without a tip names the current head as tip in the actions')
  const kept = Object.fromEntries(Object.entries(args).filter(([key]) => !RUN_FORM_KEYS.includes(key)))
  const started = await startsFrom(source, { ...kept, ...resume, ...(blockedFixer && { tip: branchHead }) })
  assert.equal(started, 'started', `the resume of the awaiting-head result at ${result.stage} is refused at input: ${started?.reason}`)
}

// A fresh context holds only the ECMAScript built-ins, so a script naming a Node or web global fails with a ReferenceError as in the Workflow runtime.
// A run whose source has the bundle's exact length is named after its file, and the wrapper opening takes the place of the bundle's header comment line,
// so every character keeps its offset and line and the coverage run attributes branches to the true lines of the bundle;
// node merges coverage per file URL by character offset, so a run of another length stays unnamed.
export const keepsBundleLength = (body) => body.length === laneSource().length
const WRAPPER_OPENING = '(async function (args, agent, parallel, pipeline, phase, log) {'
const wrapped = (body) => {
  const headerEnd = body.indexOf('\n')
  if (!body.startsWith('//') || headerEnd < WRAPPER_OPENING.length) throw new Error('the bundle has no line-1 // header comment long enough to hold the wrapper opening')
  return `${WRAPPER_OPENING.padEnd(headerEnd)}${body.slice(headerEnd)}\n})`
}
const compileLane = (body) => new vm.Script(wrapped(body), keepsBundleLength(body) ? { filename: fileURLToPath(LANE_BUNDLE) } : {}).runInContext(vm.createContext({}))

// A tester answer that leaves testedTip out names the tip its brief gave it, as a tester that measured its tree does; an explicit value, an empty one included, stays. A function answer may resolve later.
const namingItsTip = (label, prompt, answer) => {
  const named = (given) => given && typeof given === 'object' && !('testedTip' in given) ? { ...given, testedTip: /lane tip ([0-9a-f]{7,40})/.exec(prompt)?.[1] } : given
  return label.startsWith('e2e-') ? Promise.resolve(answer).then(named) : answer
}

// A -reread agent is the printer-only second read of a relay line.
const REREAD = '-reread'
const LIMIT_PROBE = 'limit-probe-'
const isFixer = (label) => label.startsWith('fix-')
const isRereadLabel = (label) => label.endsWith(REREAD)
// A rate-limit wait agent answers with the scenario of the relay agent it waits for.
const baseLabel = (label) => (isRereadLabel(label) ? label.slice(0, -REREAD.length) : label).replace(/-wait-\d+$/, '')
const isRelayed = (label) => /^(branch|begin|add|recording-|untree-|sync|scope-|ci-read-|fix-|checkpoint-|patch-|open|land|aftermath)/.test(baseLabel(label))
const defaultAnswerFor = (label) => {
  if (label.startsWith(LIMIT_PROBE)) return 'ok'
  return isRelayed(label) && !isFixer(label) ? {} : null
}

// The keys of a relayed answer that steer the fake programs or the printed line; the rest is the agent's own report.
const STEERING_KEYS = new Set([
  'installed_build', 'item_title', 'item_body', 'item_code', 'item_error',
  'open_pulls', 'list_code', 'list_error', 'create_code', 'create_error', 'created_pull', 'create_suffix',
  'patch_code', 'patch_error', 'check_error', 'check_output',
  'pr_head', 'checks', 'required', 'base_runs', 'changed_files', 'changed_code', 'changed_error',
  'head_runs', 'runlist_code', 'runlist_error',
  'head', 'parents', 'head_code', 'branch_code', 'toplevel', 'common_dir', 'main_code', 'touched_paths', 'touched_surfaces',
  'nonce', 'edit', 'typedCommand', 'typedAlways', 'printerMode', 'printed',
  'push_error', 'network_error', 'network_fails', 'remote_tip', 'brief_error', 'claim',
  'rate_exhausted_calls', 'rate_open_rounds', 'rate_reset_in', 'rate_error', 'rate_graphql_refused', 'rate_retry_after',
])
const reportOf = (answer) => Object.fromEntries(Object.entries(answer).filter(([key]) => !STEERING_KEYS.has(key)))

// The state of one lane run: what runLane was given, and what the agents and the fake programs leave behind while the script runs.
// The branch carries the newest tip a builder, fixer or sync returned. A scope, sync or fixer answer says what the fake
// git and aco print (scope: push_error, remote_tip, brief_error, claim; sync and fixer: head, parents, head_code,
// main_code; a fixer's answer also holds its own report, which is returned with the printed line) and how the agent mishandled the printed line (nonce, edit, printed, printerMode: the printer mode it ran instead); the line itself always comes from
// running the real printer the prompt carries. Without answers a sync leaves an up-to-date lane as it is.
const laneRunOf = (args, answers, options) => ({
  args,
  answers,
  options,
  source: (options.transform ?? ((text) => text))(laneSource()),
  newestTip: args?.tip,
  killed: false,
  launchedAgents: [],
  launchedPrompts: [],
  agentCalls: {},
  writtenRecords: [],
  // The seconds each rate-limit wait printed as slept (undefined when it printed none, the printer leaving off a default); the printer's own sleep is skipped, so no test waits on the wall clock.
  rateLimitSleeps: [],
  // The home of each courier relay's transcripts, by its base label.
  recordHomes: {},
  // The directory of the fake programs, made when the first one is needed.
  fakeBin: undefined,
})
const fakeCommands = (laneRun) => (laneRun.fakeBin ??= installFakePrograms())

const environmentOf = (laneRun, scenario, line) => printerEnvironment(scenario, {
  fakeBin: fakeCommands(laneRun),
  source: laneRun.source,
  line,
  newestTip: laneRun.newestTip,
  branch: laneRun.args.branch,
  writtenRecords: laneRun.writtenRecords,
})

// The command of a courier relay (the add's, the pull request body's) as the agent runs it: its brief is cut out of a transcript of the courier (in a home it shares with its reread, as the runtime keeps both transcripts) into the scratch directory (a temporary one in place of the lane's), and a lane record it wrote is kept for the test.
const courierPrinted = (laneRun, label, prompt, line, scenario) => {
  const env = environmentOf(laneRun, scenario, line)
  const directory = fs.mkdtempSync(path.join(fakeCommands(laneRun), 'record-'))
  const home = (laneRun.recordHomes[baseLabel(label)] ??= path.join(directory, 'home'))
  writeCourierTranscript(home, prompt, isRereadLabel(label) ? 'courier-reread' : 'courier')
  const scratch = path.join(directory, 'scratch')
  const moved = inTestScratch(line, laneRun.args.scratch, scratch, baseLabel(label) === 'add')
  const command = relayCommandOf(typedLine(scenario, isRereadLabel(label), moved), laneRun.options.printerTransform)
  const typed = scenario.record_command ? scenario.record_command(command) : command
  const printed = runCommandLine(typed, { cwd: os.tmpdir(), shell: 'bash', env: { ...env, HOME: home, CLAUDE_CONFIG_DIR: undefined } })
  const file = path.join(scratch, 'lane-record.json')
  if (fs.existsSync(file)) laneRun.writtenRecords.push(fs.readFileSync(file, 'utf8'))
  return printed
}

// The line with the printer mode and the nonce the scenario makes the agent run in place of the prompt's.
const mishandledLine = (scenario, line) => {
  const inMode = scenario.printerMode ? resigned(line.replace(/ 'scope' .* ('[^']*') [0-9a-f]{8}$/, ` '${scenario.printerMode}' $1 0`)) : line
  return scenario.nonce ? resigned(inMode.replace(/'[^']*' [0-9a-f]{8}$/, `'${scenario.nonce}' 0`)) : inMode
}

const printedBy = (laneRun, label, prompt, scenario) => {
  if ('printed' in scenario) return scenario.printed
  const line = prompt.split('\n').at(-1)
  if (line.includes(" 'cut' ")) return editedBy(scenario, courierPrinted(laneRun, label, prompt, line, scenario))
  const env = environmentOf(laneRun, scenario, line)
  const typed = mishandledLine(scenario, typedLine(scenario, isRereadLabel(label), line))
  const printed = runCommandLine(relayCommandOf(typed, laneRun.options.printerTransform), { cwd: os.tmpdir(), env })
  return editedBy(scenario, printed)
}

// A ci-read answer defaults to the world the same round's watcher answer describes with its head, checks, requiredChecks and baseChecks, which the lane must not read from the watcher.
const ciWorldOf = (laneRun, label) => {
  const watcher = laneRun.answers[label.replace('ci-read-', 'ci-')]
  if (!watcher || typeof watcher !== 'object') return {}
  return { pr_head: watcher.head, checks: watcher.checks, required: watcher.requiredChecks, base_runs: watcher.baseChecks, base_log: watcher.base_log, changed_files: watcher.changedFiles }
}

// The agent's own answer, else its relay agent's, else the default.
const givenAnswer = (laneRun, label) => {
  if (label in laneRun.answers) return laneRun.answers[label]
  const base = baseLabel(label)
  return base in laneRun.answers ? laneRun.answers[base] : defaultAnswerFor(base)
}

// A relayed agent answers with what the real printer prints for its scenario; a -reread agent returns that line only.
const relayedAnswer = (laneRun, label, prompt, scenario) => {
  const printed = printedBy(laneRun, label, prompt, scenario)
  if (/-wait-\d+$/.test(label)) laneRun.rateLimitSleeps.push(JSON.parse(printed).v.slept)
  if (scenario.head && !baseLabel(label).startsWith('scope-')) laneRun.newestTip = scenario.head
  return isRereadLabel(label) ? { printed } : { ...reportOf(scenario), printed }
}

// A -reread agent answers its own label, else repeats its relay agent's scenario.
const answerFor = (laneRun, label, prompt) => {
  const base = baseLabel(label)
  const given = givenAnswer(laneRun, label)
  if (typeof given === 'function') return isRereadLabel(label) ? { printed: given(prompt).printed } : namingItsTip(base, prompt, given(prompt))
  const world = base.startsWith('ci-read-') ? ciWorldOf(laneRun, base) : {}
  const answer = namingItsTip(base, prompt, isRelayed(label) && given ? { ...world, ...given } : structuredClone(given))
  if (answer?.tip && label === 'build') laneRun.newestTip = answer.tip
  return isRelayed(label) && answer ? relayedAnswer(laneRun, label, prompt, answer) : answer
}

// The worktree check and the begin of the run come before every lane's work and the add after every lane that leaves one, so the launch lists hold only the agents between them; agentCalls keeps both.
const isBetweenBeginAndAdd = (label) => ![WORKTREE_CHECK, 'begin', 'begin-retry', 'begin-show', 'begin-resume-show', 'add'].includes(label) &&
  !['recording-', 'untree-', LIMIT_PROBE].some(prefix => label.startsWith(prefix))

// options.killAt names the agent whose launch ends the run: the Workflow runtime stops there, so every later agent and the script itself never answer.
const stubAgent = (laneRun, endRun) => async (prompt, agentOptions = {}) => {
  const { label } = agentOptions
  if (laneRun.killed || label === laneRun.options.killAt) {
    laneRun.killed = true
    endRun()
    return new Promise(() => {})
  }
  if (isBetweenBeginAndAdd(label)) {
    laneRun.launchedAgents.push(label)
    laneRun.launchedPrompts.push(prompt)
  }
  laneRun.agentCalls[label] = { prompt, options: structuredClone(agentOptions) }
  return answerFor(laneRun, label, prompt)
}

// Runs the lane script with the stub agents to its result, or to undefined when the run is killed.
const scriptEnded = (laneRun) => {
  let endRun
  const runEnded = new Promise(resolve => { endRun = resolve })
  // A thunk that throws resolves to null, as in the Workflow runtime.
  const parallel = async thunks => Promise.all(thunks.map(thunk => thunk().catch(() => null)))
  const ignore = () => {}
  const script = compileLane(laneRun.source)(laneRun.args, stubAgent(laneRun, endRun), parallel, async () => [], ignore, ignore)
  return Promise.race([script, runEnded])
}

// What a test reads of a run: the lane's result and what its agents and fake programs left behind.
const resultOf = (laneRun, ended) => {
  const { fakeBin, killed, launchedAgents, launchedPrompts, agentCalls, writtenRecords, rateLimitSleeps } = laneRun
  const logged = (name) => loggedLines(fakeBin, name)
  const callCounts = ['aco', 'gh'].map(program => [program, Number(fakeFile(fakeBin, `${program}.calls`))])
  return {
    killed,
    result: structuredClone(ended),
    createdPulls: logged('gh.created'),
    checkedPulls: logged('aco.checked'),
    pullBody: fakeFile(fakeBin, 'gh.body'),
    patchedPulls: logged('gh.patched'),
    patchedBody: fakeFile(fakeBin, 'gh.patched-body'),
    laneRecordCalls: logged('aco.lane-record').map(line => line.split(' ')),
    recordingCalls: logged('aco.recording'),
    landCalls: logged('aco.land'),
    nowAppended: logged('aco.now'),
    pushed: fakeFile(fakeBin, 'git.pushed') !== null,
    calls: Object.fromEntries(callCounts),
    launchedAgents,
    launchedPrompts,
    agentCalls,
    writtenRecords,
    rateLimitSleeps,
    rateProbeRounds: Number(fakeFile(fakeBin, 'gh.rate-calls')),
  }
}

// answers holds each agent's result by its label; an agent without one ends without a result. Without answers only
// the sync step answers (an up-to-date lane), so a run gets as far as starting its first review round.
// options.transform rewrites the bundle source, so a test can break one part of it (partReplaced) or change one constant, and options.printerTransform rewrites the printer's source the same way (withConstants returns both).
export async function runLane(args, answers = {}, options = {}) {
  const laneRun = laneRunOf(args, answers, options)
  try {
    const ended = await scriptEnded(laneRun)
    if (printerServerFailure) throw printerServerFailure
    await assertNamesHowToGoOn(laneRun.source, args, ended, laneRun.newestTip)
    return resultOf(laneRun, ended)
  } finally {
    if (laneRun.fakeBin) fs.rmSync(laneRun.fakeBin, { recursive: true })
  }
}

// The lane's record as aco computes it from the runs a lane run stored (aco's docs/specs/lane-record.spec.md, LANREC-77 to LANREC-83): the counts summed, the verdicts joined in order, each stage the choice of the last run that ran it, the sample taken if any run took it, else skipped if any skipped it, and a re-cut if any run states one.
// A record cut again after the last add belongs to no stored run.
export const storedLane = (run) => {
  const adds = run.laneRecordCalls.filter(call => call[1] === 'add')
  const stored = run.writtenRecords.slice(0, adds.length).map(text => JSON.parse(text))
  // aco refuses a record that holds a test verdict when the add's --ran leaves test out.
  stored.forEach((record, index) => assert.ok(!record.verdicts.some(verdict => verdict.stage === 'test') || adds[index].slice(adds[index].indexOf('--ran') + 1).includes('test'), `aco refuses the record of add ${index}: a test verdict needs test in --ran (${adds[index].join(' ')})`))
  const summed = (kind) => Object.fromEntries(['review', 'gate', 'ci', 'test'].map(stage => [stage, stored.reduce((total, record) => total + (record[kind]?.[stage] ?? 0), 0)]))
  const stageChoice = (stage) => stored.map(record => record.stages[stage]).filter(choice => choice !== 'none').at(-1) ?? 'none'
  const { version, risk, experiment } = stored.at(-1)
  const sampleStates = stored.map(record => record.sample)
  const sample = sampleStates.includes('taken') ? 'taken' : sampleStates.includes('skipped') ? 'skipped' : 'none'
  return { version, stages: Object.fromEntries(Object.keys(stored[0].stages).map(stage => [stage, stageChoice(stage)])), fix_rounds: summed('fix_rounds'), blocking: summed('blocking'), misses: summed('misses'), verdicts: stored.flatMap(record => record.verdicts), risk, sample, recut: stored.some(record => record.recut), ...(experiment && { experiment }) }
}

// The pattern of the continue line every awaiting-head result with a resume names right before its abandon line.
export const goOnLine = /^to go on, start a new run whose build, pr, tip, deltaFrom, answers, fixFirst, foldIn and land are those in resume and no others, with every other argument as before/

const WORKTREE_CHECK = 'branch'

export const resumedLane = { item: 1, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', pr: 1, tip: 'abcdef0' }

export const APPROVE = { verdict: 'APPROVE', blocking: [], followups: [] }

export const PASS = { verdict: 'PASS', blocking: [], followups: [], cells: [{ cell: 'drives the entry point', result: 'held', command: 'run it', exit: '0' }] }

export const greenCi = (head) => ({ head, green: true, failing: [], checks: [{ name: 'quality / verdict', bucket: 'pass' }], requiredChecks: ['quality / verdict'] })

export const finding = (where, text) => ({ where, text, rule: 'recorded rule', evidence: 'recorded evidence' })

export const followup = (where, text, owner, inPlace) => ({ where, text, owner, ...(inPlace !== undefined && { inPlace }) })

export const builtReuse = 'extended lane/review.js reviewerBrief'
export const builtBody = 'Ran the lane tests and the static checks; both pass.'
export const webauthTips = { built: '7ac1653ab10c05e6b41a393d47a586a2bacb9640', firstFix: 'd7e50a7509ea87793fed5bdbabcf7df3955bc893', secondFix: '307742391d346d4579400c733ef7adbdeea5ef79' }

const webauthC1Finding = 'src/webauth/jwt_verification.py:65 (_URL_CONTROL_OR_SPACE) via is_https_url, reached through OidcClientConfig.__post_init__ (src/webauth/oidc.py:73-92)'

export const webauthReplay = {
  name: 'webauth#57',
  args: { item: 57, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', build: 'recorded', risk: 'material' },
  testGap: { raisedBy: 'r1-gate', fixedBy: 'fix-2', number: 3, where: 'tests/test_oidc.py:479', mutation: 'drop quote_plus from the client-ID part of the Basic authorization only' },
  nextReview: 'r2-review',
  // The fix-in-place follow-ups by the fix that carried them, and how many follow-ups the head still routes when the lane is ready.
  foldIns: {
    accepted: {
      folded: [['src/webauth/oidc.py:130-133 (TokenEndpointAnswer)', webauthTips.firstFix], ['README.md:433-434 (OpenID Connect login paragraph)', webauthTips.firstFix], ['src/webauth/jwt_verification.py:365-372 (is_https_url)', webauthTips.secondFix]],
      open: [],
    },
    stopped: {
      folded: [['src/webauth/oidc.py:130-133 (TokenEndpointAnswer)', webauthTips.firstFix], ['README.md:433-434 (OpenID Connect login paragraph)', webauthTips.firstFix]],
      open: ['src/webauth/jwt_verification.py:365-372 (is_https_url)'],
    },
  },
  followupsToRoute: 3,
  answers: {
    build: { tip: webauthTips.built, body: builtBody, reuse: builtReuse, blocked: false },
    open: { created_pull: 58 },
    'r0-review': {
      verdict: 'REVISE',
      blocking: [
        finding('src/webauth/oidc.py:340-356 (_is_same_secret, _callback_parameters) via OidcRelyingParty.complete_login', 'complete_login raises UnicodeEncodeError on a hostile callback'),
        finding('tests/test_oidc.py:70-72, 463-476 (token request test) and 230-291 (_CALLBACK_REFUSALS)', 'Two behaviours this diff implements have no test that pins them'),
      ],
      followups: [
        followup('src/webauth/oidc.py:130-133 (TokenEndpointAnswer)', 'Follow-up (fix in place): the default repr prints the whole token body', '#57', true),
        followup('README.md:433-434 (OpenID Connect login paragraph)', 'Follow-up (fix in place): the README leaves out that any azp must name the client', '#57', true),
        followup("CLAUDE.md 'Code patterns'", 'The guidance names only one of the two arrangement modules', 'distributor'),
        followup('AGENTS.md:35-38 / .importlinter', 'The import claims are not enforced', '#49'),
      ],
    },
    'r0-gate': { verdict: 'REVISE', blocking: [finding('src/webauth/oidc.py:315', 'OidcClientConfig accepts endpoint URLs containing control characters')], followups: [], codexExit: 0 },
    'fix-1': {
      head: webauthTips.firstFix, mergeResolvedLaneConflict: true, disputed: [], blocked: false,
      files: ['README.md', 'pyproject.toml', 'src/webauth/__init__.py', 'src/webauth/config.py', 'src/webauth/jwt_verification.py', 'src/webauth/liveness.py', 'src/webauth/oidc.py', 'tests/test_jwt_verification.py', 'tests/test_liveness.py', 'tests/test_oidc.py', 'tests/test_web_auth_config.py', 'uv.lock'],
      regression: [
        { finding: 1, test: 'tests/test_oidc.py [lone-surrogate-not-percent-encoded]', before: 'failed', after: 'passed' },
        { finding: 2, test: 'tests/test_oidc.py [secret-form-encoded-before-basic-encoding]', before: 'failed', after: 'passed' },
        { finding: 3, test: 'tests/test_oidc.py [redirect-uri-with-a-carriage-return-in-its-path]', before: 'failed', after: 'passed' },
      ],
    },
    'r1-review': {
      verdict: 'REVISE',
      blocking: [finding(webauthC1Finding, 'C1 control characters are still accepted and stored')],
      followups: [
        followup('src/webauth/jwt_verification.py:365-372 (is_https_url)', 'follow-up (fix in place). A non-str argument now raises a bare TypeError', '#57', true),
        followup('overnightworks/webauth#57 body, claim-scope line for src/webauth/jwt_verification.py', 'The body says this lane only renames the function', '#57'),
      ],
    },
    'r1-gate': {
      verdict: 'REVISE', codexExit: 0, followups: [],
      blocking: [
        finding('src/webauth/jwt_verification.py:65', 'Endpoint validation still accepts C1 controls U+0080–U+009F'),
        finding('tests/test_oidc.py:479', 'The Basic-auth regression test does not pin the form-encoding of client_id'),
      ],
    },
    'fix-2': {
      head: webauthTips.secondFix, mergeResolvedLaneConflict: false, disputed: [], blocked: false,
      files: ['src/webauth/jwt_verification.py', 'src/webauth/oidc.py', 'tests/test_jwt_verification.py', 'tests/test_oidc.py'],
      regression: [
        { finding: 1, test: 'tests/test_oidc.py [redirect-uri-with-a-c1-control-character]', before: 'failed', after: 'passed' },
        { finding: 2, test: 'tests/test_oidc.py [redirect-uri-with-a-c1-control-character]', before: 'failed', after: 'passed' },
        { finding: 3, test: 'tests/test_oidc.py [client-id-form-encoded-before-basic-encoding]', before: 'passed', after: 'passed' },
        { finding: 4, test: 'tests/test_jwt_verification.py [key-set-url-not-a-string]', before: 'failed', after: 'passed' },
      ],
    },
    'r2-review': APPROVE,
    'r2-gate': { ...APPROVE, codexExit: 0 },
    'e2e-0': PASS,
    'ci-0': greenCi(webauthTips.secondFix),
  },
}

const agentProvidersTips = { built: 'adfb04bc5b1f543f6060709047570d92550f905d', fix: '7c543ba55440b4d743eecf18aa9a1520aadeda55' }

export const agentProvidersReplay = {
  name: 'agent-providers#25',
  args: { item: 25, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', build: 'recorded', risk: 'material' },
  testGap: { raisedBy: 'r0-gate', fixedBy: 'fix-1', number: 1, where: 'tests/test_sse_codec.py:58', mutation: 'encode_event writes the event line before the id line' },
  nextReview: 'r1-gate',
  foldIns: {
    accepted: {
      folded: [['packages/agent-client/src/agent_client/wire.py:92 and :100 (ToolCall.tool_use_id, ToolResult.tool_use_id)', agentProvidersTips.fix], ['docs/decisions/0001-agent-service.md:238-246 (ruling f)', agentProvidersTips.fix]],
      open: [],
    },
    stopped: {
      folded: [],
      open: ['packages/agent-client/src/agent_client/wire.py:92 and :100 (ToolCall.tool_use_id, ToolResult.tool_use_id)', 'docs/decisions/0001-agent-service.md:238-246 (ruling f)'],
    },
  },
  followupsToRoute: 4,
  answers: {
    build: { tip: agentProvidersTips.built, body: builtBody, reuse: builtReuse, blocked: false },
    open: { created_pull: 26 },
    'r0-review': {
      verdict: 'APPROVE', blocking: [],
      followups: [
        followup('packages/agent-client/src/agent_client/wire.py:92 and :100 (ToolCall.tool_use_id, ToolResult.tool_use_id)', 'follow-up (fix in place). The valid tool_use_id rule is declared twice', 'follow-up (fix in place)', true),
        followup('docs/decisions/0001-agent-service.md:238-246 (ruling f)', 'follow-up (fix in place). Ruling (f) names only "any other field" as malformed_frame', 'follow-up (fix in place)', true),
        followup('packages/agent-client/src/agent_client/run_stream.py:96-104 (_violation_from)', 'Pre-existing. Violation details copy unbounded text', 'distributor'),
        followup('packages/agent-client/src/agent_client/sse.py:45 (encode_event)', 'Pre-existing model laxity the encoder makes visible', '#18'),
        followup('packages/agent-client/src/agent_client/run_stream.py:144-162 and :209-224', 'Ownership note (pre-existing): one rule lives in two places', 'distributor'),
        followup('tests/test_sse_codec.py:35-60 vs tests/test_wire_protocol.py:67-297', 'The test helpers are copied rather than shared', 'distributor'),
      ],
    },
    'r0-gate': { verdict: 'REVISE', blocking: [finding('tests/test_sse_codec.py:58', 'Add a literal expected-bytes assertion for a representative non-ASCII event')], followups: [], codexExit: 0 },
    'fix-1': {
      head: agentProvidersTips.fix, mergeResolvedLaneConflict: false, disputed: [], blocked: false,
      files: ['docs/decisions/0001-agent-service.md', 'packages/agent-client/src/agent_client/wire.py', 'tests/test_sse_codec.py'],
      regression: [{ finding: 1, test: 'tests/test_sse_codec.py::test_an_event_travels_as_one_frame_of_compact_utf8_json', before: 'passed', after: 'passed' }],
    },
    'r1-gate': { ...APPROVE, codexExit: 0 },
    'e2e-0': PASS,
    'ci-0': greenCi(agentProvidersTips.fix),
  },
}

export const replays = [webauthReplay, agentProvidersReplay]

// One past every blocking list a replay hands a fixer.
export const outOfRange = 9

export function answersWith(replay, { kind, mutation, testDraft = false, after = 'passed', proof = 'exact', proofNumber, strayProof = false, before, emptyTest = false }) {
  const answers = structuredClone(replay.answers)
  const { raisedBy, fixedBy, number, where } = replay.testGap
  const testGap = answers[raisedBy].blocking.find(f => f.where === where)
  if (kind) testGap.kind = kind
  if (testDraft) testGap.testDraft = '/s/draft_test.py'
  const regression = answers[fixedBy].regression
  const testGapProof = regression.find(recorded => recorded.finding === number)
  if (mutation) testGapProof.mutation = replay.testGap.mutation
  testGapProof.after = after
  if (emptyTest) testGapProof.test = ''
  if (before !== undefined) testGapProof.before = before
  if (proofNumber !== undefined) testGapProof.finding = proofNumber
  if (proof === 'omitted') regression.splice(regression.indexOf(testGapProof), 1)
  if (strayProof) regression.push({ finding: outOfRange, test: 'fold-in test', before: 'passed', after: 'failed' })
  return answers
}

// Sets the named number constants of the lane: a value of the shared block (RELAY_SHARED in the bundle, the relay-shared JSON of the printer) in both, a printer constant in the printer copy and any other constant in the bundle.
// The bundle edit pads a shorter value with trailing spaces so the run keeps the bundle's length; a name that neither declares throws, so a rename never leaves a test waiting for real.
const sharedDeclaration = (name) => new RegExp(`("${name}":\\s*)(\\d+)`)
const printerDeclaration = (name) => new RegExp(`^(${name} = )(\\d+)$`, 'm')
const bundleDeclaration = (name) => new RegExp(`^(\\s*const ${name} = )(\\d+)$`, 'm')
const edited = (text, declaration, value, padded) => text.replace(declaration, (_, head, digits) => `${head}${padded ? String(value).padEnd(digits.length) : value}`)
export const withConstants = (constants) => ({
  transform: (source) => Object.entries(constants).reduce((text, [name, value]) => {
    const declaration = [sharedDeclaration(name), bundleDeclaration(name)].find(candidate => candidate.test(text))
    if (declaration) return edited(text, declaration, value, true)
    if (!printerDeclaration(name).test(fs.readFileSync(PRINTER_FILE, 'utf8'))) throw new Error(`neither the bundle nor the printer declares the number constant ${name}`)
    return text
  }, source),
  printerTransform: (printer) => Object.entries(constants).reduce((text, [name, value]) => {
    const declaration = [sharedDeclaration(name), printerDeclaration(name)].find(candidate => candidate.test(text))
    return declaration ? edited(text, declaration, value, false) : text
  }, printer),
})
// Renames the brief's marker words where they are declared as quoted strings, in the bundle and in the printer, so a side that spells a marker itself no longer meets the other; the new word is as long, so the bundle keeps its length.
const renameMarkers = (text) => text.replace(/("BRIEF_(?:START|END)":\s*")BRIEF-/g, '$1MARKS-')
export const renamedBriefMarkers = { transform: renameMarkers, printerTransform: renameMarkers }
// Zeroes the wait before a retry of an unreachable forge and lets one call of the rate-limit wait step, whose sleep the copy skips, report it has slept all the way to its target.
export const NO_WAIT = { NETWORK_WAIT_SECONDS: 0, RATE_LIMIT_SLEEP_SECONDS: 999 }
export const noWait = withConstants(NO_WAIT)
// The launcher finds its transcript under the home directory, so the home the printer screens against is set in its source.
export const homeProbe = '/home/lane-home-probe'
export const withHome = { ...noWait, printerTransform: printer => noWait.printerTransform(printer).replace('os.path.expanduser("~")', `"${homeProbe}"`) }
// Screens against the worktree the lane is given, which the printer otherwise takes as the current directory.
export const withWorktree = { ...noWait, printerTransform: printer => noWait.printerTransform(printer).replace("Commands('.', worktree)", 'Commands(worktree, worktree)') }

// Returns once the condition holds and fails naming the condition when it does not within the seconds; the condition is a named function, so its name says what the test waited for.
export const waitFor = async (condition, seconds) => {
  const POLL_MILLISECONDS = 50
  for (let waitedMilliseconds = 0; !condition(); waitedMilliseconds += POLL_MILLISECONDS) {
    assert.ok(waitedMilliseconds < seconds * 1000, `no ${condition.name} within ${seconds} seconds`)
    await new Promise(resolve => setTimeout(resolve, POLL_MILLISECONDS))
  }
}

// Every part a test can import: main.js is the run itself and meta.js the script's header. A part that reads the run's arguments reads them from the runtime's global, which holds none here.
const LANE_PARTS = new URL('../plugins/atelier/lane/', import.meta.url)
const laneParts = () => {
  globalThis.args = undefined
  return Promise.all(fs.readdirSync(LANE_PARTS).filter(name => name.endsWith('.js') && !['main.js', 'meta.js'].includes(name)).map(name => import(new URL(name, LANE_PARTS))))
}

// Asserts that a prompt holds, whole, each sentence the named constants of the parts write.
export const briefStates = async (prompt, ...names) => {
  const parts = await laneParts()
  for (const name of names) {
    const declaring = parts.filter(part => name in part)
    assert.equal(declaring.length, 1, `one part exports ${name}`)
    assert.ok(prompt.includes(declaring[0][name]), `the brief states ${name}`)
  }
}

export const resumeTip = 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0'

export const olderTip = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2'

export const resumeFixedTip = 'd1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1'

export const tidy = followup('x.py:1', 'tidy the import order', 'distributor')

export const defectWithoutDraft = { ...finding('t.py:1', 'the code breaks the rule'), kind: 'defect' }

export const proofOf = (finding, overrides) => ({ finding, test: 't.py [case]', before: 'passed', after: 'passed', ...overrides })

export const docsFinding = { ...finding('README.md:1', 'a wrong word'), kind: 'docs' }

export const resumeFix = { head: resumeFixedTip, mergeResolvedLaneConflict: false, files: ['tests/x.py'], disputed: [], blocked: false }

export const resumeArgs = { ...resumedLane, tip: resumeTip }

export const unchangedFix = { ...resumeFix, head: resumeTip, files: [], regression: [] }

export const answeredInTheBody = { ...unchangedFix, outside: [{ finding: 1, where: 'PR body' }] }

export const testerFails = { verdict: 'FAIL', blocking: [defectWithoutDraft], followups: [] }

export const satisfied = (item, evidence = 'tests/x_test.py already pins it', finding, foldIn = 1) => ({ where: item.where, text: item.text, evidence, ...(finding ? { finding } : { foldIn }) })

// A routed cell is a model and an effort: what an agent ran on, the model's provider and the effort's rank among those the provider accepts.
const { modelProvider, providerEfforts } = routingTables({ operatorWord: 'every model and effort' })
export const ranOn = ({ options }) => ({ model: options.model, effort: options.effort })
export const providerOf = ({ model }) => modelProvider[model]
export const effortRank = (cell) => providerEfforts[providerOf(cell)].indexOf(cell.effort)

export const passesTestAndCi = { 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }
export const reachesTheEnd = { 'r1-review': APPROVE, ...passesTestAndCi }

export const reviseOnce = { verdict: 'REVISE', blocking: [{ ...defectWithoutDraft, kind: 'docs' }], followups: [] }

export const productionFix = { 'fix-1': { ...resumeFix, files: ['src/x.py'] } }

export const surfaceLane = { touched_surfaces: ['frontend/src/app.tsx'] }

export const weeklyLimit = "You've hit your weekly limit · resets Nov 20"

export const testGap = { ...finding('t.py:1', 'a behaviour has no test'), kind: 'test-gap' }

export const secondFix = { ...resumeFix, head: 'e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3', parents: [resumeFixedTip], files: ['tests/x.py'], regression: [] }

export const built = { tip: resumeTip, body: builtBody, reuse: builtReuse, blocked: false }

export const mainMovedTip = 'f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3'

export const mergedOnlyTip = 'e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2'

export const conflictsWithMain = { where: 'mergeable', kind: 'defect', text: 'the pull request conflicts with main', rule: 'r', evidence: 'CONFLICTING' }

export const mergeOnlyFix = { ...resumeFix, head: mergedOnlyTip, parents: [resumeTip, mainMovedTip], files: [], regression: [] }

// The contract's 'Head or helper' blockquote owns the delegated line; lane.js keeps a copy no script can read from it.
export const delegatedLineOfContract = () => {
  const contract = fs.readFileSync(new URL('../docs/contract/CONTRACT.md', import.meta.url), 'utf8')
  const section = contract.split('\n## ').find((part) => part.startsWith('Head or helper'))
  const quoted = section.split('\n').filter((row) => row.startsWith('>')).map((row) => row.slice(1).trim())
  return quoted.join(' ')
}

export const roundTip = (round) => String(round).repeat(40)
export const roundRed = (round, extra = () => {}) => () => { extra(); return { head: roundTip(round), green: false, failing: [{ ...defectWithoutDraft, where: `t.py:${round}` }] } }
export const roundFix = (round) => ({ ...resumeFix, head: roundTip(round), parents: [round === 1 ? resumeArgs.tip : roundTip(round - 1)] })
// A fix that changes a lane file outside production moves the tip to a commit a review judges, so the record's last verdict names it.
export const reviewedRoundFix = (round) => ({ ...resumeFix, head: roundTip(round), parents: [round === 1 ? resumeArgs.tip : roundTip(round - 1)], files: ['tests/x.py'], regression: [] })
export const roundReviews = Object.fromEntries([1, 2, 3, 4].map(round => [`r${round}-review`, APPROVE]))

// A tester whose answer the test releases: the lane starts it and goes on with the CI side until `resolve` gives its verdict.
export const heldTester = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve, answer: () => promise } }

// A red CI job and the base-run listing entries the shared-red tests build their watcher answers from.
export const redOnHead = (name) => ({ where: name, kind: 'defect', text: `${name} fails`, rule: `CI check ${name}`, evidence: 'boom' })
let runId = 0
export const run = (name, conclusion, completedAt = '2026-11-13T10:00:00Z') => ({ id: ++runId, name, status: conclusion ? 'completed' : 'in_progress', conclusion, completed_at: conclusion ? completedAt : null })
export const advisoryFinding = (rule = 'GHSA-ghv9-86vm-4v8m', where = 'pnpm-lock.yaml') => ({ where, kind: 'defect', text: 'cross-spawn 7.0.3 is affected', rule, evidence: `audit ${where} cross-spawn`, advisory: true })
export const redJob = (name, failingStep, ids = ['11', '22']) => ({ name, link: `https://github.com/o/n/actions/runs/${ids[0]}/job/${ids[1]}`, runId: ids[0], jobId: ids[1], failingStep, findings: [redOnHead(name)] })

// The CI tests' arrangement: a lane at the resume tip whose fix, review and tester answers reach the CI stage, and a CI answer for it.
export const tip = resumeTip
export const lane = resumeArgs
export const alreadySatisfied = { head: tip, mergeResolvedLaneConflict: false, files: [], regression: [], disputed: [], blocked: false, resolved: [{ foldIn: 1, where: tidy.where, text: tidy.text, evidence: 'already pinned' }] }
export const reachesCi = { 'fix-1': alreadySatisfied, 'r1-review': APPROVE, 'e2e-0': PASS }
export const required = 'quality / verdict'
export const check = (name, bucket) => ({ name, bucket })
export const ciAnswer = (checks, extra = {}) => ({ head: tip, green: true, failing: [], checks, requiredChecks: [required], ...extra })
// A red verdict: the job's link, its watcher finding and its coloured closing log line when only quality's door can merge.
export const verdictLink = 'https://github.com/o/n/actions/runs/11/job/22'
export const verdictFailing = [{ where: required, kind: 'defect', text: 'red', rule: 'CI check quality / verdict', evidence: 'red' }]
export const loosenLine = (text) => `verdict\tUNKNOWN STEP\t2026-11-08T04:00:00.0000000Z \u001b[31m${text}\u001b[0m`
export const declaredOnly = loosenLine('! red · only declared loosenings · only the door merges it · 3s')
export const driveCi = (ci, args = lane, read, more = {}) => runLane({ ...args, foldIn: [tidy] }, { ...reachesCi, 'ci-0': ci, ...(read && { 'ci-read-0': read }), ...more })

// The arguments of a lane that still has to build, and a test option that lets a long scripted run take a few seconds.
export const builtLane = { ...resumedLane, pr: undefined, tip: undefined, build: 'b' }
export const tolerates = { timeout: 5000 }
// A gate verdict that raises one blocking finding.
export const gateRaises = { verdict: 'REVISE', blocking: [defectWithoutDraft], followups: [] }

// A lane whose review reads the item body and the pull request through gh.
export const bodyLane = { ...resumedLane, item: 7, pr: 9, repo: 'o/r' }

// What a Codex run that hit its usage limit answers.
export const limitLine = 'You’ve hit your usage limit. Upgrade to Pro or try again at Nov 4th, 2026 7:57 AM.'
// What a Codex courier answers when its run failed: the verdict failed, with the exit status of Codex (-1 when the courier ended it) and the note it gives.
export const failedCourier = ({ codexExit = 1, note } = {}) => ({ verdict: 'failed', blocking: [], followups: [], codexExit, ...(note !== undefined && { note }) })
// What a Codex courier answers when it was silent past its threshold and the courier killed it.
export const codexHung = failedCourier({ codexExit: -1, note: 'Codex run silent past the threshold and killed' })
// What a Codex courier answers when it exited cleanly with a verdict other than the one it printed.
export const contradictoryCourier = failedCourier({ codexExit: 0, note: 'Verdict was REVISE, not failed' })
export const limited = (line = limitLine, resetsAt = 'Nov 4th, 2026 7:57 AM', codexExit = 1) => ({ ...failedCourier({ codexExit, note: 'tail' }), limit: { line, resetsAt } })

export const materialLane = { ...resumeArgs, risk: 'material', productionPaths: ['src/'] }
// A lane whose item number is a multiple of the sample interval, so its final gate is sampled.
export const sampledLane = { ...resumeArgs, item: 10 }
export const failedAtReview = (result) => assert.deepEqual([result.status, result.stage], ['failed', 'review'])
export const reviewFinding = finding('a.py:1', 'review finding')
export const gateFinding = finding('b.py:2', 'gate finding')
export const reachesToCi = { 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, ...reachesTheEnd }
// The e2e tester agents a run launched.
export const testerLabels = (launchedAgents) => launchedAgents.filter(label => /^e2e-\d+$/.test(label))
// The printer-only agents a run launched to read a relay line a second time.
export const rereadAgents = (result) => result.launchedAgents.filter(label => label.endsWith('-reread'))
