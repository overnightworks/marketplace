// Holds a branch-coverage floor over the files of an lcov report: usage `node scripts/check_branch_floor.mjs <lcov> <percent> <path>`,
// where <path> is a file or directory (relative to the working directory) whose files the floor covers; the report's SF paths
// are read relative to the working directory too, as node's lcov reporter writes them.
// Below 100 % it first prints one line per line holding branches no test reaches (<file>:<line>, with the branch count when
// several), in file and line order, so a log names what is left to cover.
// A floor only rises: raise <percent> to the printed measurement.
import fs from 'node:fs'
import path from 'node:path'

const [report, floor, covered] = process.argv.slice(2)
const root = path.resolve(covered)
const totals = { found: 0, hit: 0 }
const untaken = new Map()
for (const record of fs.readFileSync(report, 'utf8').split(/^SF:/m).slice(1)) {
  const file = path.resolve(record.split('\n')[0])
  if (file !== root && !file.startsWith(root + path.sep)) continue
  totals.found += Number(/^BRF:(\d+)$/m.exec(record)[1])
  totals.hit += Number(/^BRH:(\d+)$/m.exec(record)[1])
  const lines = new Map()
  for (const [, line] of record.matchAll(/^BRDA:(\d+),\d+,\d+,[0-]$/gm)) lines.set(Number(line), (lines.get(Number(line)) ?? 0) + 1)
  untaken.set(path.relative(process.cwd(), file), lines)
}
if (totals.found === 0) {
  console.error(`${report} holds no branches of ${covered}`)
  process.exit(1)
}
if (totals.hit < totals.found) {
  for (const [file, lines] of [...untaken].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const [line, count] of [...lines].sort(([a], [b]) => a - b)) {
      const branches = count > 1 ? ` (${count} branches)` : ''
      console.log(`${file}:${line}${branches}`)
    }
  }
}
const percent = (100 * totals.hit) / totals.found
console.log(`${covered}: ${totals.hit} of ${totals.found} branches, ${percent.toFixed(2)} % (floor ${floor} %)`)
if (percent < Number(floor)) {
  console.error(`${covered} is below its branch-coverage floor of ${floor} %`)
  process.exit(1)
}
