// The fixtures against the JSON Schema and the format's other rules (REQ-004, REQ-005, REQ-006).
// Test Plan: optimization-capture §4.7.1, optimization-capture §4.7.3, optimization-capture §4.9.4
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Ajv2020, FIX, runFiles, readLinesRaw } from './harnessJournalTestHelpers.mjs'
import { KINDS, buildSchema, SCHEMA_VERSION, TAGS, lineCapOf } from '../src/test/fixtures/journal-reference/kinds.mjs'
import { KNOWN_KINDS, SCHEMA_VERSION as TOOL_VERSION } from './harness-journal.mjs'

const ADDED_KINDS = ['provenance.record', 'provenance.record.fail', 'provenance.read.unnamed', 'chat.archive', 'chat.restore', 'chat.delete', 'chat.link.missing', 'app.stall', 'browser.unresponsive', 'browser.evidence', 'browser.restore', 'app.slowframe', 'app.profile', 'perf.evidence', 'app.storm', 'app.perf', 'app.memory.growth', 'app.cpu.busy']
const truth = JSON.parse(fs.readFileSync(path.join(FIX, 'truth.json'), 'utf8'))
const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, keywords: ['x-cooperate'] })
const validate = ajv.compile(buildSchema())

test('T-U-24.2.09 the schema in each journal is the one the catalogue generates', () => {
  for (const j of ['laptop', 'server']) {
    const onDisk = JSON.parse(fs.readFileSync(path.join(FIX, j, 'schema/events.schema.json'), 'utf8'))
    assert.deepEqual(onDisk, buildSchema())
  }
})

test('T-U-24.2.13 the catalogue, the schema enum, kinds.md and the tool know the same kinds and version', () => {
  const schema = buildSchema()
  assert.deepEqual([...schema.properties.kind.enum].sort(), Object.keys(KINDS).sort())
  // POC-4's kinds plus the additions recorded in Requirements §5.4.
  assert.deepEqual([...KNOWN_KINDS].sort(), [...Object.keys(KINDS), ...ADDED_KINDS].sort())
  assert.equal(TOOL_VERSION, SCHEMA_VERSION)
  const md = fs.readFileSync(path.join(FIX, 'laptop/schema/kinds.md'), 'utf8')
  for (const k of Object.keys(KINDS)) assert.match(md, new RegExp('\\| `' + k.replace(/\./g, '\\.') + '` \\|'), k)
  assert.deepEqual(Object.keys(schema['x-cooperate'].lanes).sort(), Object.keys(KINDS).sort())
})

test('T-U-24.2.13 the tool knows exactly the writer\'s kinds and schema version (src/main/journal/kinds.ts)', async () => {
  const writer = await import('../src/main/journal/kinds.ts')
  assert.deepEqual([...KNOWN_KINDS].sort(), Object.keys(writer.KINDS).sort())
  assert.equal(TOOL_VERSION, writer.SCHEMA_VERSION)
  assert.equal(TOOL_VERSION, writer.buildSchema().properties.v.const)
  assert.deepEqual([...writer.buildSchema().properties.kind.enum].sort(), [...KNOWN_KINDS].sort())
})

test('T-U-24.2.09 every line validates, except exactly the cut-off line and the newer-schema lines', () => {
  const failures = []
  let lines = 0
  for (const j of ['laptop', 'server']) {
    for (const { rel, file } of runFiles(j)) {
      for (const l of readLinesRaw(file)) {
        lines++
        let e
        try { e = JSON.parse(l.text) } catch { failures.push({ j, rel, line: l.lineNo, why: 'parse', last: l.last }); continue }
        if (!validate(e)) failures.push({ j, rel, line: l.lineNo, why: 'schema', id: e.id, errors: ajv.errorsText(validate.errors) })
      }
    }
  }
  assert.ok(lines > 200, `fixtures have ${lines} lines`)
  const parseFails = failures.filter((f) => f.why === 'parse')
  assert.deepEqual(parseFails.map((f) => ({ journal: f.j, file: f.rel, line: f.line, last: f.last })), truth.cutLines.map((c) => ({ journal: c.journal, file: c.file, line: c.line, last: true })))
  const schemaFails = failures.filter((f) => f.why === 'schema')
  assert.deepEqual(schemaFails.map((f) => f.id).sort(), [...truth.newerSchema].sort(), JSON.stringify(schemaFails, null, 1))
})

test('T-U-24.2.09 the newer journal fails schema 1 on every line (its v is 2)', () => {
  for (const { file } of runFiles('newer')) for (const l of readLinesRaw(file)) {
    const e = JSON.parse(l.text)
    assert.equal(e.v, 2)
    assert.equal(validate(e), false)
  }
})

test('T-U-24.2.09 lines are under their kind\'s cap (2 KB, a flag 64 KB), seq strictly increases from 1, ids are unique, parents resolve, tags are listed', () => {
  const ids = new Set(), spans = new Set(), parents = []
  for (const j of ['laptop', 'server']) {
    for (const { rel, file } of runFiles(j)) {
      let seq = 0
      for (const l of readLinesRaw(file)) {
        let e
        try { e = JSON.parse(l.text) } catch { assert.ok(Buffer.byteLength(l.text) + 1 <= 2048); continue }
        assert.ok(Buffer.byteLength(l.text) + 1 <= lineCapOf(e.kind), `${rel}:${l.lineNo} is ${Buffer.byteLength(l.text)} bytes`)
        assert.equal(e.seq, ++seq, `${rel}:${l.lineNo} seq`)
        assert.ok(!ids.has(e.id), `duplicate id ${e.id}`)
        ids.add(e.id)
        assert.ok(rel.includes(e.run), `${e.id} names its own run`)
        if (e.span) spans.add(e.span)
        if (e.parent) parents.push({ id: e.id, parent: e.parent })
        for (const t of e.tags ?? []) assert.ok(TAGS.includes(t), t)
        if ((e.level === 'warn' || e.level === 'error') && KINDS[e.kind]) assert.ok(e.fp, `${e.kind} ${e.id} at ${e.level} has a fingerprint`)
      }
    }
  }
  const dangling = parents.filter((p) => !spans.has(p.parent))
  assert.deepEqual(dangling, [])
})

test('T-U-24.2.09 every kind in the catalogue appears in the fixtures', () => {
  const seen = new Set()
  for (const j of ['laptop', 'server']) for (const { file } of runFiles(j)) for (const l of readLinesRaw(file)) { try { seen.add(JSON.parse(l.text).kind) } catch {} }
  assert.deepEqual(Object.keys(KINDS).filter((k) => !seen.has(k)), [])
})

test('the long flag is kept whole under its own cap and equals the flags file; other kinds are still cut at 2 KB', () => {
  let flag, cut
  for (const { file } of runFiles('laptop')) for (const l of readLinesRaw(file)) {
    try { const e = JSON.parse(l.text); if (e.kind === 'user.flag' && /^Line 1:/.test(e.data.note)) flag = { e, bytes: Buffer.byteLength(l.text) }; if (e.tags?.includes('truncated')) cut = { e, bytes: Buffer.byteLength(l.text) } } catch {}
  }
  assert.ok(flag, 'the long flag exists')
  assert.ok(flag.bytes > 2048 && !flag.e.tags?.includes('truncated'), 'over 2 KB, not cut')
  const md = fs.readFileSync(path.join(FIX, 'laptop/flags/2026-12-10.md'), 'utf8')
  const quoted = md.split('\n').filter((l) => /^> Line \d+:/.test(l)).map((l) => l.slice(2)).join('\n')
  assert.equal(quoted, flag.e.data.note, 'the event holds the whole note')
  assert.ok(md.includes(flag.e.id))
  assert.equal(cut.e.kind, 'log.error')
  assert.ok(cut.bytes + 1 <= 2048)
})

test('T-U-24.2.21 JSONL output: each line minus `merge` and `marks` is its source line, and validates (REQ-050 AC9)', async () => {
  const { run } = await import('./harnessJournalTestCommands.mjs')
  const source = new Map()
  for (const j of ['laptop', 'server']) for (const { file } of runFiles(j)) for (const l of readLinesRaw(file)) { try { const e = JSON.parse(l.text); source.set(e.id, l.text) } catch {} }
  const out = run(['fixtures/server', 'fixtures/laptop', '--format', 'jsonl']).stdout.split('\n').filter(Boolean).filter((l) => !l.startsWith('{"finding":'))
  assert.equal(out.length, source.size)
  out.forEach((line, i) => {
    const { merge, marks, ...e } = JSON.parse(line)
    void marks
    assert.equal(merge.n, i + 1)
    assert.equal(JSON.stringify(e), source.get(e.id), e.id)
    if (!truth.newerSchema.includes(e.id)) assert.ok(validate(e), e.id)
  })
})
