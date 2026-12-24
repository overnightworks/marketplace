import { commandRequest } from './relay.js'

// The recording of a surface lane's drive: the tester writes the file the lane names, the lane's relay step stores it with `aco recording add` (aco's docs/specs/recording.spec.md owns the command and its digest),
// and the tester's history entry keeps the printed digest or the gap, so no agent retypes a digest.
const RECORDING_DIGEST = /^sha256:[0-9a-f]{64}$/
const RECORDING_FILE_TYPE = 'webm'
const recordingFile = ({ scratch, tag, n }) => `${scratch}/${tag}-e2e-${n}.${RECORDING_FILE_TYPE}`

// The tester's sentence about its recording, opening with a line break, while the lane changes a surface; the file lies outside the tester's own directory, which it removes before it reports.
export const recordingTesterFacts = (names) => `\nRecord your real-browser drive with the browser's own video capture into ${recordingFile(names)}, a WebM file outside your own directory, and leave it there. ` +
  'Report it in recording: recorded true, or false with a note when no capture was possible; a missing recording never decides a cell or the run\'s exit.'

export const RECORDING_RESULT = {
  type: 'object', required: ['recorded'], description: 'only when the lane changes a surface',
  properties: { recorded: { type: 'boolean' }, note: { type: 'string', description: 'why nothing was recorded' } },
}

// What the lane keeps of a tester's recording report: the tested tip and, for a recording the tester reported, the relay request that stores it.
export function recordingPlan(answer, { onSurface, names, tip, facts }) {
  if (!onSurface) return null
  const { recorded = false, note } = answer.recording || {}
  const request = recorded ? commandRequest({ label: `recording-${names.n}`, phase: 'Test and CI', step: 'recording', relayArgs: [recordingFile(names), 'recording'], nonce: 'recording', facts }) : null
  return { tip, note, request }
}

// The problem with a stored recording through its relay line (the step ended without a result, the line was unreadable, aco refused the file, or it printed no digest), or null.
function recordingProblem(relayed) {
  if (!relayed) return 'the recording step ended without a result'
  if (relayed.problem) return `the recording step ${relayed.problem}`
  const { code, err, out } = relayed.values.add
  if (code !== 0) return `aco recording add exited ${code}: ${err}`
  return RECORDING_DIGEST.test(out) ? null : `aco recording add printed no sha256 digest: ${out.slice(0, 200)}`
}

// The tester's history key for its recording, or null where none belongs (a round that does not pass, a lane without a surface): the digest aco printed with the tested tip, or the named gap; none is ever invented.
export async function storedRecording(e2e, relay) {
  if (e2e.historyEntry.verdict !== 'PASS' || !e2e.recordingPlan) return null
  const { tip, note, request } = e2e.recordingPlan
  if (!request) return { gap: note || 'the tester reported no recording' }
  const relayed = await relay(request)
  const problem = recordingProblem(relayed)
  return problem ? { gap: problem } : { digest: relayed.values.add.out, tip }
}
