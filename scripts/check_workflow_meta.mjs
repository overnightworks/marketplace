// The Workflow tool refuses a script whose `meta` is not a pure literal
// (string concatenation, a template literal, a name), so a workflow that
// parses fine still cannot start. This walks each meta object token by token
// and accepts only strings, numbers, true/false/null, keys and punctuation.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const META_DECLARATION = 'export const meta = {'
// Each kind of token a pure literal may contain, named so the alternation
// below stays readable; a single regex literal for all of them is unreadable.
// A string holds no control character and only the escapes JSON has, plus \',
// and a key is a name or number followed by a colon, so every token converts to JSON.
const LITERAL_TOKEN_KINDS = {
  whitespace: /\s+/,
  lineComment: /\/\/[^\n]*/,
  singleQuotedString: /'(?:[^'\\\u0000-\u001f]|\\(?:["'\\/bfnrt]|u[0-9a-fA-F]{4}))*'/,
  doubleQuotedString: /"(?:[^"\\\u0000-\u001f]|\\(?:["'\\/bfnrt]|u[0-9a-fA-F]{4}))*"/,
  nameKey: /(?<![\w$])[A-Za-z_$][\w$]*(?=\s*:)/,
  numberKey: /(?<![\w$])(?:0|[1-9]\d*)(?:\.\d+)?(?=\s*:)/,
  number: /-?\d+(?:\.\d+)?/,
  constant: /(?:true|false|null)(?![\w$])/,
  punctuation: /[{}[\],:]/,
}
const LITERAL_TOKEN = new RegExp(
  Object.entries(LITERAL_TOKEN_KINDS).map(([kind, pattern]) => `(?<${kind}>${pattern.source})`).join('|'),
  'y',
)
const NESTING = { '{': 1, '[': 1, '}': -1, ']': -1 }
const SAME_LINE_TRIVIA = /(?:[^\S\n]|\/\/[^\n]*)*/y
const ANY_TRIVIA = /(?:\s|\/\/[^\n]*)*/y
// A binary operator spelled as a word would still extend the initializer.
const STATEMENT_START = /^(?!(?:in|instanceof)\b)[A-Za-z_$]/

/** The script's meta object, read as JSON, or why it is not a pure literal. */
function metaLiteral(source) {
  const declaration = source.indexOf(META_DECLARATION)
  if (declaration < 0) return { problem: `no ${META_DECLARATION} ... }` }
  const objectStart = declaration + META_DECLARATION.length - 1
  const objectEnd = endOfLiteralObject(source, objectStart)
  if (objectEnd.problemAt !== undefined) return { problem: notPureLiteralNear(source, objectEnd.problemAt) }
  if (!endsDeclaration(source, objectEnd.at)) return { problem: notPureLiteralNear(source, objectEnd.at) }
  try {
    return { value: literalValue(source.slice(objectStart, objectEnd.at)) }
  } catch {
    return { problem: 'meta is not a pure literal: it is not a valid object literal' }
  }
}

// The text holds only literal tokens, so it converts to JSON token by token and
// parses without running anything; the bundle, which holds top-level returns, stays unimported.
function literalValue(text) {
  const token = new RegExp(LITERAL_TOKEN)
  const json = []
  for (let match = token.exec(text); match; match = token.exec(text)) {
    const { whitespace, lineComment } = match.groups
    if (whitespace !== undefined || lineComment !== undefined) continue
    json.push(jsonToken(match))
  }
  // JavaScript allows a comma before a closing bracket; JSON does not.
  return JSON.parse(json.filter((piece, index) => !(piece === ',' && ['}', ']'].includes(json[index + 1]))).join(''))
}

function jsonToken(match) {
  const { nameKey, numberKey, singleQuotedString, doubleQuotedString } = match.groups
  if (nameKey !== undefined || numberKey !== undefined) return JSON.stringify(nameKey ?? numberKey)
  if (singleQuotedString !== undefined || doubleQuotedString !== undefined) return jsonString(match[0])
  return match[0]
}

function jsonString(quoted) {
  return `"${quoted.slice(1, -1).replace(/\\(.)|"/g, jsonStringPiece)}"`
}

// JSON has no \' escape, and a bare double quote needs one.
function jsonStringPiece(piece, escaped) {
  if (escaped === "'") return "'"
  if (piece === '"') return String.raw`\"`
  return piece
}

/** Returns why the script's meta is not a pure literal, or null when it is. */
export function metaLiteralProblem(source) {
  return metaLiteral(source).problem ?? null
}

/** Returns why the script's `meta.name` is not its file stem, or null when it is or when the literal check reports the meta. */
export function metaNameProblem(source, stem) {
  const { value } = metaLiteral(source)
  if (value === undefined) return null
  const { name } = value
  return name === stem ? null : `meta.name ${JSON.stringify(name)} differs from the file stem ${JSON.stringify(stem)}`
}

function endOfLiteralObject(source, openingBrace) {
  const token = new RegExp(LITERAL_TOKEN)
  token.lastIndex = openingBrace
  let depth = 0
  do {
    const at = token.lastIndex
    const match = token.exec(source)
    if (!match) return { problemAt: at }
    depth += NESTING[match[0]] ?? 0
  } while (depth > 0)
  return { at: token.lastIndex }
}

// After the object only a semicolon, the end of the file, or a line break into
// a new statement may follow; anything else would extend the initializer.
function endsDeclaration(source, objectEnd) {
  const next = stickyMatchEnd(SAME_LINE_TRIVIA, source, objectEnd)
  if (next === source.length || source[next] === ';') return true
  if (source[next] !== '\n') return false
  const statement = stickyMatchEnd(ANY_TRIVIA, source, next)
  return statement === source.length || STATEMENT_START.test(source.slice(statement))
}

/** Where the match of a sticky pattern that may match nothing, starting at `from`, ends. */
function stickyMatchEnd(pattern, source, from) {
  const sticky = new RegExp(pattern)
  sticky.lastIndex = from
  sticky.exec(source)
  return sticky.lastIndex
}

function notPureLiteralNear(source, at) {
  return `meta is not a pure literal near: ${source.slice(at, at + 40)}`
}

function main(files) {
  let failed = false
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8')
    const problems = [metaLiteralProblem(source), metaNameProblem(source, path.basename(file, '.js'))]
    for (const problem of problems.filter(Boolean)) { console.error(`${file}: ${problem}`); failed = true }
  }
  if (!files.length) { console.error('workflow meta check was given no workflow file: 0 files'); return 1 }
  if (!failed) console.log(`workflow meta check passed: ${files.length} files`)
  return failed ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)))
