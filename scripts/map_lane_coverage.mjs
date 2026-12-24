// Rewrites the lane bundle's record in an lcov report, in place, into one record per lane source: usage
// `node scripts/map_lane_coverage.mjs <lcov>`, from the repository root. Lines the generator adds are dropped. So are
// two kinds of branch: those on line 1, where the test harness writes its wrapper function over the header comment, and
// those on a line that opens a part's scope, the function or block the generator wraps each part in. A branch on any other line
// without a source fails, as does a report without the bundle's record. Function records are dropped.
import fs from 'node:fs'
import path from 'node:path'
import { BUNDLE_PATH, SOURCES_PATH, laneLines } from './build_lane.mjs'

const WRAPPER_LINE = 1
const SOURCE_FILE = /^SF:(.*)$/gm

const [report] = process.argv.slice(2)
const bundle = path.relative(process.cwd(), BUNDLE_PATH)

function fail(message) {
  console.error(message)
  process.exit(1)
}

// An entry's last field is its count: 0, or - for a branch whose block never ran, is not hit.
const hits = (entries) => entries.filter(([, rest]) => !/(^|,)[0-]$/.test(rest)).length
const total = (record, key) => Number(new RegExp(String.raw`^${key}:(\d+)$`, 'm').exec(record)[1])

const records = fs.readFileSync(report, 'utf8').split(/(?<=^end_of_record\n)/m)
const at = records.findIndex(record => [...record.matchAll(SOURCE_FILE)].some(([, file]) => path.resolve(file) === BUNDLE_PATH))
if (at < 0) fail(`${report} holds no record of ${bundle}`)

const lines = laneLines()
const sources = new Map(lines.filter(origin => origin?.source).map(({ source }) => [source, { DA: [], BRDA: [] }]))
const wrapper = []
const scopes = []
for (const [, kind, line, rest] of records[at].matchAll(/^(DA|BRDA):(\d+),(.*)$/gm)) {
  const origin = lines[line - 1]
  if (origin?.source) sources.get(origin.source)[kind].push([origin.line, rest])
  else if (kind === 'BRDA') {
    if (origin?.scope) scopes.push([line, rest])
    else if (Number(line) === WRAPPER_LINE) wrapper.push([line, rest])
    else fail(`${bundle}:${line} holds a branch that maps to no lane source`)
  }
}

const mapped = [...sources].map(([source, { DA, BRDA }]) => [
  'TN:',
  `SF:${path.relative(process.cwd(), source)}`,
  ...DA.map(entry => `DA:${entry.join(',')}`),
  ...BRDA.map(entry => `BRDA:${entry.join(',')}`),
  `BRF:${BRDA.length}`,
  `BRH:${hits(BRDA)}`,
  `LF:${DA.length}`,
  `LH:${hits(DA)}`,
  'end_of_record\n',
].join('\n'))

const branches = [...sources.values()].flatMap(({ BRDA }) => BRDA)
console.log(`${bundle}: ${total(records[at], 'BRH')} of ${total(records[at], 'BRF')} branches, the harness wrapper's ${hits(wrapper)} of ${wrapper.length}, the part scopes' ${hits(scopes)} of ${scopes.length}`)
console.log(`${path.relative(process.cwd(), SOURCES_PATH)}/: ${hits(branches)} of ${branches.length} branches`)
fs.writeFileSync(report, records.toSpliced(at, 1, ...mapped).join(''))
