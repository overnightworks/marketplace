// The line a relay call prints (printer.py): its CRC32, the printer's JSON form, the defaults it leaves off, and the reading of a line into values or a problem.

import { RELAY_SHARED } from './baked.js'

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let crc = n
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  return crc >>> 0
})
// CRC32 over the UTF-8 bytes, as Python's zlib.crc32 computes it for the file the courier wrote.
export function crc32(text) {
  let crc = 0xffffffff
  for (const byte of utf8BytesOf(text)) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8)
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}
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
// The most paths the printer lists of one git answer; the lane's briefs name the cut.
export const PRINTED_PATH_LIMIT = RELAY_SHARED.PRINTED_PATH_LIMIT
// The marker the printer ends a cut error text with.
export const ERROR_CUT_MARKER = RELAY_SHARED.ERROR_CUT_MARKER
// The error front the head is told of a line that failed its CRC twice: aco's own cap on a refusal line.
const HEAD_ERROR_FRONT = 200
// The text cut to the length with the cut marker as its last characters, or whole when it fits.
export const cutTo = (text, length) => text.length > length ? text.slice(0, length - ERROR_CUT_MARKER.length) + ERROR_CUT_MARKER : text

// The first failed command that carries an error text in a relay line that cannot be trusted, read from the printed text itself: its exit and the front of its error.
export function failureSeen(printed) {
  const seen = /"code":([1-9]\d*),"err":"((?:[^"\\]|\\.)+)/.exec(String(printed))
  if (!seen) return ''
  let text = seen[2]
  try { text = JSON.parse(`"${seen[2]}"`) } catch { /* the raw text stays when the escapes do not parse */ }
  return `; its first failed command exited ${seen[1]} with the error ${cutTo(text, HEAD_ERROR_FRONT)}`
}

// What a relay line leaves off: the value a key holds when it reports nothing (printer.py declares them per step). Copying agents tidy such values away,
// so the printer never prints them and the reader puts them back once the CRC passed.
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
// The workflow runtime's context may lack structuredClone, so a value of JSON is copied by hand.
const copiedJson = (value) => {
  if (Array.isArray(value)) return value.map(copiedJson)
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, copiedJson(entry)]))
  return value
}
export const relayDefaults = (step) => copiedJson(RELAY_SHARED.defaults[step])
const sameValue = (a, b) => isPlainObject(a) && isPlainObject(b) ? Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => key in b && sameValue(a[key], b[key])) : JSON.stringify(a) === JSON.stringify(b)
// The values as the printer prints them: every entry equal to its declared default is left off, an entry that has defaults of its own key by key; a copier writes such entries back.
export const withoutDefaults = (defaults, values) => Object.fromEntries(Object.entries(values)
  .filter(([key, value]) => !sameValue(defaults[key], value))
  .map(([key, value]) => [key, isPlainObject(value) && isPlainObject(defaults[key]) ? withoutDefaults(defaults[key], value) : value]))
// The values of a line whose CRC passed with the declared defaults under them; an entry that has defaults of its own is completed key by key.
const withDefaults = (defaults, printed) => ({ ...defaults, ...Object.fromEntries(Object.entries(printed).map(([key, value]) => [key, isPlainObject(value) && isPlainObject(defaults[key]) ? withDefaults(defaults[key], value) : value])) })

const RELAY_LINE = /^\{"crc":"([0-9a-f]{8})","v":(.*)\}$/
// The printer sorts checks.open by name and bucket, because the order of the listing decides nothing and a model that
// tidies it must not fail the check: a mismatching line is read again with the list in the printer's order, in the printer's JSON form.
const compareText = (a, b) => Number(a > b) - Number(a < b)
const sortedListing = (values) => {
  const list = values?.checks?.open
  if (!Array.isArray(list)) return values
  const byNameThenBucket = (a, b) => compareText(a?.name, b?.name) || compareText(a?.bucket, b?.bucket)
  return { ...values, checks: { ...values.checks, open: [...list].sort(byNameThenBucket) } }
}
const printerPair = (value, key) => printerText(key) + ':' + printerText(value[key])
const printerText = (value) => {
  if (Array.isArray(value)) return `[${value.map(printerText).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort(compareText).map(key => printerPair(value, key)).join(',')}}`
  return JSON.stringify(value).replace(/[^\x00-\x7f]/g, ch => String.raw`\u` + ch.codePointAt(0).toString(16).padStart(4, '0'))
}
// A model that copies a long line often miscounts the run of closing braces at its end; the CRC accepts only the count the printer wrote.
const withAnyClosingBraces = (text) => {
  let bareLength = text.length
  while (bareLength > 0 && text[bareLength - 1] === '}') bareLength--
  const bare = text.slice(0, bareLength)
  return Array.from({ length: text.length - bare.length + 2 }, (_, count) => bare + '}'.repeat(count))
}

// The head and main commands of the sync and fix steps: head must exit 0, and main (merge-base --is-ancestor) exits 0 or 1.
const gitCommandFailed = (values) => values.head && values.main ? values.head.code !== 0 || ![0, 1].includes(values.main.code) : undefined

// The values of a relay line, or why the line cannot be trusted: checked as text first (shape, CRC32), parsed after.
// A caller stops at the stage of the step that ran the printer, so an unreadable scope line stops at scope, because it
// proves nothing about the push; push is only for a readable line that shows the push failed or the remote lacks the tip.
export function readLine(printed, { step, nonce }) {
  const match = RELAY_LINE.exec((printed || '').trim())
  if (!match) return { problem: 'is not a relay line' }
  const printedPayload = withAnyClosingBraces(match[2]).find(text => crc32(text) === match[1])
  let values
  try { values = JSON.parse(printedPayload ?? match[2]) } catch { return printedPayload === undefined ? { problem: 'fails its CRC check' } : { problem: 'does not hold JSON' } }
  if (printedPayload === undefined && crc32(printerText(sortedListing(withoutDefaults(relayDefaults(step), values)))) !== match[1]) return { problem: 'fails its CRC check' }
  if (values?.nonce !== nonce) return { problem: `carries the nonce ${values?.nonce}, not ${nonce}` }
  values = withDefaults(relayDefaults(step), values)
  if (values.step !== step) return { problem: `carries the step ${values.step}, not ${step}` }
  return { values, commandFailed: gitCommandFailed(values), unreachable: unreachableReason(values) }
}

// Why the ci step could not read GitHub, or '' when it could: a network error or timeout, and the commands the rate limit refused on every try.
function unreachableReason(complete) {
  if (!complete.unreachable?.length) return ''
  const limitedNote = complete.limited?.length ? ` GitHub's rate limit refused ${complete.limited.join(', ')} on every try.` : ''
  return `GitHub is unreachable: ${complete.unreachable.join(', ')} failed with a network error, or timed out, after the retries a network error gets (a timeout is not retried).${limitedNote}`
}
