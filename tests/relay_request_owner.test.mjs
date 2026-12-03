import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const dir = new URL('../plugins/atelier/lane/', import.meta.url)
test('only the relay owner builder writes the command-only sentence', () => {
  const hits = fs.readdirSync(dir).flatMap(f => fs.readFileSync(new URL(f, dir), 'utf8').split('\n').filter(l => l.includes('Change nothing in the files')))
  assert.equal(hits.length, 1)
})
