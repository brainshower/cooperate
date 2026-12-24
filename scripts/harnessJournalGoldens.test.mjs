// Every golden command's output equals its file under golden/ (REQ-050 AC8: byte-identical).
// The fixture tree must be unchanged afterwards (REQ-048 AC3: never writes into a journal).
// Test Plan: optimization-capture §4.7
import { test } from 'vitest'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { commands, produce } from './harnessJournalTestCommands.mjs'
import { recordedGolden, referenceDifferences } from './harnessJournalReference.mjs'
import { FIX, treeHash } from './harnessJournalTestHelpers.mjs'

const G = fileURLToPath(new URL('./fixtures/harness-journal/', import.meta.url))
const before = treeHash(FIX)

// The Test Plan row each golden implements (§4.7).
const rowOf = (name) => name === 'help.txt' ? 'T-U-24.2.16'
  : name.startsWith('summary') ? 'T-U-24.2.29'
    : name.startsWith('by-') ? 'T-U-24.2.18'
      : name.endsWith('.html') ? 'T-U-24.2.28'
        : name.endsWith('.jsonl') ? 'T-U-24.2.21'
          : name.startsWith('findings') ? 'T-U-24.2.26' : 'T-U-24.2.20'

for (const [name, cmd] of Object.entries(commands())) {
  test(`${rowOf(name)} golden ${name}`, () => {
    const r = produce(name, cmd)
    assert.equal(r.code, 0, r.stderr)
    if (r.files) {
      const want = fs.readdirSync(path.join(G, name)).sort()
      assert.deepEqual(Object.keys(r.files).sort(), want)
      for (const f of want) assert.equal(r.files[f], fs.readFileSync(path.join(G, name, f), 'utf8'), `${name}/${f}`)
    } else assert.equal(r.stdout, fs.readFileSync(path.join(G, name), 'utf8'))
  })
}

test('T-U-24.2.20 running the same command twice gives the same bytes', () => {
  const a = produce('full.md', commands()['full.md']).stdout
  const b = produce('full.md', commands()['full.md']).stdout
  assert.equal(a, b)
})

test('T-I-24.2.02 the fixture journals are unchanged after every command', () => {
  assert.equal(treeHash(FIX), before)
})

test('T-U-24.2.35 keeps every golden byte-identical to POC-4 but those a §5.4 row changed, and holds the recorded reader differences', () => {
  const original = JSON.parse(fs.readFileSync(new URL('../src/test/fixtures/journal-reference/golden-hashes.json', import.meta.url), 'utf8'))
  const files = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name))).sort()
  const differences = referenceDifferences()
  for (const name of new Set([...Object.keys(original), ...files(G)])) {
    const current = path.join(G, name)
    if (!Object.hasOwn(original, name) || !fs.existsSync(current)) {
      differences.push(name)
      continue
    }
    const bytes = fs.readFileSync(current)
    if (createHash('sha256').update(bytes).digest('hex') !== original[name] && !recordedGolden(name, bytes)) differences.push(name)
  }
  assert.deepEqual(differences, [], 'Each POC-4 difference requires a Requirements §5.4 disposition')
})

test('T-U-24.2.35 prove-fail: a golden changed with no §5.4 row, or a recorded one changed again, is a difference', () => {
  const help = fs.readFileSync(path.join(G, 'help.txt'))
  assert.equal(recordedGolden('help.txt', help), true)
  assert.equal(recordedGolden('help.txt', Buffer.concat([help, Buffer.from('one more line\n')])), false)
  assert.equal(recordedGolden('findings.jsonl', fs.readFileSync(path.join(G, 'findings.jsonl'))), false, 'findings.jsonl has no §5.4 row')
})
