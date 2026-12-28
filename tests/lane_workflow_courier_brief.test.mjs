// The Codex courier's brief reaches its file by a command that cuts it out of the courier's own workflow agent transcript.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, courierBriefOf, relayCommandOf, underCoverage, resumedLane, renamedBriefMarkers, APPROVE } from './lane_workflow_harness.mjs'

const roots = []
after(() => roots.forEach(root => fs.rmSync(root, { recursive: true, force: true })))

const AGENT_TRANSCRIPT = 'projects/-work-repo/session-1/subagents/workflows/wf_run-1/agent-courier.jsonl'
const HOST_FRAME = '[Workflow harness — computed task] The task text below was computed at runtime by a workflow script.'
const indented = (text) => `${HOST_FRAME}\n${text.split('\n').map(line => (line ? `  ${line}` : line)).join('\n')}`
// The commands of a prompt as the courier runs them: one physical line each, however the host indents the line.
const commandLinesOf = (hostPrompt) => hostPrompt.split('\n').map(line => line.trim())
  .map(line => line.match(/^(?:\d+\. )?((?:mkdir|rm|atelier_relay\.py|printf|timeout) .*)$/)?.[1] ?? line.match(/also run: (grep .*)$/)?.[1])
  .filter(Boolean)
const record = (content) => `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`

// A material lane whose contract has indented lines, so the brief holds indentation the host's must not be mistaken for.
async function courierRound(contract = 'a contract\n    an indented line\n\t- a tabbed list item\n\n"quotes", $dollar, `backticks`, \\backslash, Umlaute äöü', options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-brief-'))
  roots.push(root)
  const [home, scratch] = ['home', 'scratch'].map(name => fs.mkdirSync(path.join(root, name)) ?? path.join(root, name))
  const { agentCalls } = await runLane({ ...resumedLane, contract, scratch, risk: 'material' }, { 'r0-review': APPROVE }, options)
  const configuration = options.configurationDirectory && path.join(root, options.configurationDirectory)
  const prompt = agentCalls['r0-gate'].prompt
  const startLine = commandLinesOf(indented(prompt)).find(line => line.includes('atelier_relay.py '))
  const [command] = startLine.match(/atelier_relay\.py [0-9a-f]{40}(?: '[^']*')+ [0-9a-f]{8}/)
  const [, , token, briefFile] = [...command.matchAll(/'([^']*)'/g)].map(quoted => quoted[1])
  const place = (relative, content, { ageSeconds = 0 } = {}) => {
    const file = path.join(configuration ?? path.join(home, '.claude'), relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    const moment = new Date(Date.now() - ageSeconds * 1000)
    fs.utimesSync(file, moment, moment)
  }
  const cut = (line = command) => {
    const ran = spawnSync('bash', ['-c', underCoverage(relayCommandOf(line, options.printerTransform))], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: configuration }, encoding: 'utf8' })
    return { ...ran, briefFile, written: fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : null }
  }
  return { prompt, command, token, get brief() { return courierBriefOf(prompt).brief }, place, cut }
}

const noRecordLine = /^no transcript record of this courier holds the brief between its two marker lines\n$/

for (const [name, hostText] of [
  ['the host indents every line of the prompt', indented],
  ['the host leaves the prompt unindented', text => text],
]) {
  test(`courier-cuts-brief: one transcript record gives the brief exactly as the script built it, where ${name}`, async () => {
    const { prompt, brief, place, cut } = await courierRound()
    place(AGENT_TRANSCRIPT, record(hostText(prompt)))
    const ran = cut()
    assert.equal(ran.status, 0, ran.stderr)
    assert.equal(ran.written, `${brief}\n`)
    assert.equal(ran.stdout, '')
  })
}

test('courier-cuts-brief: every command line of the prompt the host indents is one complete shell command', async () => {
  const { prompt } = await courierRound()
  const commands = commandLinesOf(indented(prompt))
  assert.deepEqual(commands.map(command => command.split(' ')[0]), ['mkdir', 'printf', 'timeout', 'grep'])
  for (const command of commands) {
    const checked = spawnSync('bash', ['-n', '-c', command], { encoding: 'utf8' })
    assert.equal(checked.status, 0, `${command.slice(0, 60)}: ${checked.stderr}`)
  }
})

test('courier-cuts-brief: two records of one text, the courier and its retry, give that text', async () => {
  const { prompt, brief, place, cut } = await courierRound()
  place(AGENT_TRANSCRIPT, record(indented(prompt)))
  place('projects/-work-repo/session-1/subagents/workflows/wf_run-1/agent-retry.jsonl', record(indented(prompt)))
  const ran = cut()
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.written, `${brief}\n`)
})

test('courier-cuts-brief: marker words changed where they are declared still let the printer cut the brief', async () => {
  const { prompt, place, cut } = await courierRound(undefined, renamedBriefMarkers)
  assert.match(prompt, /^MARKS-START \S+$/m)
  place(AGENT_TRANSCRIPT, record(indented(prompt)))
  const ran = cut()
  assert.equal(ran.status, 0, ran.stderr)
})

test('courier-cuts-brief: no command of the prompt types Python source', async () => {
  const { prompt } = await courierRound()
  assert.doesNotMatch(prompt, /python3 -c/)
})

test('courier-cuts-brief: a brief path the courier retyped is refused before any cut, so no file is written', async () => {
  const { prompt, command, place, cut } = await courierRound()
  place(AGENT_TRANSCRIPT, record(indented(prompt)))
  const ran = cut(command.replace('-brief.md', '-brief-retyped.md'))
  assert.notEqual(ran.status, 0)
  assert.match(ran.stderr, /the arguments are not those the lane built/)
  assert.equal(ran.written, null)
  assert.equal(fs.existsSync(ran.briefFile.replace('-brief.md', '-brief-retyped.md')), false)
})

test('courier-cuts-brief: the later records of the transcript, even a tool call holding the command, do not disturb the cut', async () => {
  const { prompt, brief, command, place, cut } = await courierRound()
  const toolCall = record([{ type: 'tool_use', name: 'Bash', input: { command } }])
  place(AGENT_TRANSCRIPT, record(indented(prompt)) + toolCall + record(command))
  assert.equal(cut().written, `${brief}\n`)
})

test('courier-cuts-brief: a transcript without the round on disk fails with one line and writes no file', async () => {
  const { place, cut } = await courierRound()
  const none = cut()
  place(AGENT_TRANSCRIPT, record('another round entirely'))
  const other = cut()
  for (const ran of [none, other]) {
    assert.notEqual(ran.status, 0)
    assert.match(ran.stderr, noRecordLine)
    assert.equal(ran.written, null)
  }
})

test('courier-cuts-brief: a line that holds the start marker but is not JSON is skipped, and the brief is still cut', async () => {
  const { prompt, brief, token, place, cut } = await courierRound()
  place(AGENT_TRANSCRIPT, `{"truncated": "BRIEF-START ${token}\n` + record(indented(prompt)))
  const ran = cut()
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.written, `${brief}\n`)
})

test('courier-cuts-brief: the command itself, which spells no marker line, matches nothing', async () => {
  const { command, place, cut } = await courierRound()
  place(AGENT_TRANSCRIPT, record(command))
  assert.notEqual(cut().status, 0)
})

for (const [name, mangle] of [
  ['the start marker inside a sentence', (start, text) => text.replace(start, `see ${start} here`)],
  ['the end marker followed by more text', (start, text, end) => text.replace(end, `${end} and more`)],
  ['a marker with a character appended to the token', (start, text, end) => text.replace(end, `${end}x`)],
]) {
  test(`courier-cuts-brief: ${name} is no marker line`, async () => {
    const { prompt, token, place, cut } = await courierRound()
    place(AGENT_TRANSCRIPT, record(mangle(`BRIEF-START ${token}`, prompt, `BRIEF-END ${token}`)))
    const ran = cut()
    assert.notEqual(ran.status, 0)
    assert.match(ran.stderr, noRecordLine)
  })
}

test('courier-cuts-brief: with CLAUDE_CONFIG_DIR set, the transcript under that directory gives the brief', async () => {
  const { prompt, brief, place, cut } = await courierRound(undefined, { configurationDirectory: 'claude [work]' })
  place(AGENT_TRANSCRIPT, record(indented(prompt)))
  const ran = cut()
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.written, `${brief}\n`)
})

test('courier-cuts-brief: a transcript not changed in the last hour is not read', async () => {
  const { prompt, place, cut } = await courierRound()
  place(AGENT_TRANSCRIPT, record(indented(prompt)), { ageSeconds: 2 * 3600 })
  assert.match(cut().stderr, noRecordLine)
})

for (const [name, relative] of [
  ['a head session transcript', 'projects/-work-repo/session-1.jsonl'],
  ['a subagent transcript outside the workflow runs', 'projects/-work-repo/session-1/subagents/agent-courier.jsonl'],
]) {
  test(`courier-cuts-brief: ${name} holding the brief is not read`, async () => {
    const { prompt, place, cut } = await courierRound()
    place(relative, record(indented(prompt)))
    const ran = cut()
    assert.match(ran.stderr, noRecordLine)
    assert.equal(ran.written, null)
  })
}

test('courier-cuts-brief: the token names one text, so a changed brief is cut only from its own record', async () => {
  const first = await courierRound('the first contract')
  const second = await courierRound('the second contract')
  assert.notEqual(first.token, second.token)
  second.place(AGENT_TRANSCRIPT, record(indented(first.prompt)))
  assert.match(second.cut().stderr, noRecordLine)
})

test('courier-cuts-brief: two differing briefs in recent transcripts, the cut gives the brief of the requested token', async () => {
  const first = await courierRound('the first contract')
  const second = await courierRound('the second contract')
  second.place(AGENT_TRANSCRIPT, record(indented(first.prompt)) + record(indented(second.prompt)))
  const ran = second.cut()
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.written, `${second.brief}\n`)
})

test('the courier creates a scratch directory that does not exist yet before it writes there', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-scratch-'))
  roots.push(root)
  const scratch = path.join(root, 'not', 'yet', 'there')
  const { agentCalls } = await runLane({ ...resumedLane, scratch, risk: 'material' }, { 'r0-review': APPROVE })
  const firstStep = commandLinesOf(indented(agentCalls['r0-gate'].prompt)).find(line => line.startsWith('mkdir '))

  const ran = spawnSync('bash', ['-c', firstStep], { encoding: 'utf8' })

  assert.equal(ran.status, 0, ran.stderr)
  assert.ok(fs.statSync(scratch).isDirectory())
})
