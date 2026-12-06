import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const dir = new URL('../plugins/atelier/lane/', import.meta.url)
test('only the relay owner builder writes the command-only sentence', () => {
  const files = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).filter(f => fs.readFileSync(new URL(f, dir), 'utf8').includes('Change nothing in the files'))
  assert.deepEqual(files, ['relay.js'])
  const hits = fs.readFileSync(new URL('relay.js', dir), 'utf8').split('\n').filter(l => l.includes('Change nothing in the files'))
  assert.equal(hits.length, 1)
})
