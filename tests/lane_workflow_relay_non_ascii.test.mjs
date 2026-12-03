// A relay line that carries a non-ASCII git error: the reader accepts it as printed, as a copier unescapes it and with the defaults a copier writes back, and the printer's commands speak English.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLane, resumeArgs, reachesTheEnd, unchangedFix, satisfied, tidy, copiedWith, noWait } from './lane_workflow_harness.mjs'

const GERMAN_ERROR = 'merge-tree: HEAD^2 - nichts was wir zusammenführen können'
const ENGLISH_ERROR = 'merge-tree: HEAD^2 - not something we can merge'
const lane = { ...resumeArgs, foldIn: [tidy] }
const fixAnswer = (extra) => ({ ...reachesTheEnd, 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)], merge_tree_code: 1, ...extra } })
const withDefaultsWritten = copiedWith(values => ({ ...values, remote: { code: 0, ...values.remote } }))
const copiedUnescaped = copiedWith(values => values)

for (const [what, edit] of [
  ['as printed', undefined],
  ['with the escape written as the character', copiedUnescaped],
  ['with the defaults of an entry written back', withDefaultsWritten],
]) {
  test(`relay-non-ascii: a fix line with a non-ASCII git error is accepted ${what}`, async () => {
    const { result } = await runLane(lane, fixAnswer({ merge_tree_error: GERMAN_ERROR, edit }), noWait)
    assert.doesNotMatch(result.reason ?? '', /fails its CRC check/)
  })
}

test('relay-non-ascii: the printer runs git with the C locale, so its error line stays English ASCII', async () => {
  let printed
  await runLane(lane, fixAnswer({ merge_tree_error: ENGLISH_ERROR, merge_tree_error_localized: GERMAN_ERROR, edit: (line) => { printed = line; return line } }), noWait)
  assert.ok(printed.includes(ENGLISH_ERROR), printed)
  assert.match(printed, /^[\x00-\x7f]*$/)
})
