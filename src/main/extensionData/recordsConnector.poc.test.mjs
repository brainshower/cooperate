import {it} from 'vitest'
import process from 'node:process'
// The records engine: the extension's own records, as CoOperate keeps them in the item folder.
// These tests are written against what the engine guarantees, not how this stand-in does it:
// CoOperate's real data layer replaces kit/records-connector.mjs, and must pass every test here
// through `make` below. Normal use first, then what people really leave in the folder, then
// failures, then long random sequences checked against a simple model.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, chmodSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { recordsConnector } from './recordsConnector.ts'
import { sourceText } from '../sources/fileSafety.ts'
import { fileDiff } from '../../test/fileDiff.ts'

// The engine's messages, read from the English resources.
const say = (key, params) => sourceText({ key: 'sources:records.' + key, params })

// The one place the engine is made. Point this at the real data layer to test it.
let tick = 0
const clock = () => new Date(Date.parse('2026-11-25T09:00:00Z') + 1000 * tick++).toISOString()
const make = (dir, kinds = KINDS, opts = {}) => recordsConnector(dir, kinds, { now: clock, ...opts })

const KINDS = {
  note: { fields: {
    title: { type: 'text', required: true },
    colour: { type: 'choice', allowed: ['yellow', 'blue'] },
    size: { type: 'number', min: 1, max: 5, whole: true },
    due: { type: 'date' },
    done: { type: 'yesno' },
    tags: { type: 'list' },
    text: { type: 'markdown' },
    amount: { type: 'number' },
  } },
  tick: { fields: { note: { type: 'text', required: true } } },
}

function test(name, opts, fn) {
  if (typeof opts === 'function') { fn = opts; opts = {} }
  it.skipIf(opts.skip)(name, async () => {
    const work=mkdtempSync(join(tmpdir(),'source-poc-'))
    try {await fn(work)} finally { try { chmodSync(join(work,'records'),0o755) } catch { /* The case may never have created this folder. */ } rmSync(work,{recursive:true,force:true}) }
  }, 120_000)
}

const R = (w) => join(w, 'records')
// Every file in the records folder, hidden ones included, with its text.
const onDisk = (w) => existsSync(R(w)) ? Object.fromEntries(readdirSync(R(w)).sort().map(f => [f, statSync(join(R(w), f)).isFile() ? readFileSync(join(R(w), f), 'utf8') : '<folder>'])) : {}
const put = (w, file, text) => { mkdirSync(R(w), { recursive: true }); writeFileSync(join(R(w), file), text) }
const rec = (kind, id, fields = {}, body = '') => `---\nkind: ${kind}\nid: ${id}\n${Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}${Object.keys(fields).length ? '\n' : ''}created: 2026-11-01T00:00:00.000Z\nupdated: 2026-11-01T00:00:00.000Z\n---\n${body}`
// A refused write: the right code, and every file in the folder exactly as it was.
async function refused(w, p, code, check) {
  const was = onDisk(w)
  await assert.rejects(p, (e) => { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); if (check) check(e); return true })
  assert.deepEqual(onDisk(w), was, 'the records folder is untouched')
}
const ids = async (c, kind) => (await c.read(kind ? { kind } : {})).map(r => r.id)

// ---- 1. Normal use ----------------------------------------------------------------------------
await test('an item with no records folder reads as no records, with no problems', async (w) => {
  const c = make(w)
  assert.deepEqual(await c.read(), []); assert.deepEqual(await c.check(), []); assert.deepEqual(c.snapshot(), {})
})
await test('an add creates the folder and one file named by the id, with what CoOperate keeps', async (w) => {
  const c = make(w, KINDS, { actor: { kind: 'user' } })
  await c.write([{ op: 'add', kind: 'note', id: 'note_a', fields: { title: 'Buy milk' }, body: 'Semi-skimmed.\n' }])
  assert.deepEqual(Object.keys(onDisk(w)), ['note_a.md'])
  const [r] = await c.read()
  assert.equal(r.id, 'note_a'); assert.equal(r.kind, 'note'); assert.deepEqual(r.fields, { title: 'Buy milk' }); assert.equal(r.body, 'Semi-skimmed.\n')
  assert.ok(r.created && r.created === r.updated)
  // The whole file, as CoOperate writes a record: its kind and id, the fields, when it was added
  // and changed and by whom, then the body.
  assert.equal(onDisk(w)['note_a.md'], `---\nkind: note\nid: note_a\ntitle: Buy milk\ncreated: ${r.created}\nupdated: ${r.created}\nupdatedBy:\n  kind: user\n---\nSemi-skimmed.\n`)
  assert.match(r.created, /^2026-11-25T09:00:\d\d\.000Z$/)
})
await test('an add without an id gets one made from its kind', async (w) => {
  const c = make(w); const r = await c.write([{ op: 'add', kind: 'note', fields: { title: 'X' } }])
  assert.equal(r.changed.length, 1); assert.match(r.changed[0], /^note_[0-9a-f]{6}$/); assert.deepEqual(await ids(c), r.changed)
})
await test('records read oldest first, ties by id, and can be read by kind', async (w) => {
  const c = make(w)
  await c.write([{ op: 'add', kind: 'note', id: 'n2', fields: { title: 'second' } }])
  await c.write([{ op: 'add', kind: 'note', id: 'n1', fields: { title: 'third' } }, { op: 'add', kind: 'tick', id: 't1', fields: { note: 'n1' } }])
  put(w, 'n0.md', rec('note', 'n0', { title: 'first' }))
  assert.deepEqual(await ids(c), ['n0', 'n2', 'n1', 't1'])
  assert.deepEqual(await ids(c, 'tick'), ['t1']); assert.deepEqual(await ids(c, 'note'), ['n0', 'n2', 'n1'])
})
await test('a set changes only the fields it names, keeps when it was added, and leaves other records byte for byte', async (w) => {
  const c = make(w)
  await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', colour: 'blue' }, body: 'body A' }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])
  const before = onDisk(w); const [a0] = await c.read()
  await c.write([{ op: 'set', id: 'a', fields: { colour: 'yellow', size: 3 } }])
  const [a] = await c.read()
  assert.deepEqual(a.fields, { title: 'A', colour: 'yellow', size: 3 }); assert.equal(a.body, 'body A')
  assert.equal(a.created, a0.created); assert.ok(a.updated > a0.updated)
  assert.equal(onDisk(w)['b.md'], before['b.md'])
  // In a's file, only the two values and its changed time: size is new, so it goes last.
  assert.deepEqual(fileDiff(before['a.md'], onDisk(w)['a.md']), [
    { line: 5, removed: ['colour: blue\n'], added: ['colour: yellow\n'] },
    { line: 7, removed: [`updated: ${a0.updated}\n`], added: [`updated: ${a.updated}\n`] },
    { line: 10, removed: [], added: ['size: 3\n'] },
  ])
})
await test('a set to null takes the field away; taking a required one away is refused', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', size: 2 } }])
  await c.write([{ op: 'set', id: 'a', fields: { size: null } }])
  assert.deepEqual((await c.read())[0].fields, { title: 'A' })
  await refused(w, c.write([{ op: 'set', id: 'a', fields: { title: null } }]), 'contract', (e) => assert.deepEqual(e.details, [{ id: 'a', field: 'title', problem: say('field.required') }]))
})
await test('a set can replace or empty the body; without a body it keeps it', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' }, body: 'old' }])
  await c.write([{ op: 'set', id: 'a', fields: { size: 1 } }]); assert.equal((await c.read())[0].body, 'old')
  await c.write([{ op: 'set', id: 'a', body: 'new' }]); assert.equal((await c.read())[0].body, 'new')
  await c.write([{ op: 'set', id: 'a', body: '' }]); assert.equal((await c.read())[0].body, '')
})
await test('a body that looks like front matter, with --- lines, comes back exactly', async (w) => {
  const body = '---\nkind: tick\nid: fake\n---\n\nText\n---\nmore\r\n---'
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' }, body }])
  const [r] = await c.read(); assert.equal(r.body, body); assert.equal(r.kind, 'note'); assert.equal((await c.read()).length, 1)
})
await test('a remove deletes only that record\'s file', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])
  const b = onDisk(w)['b.md']; await c.write([{ op: 'remove', id: 'a' }])
  assert.deepEqual(onDisk(w), { 'b.md': b })
})
await test('a plan of several steps lands together, and later steps see earlier ones', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'old', fields: { title: 'Old' } }])
  const r = await c.write([{ op: 'add', kind: 'note', id: 'n', fields: { title: 'N' } }, { op: 'set', id: 'n', fields: { size: 4 } }, { op: 'add', kind: 'tick', id: 't', fields: { note: 'n' } }, { op: 'remove', id: 'old' }])
  assert.deepEqual(r.changed, ['n', 'n', 't', 'old'])
  assert.deepEqual((await c.read()).map(x => [x.id, x.fields]), [['n', { title: 'N', size: 4 }], ['t', { note: 'n' }]])
})
await test('an add then a remove of the same record in one plan leaves nothing behind', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }, { op: 'remove', id: 'a' }])
  assert.deepEqual(onDisk(w), {})
})
await test('an empty plan changes nothing', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }]); const was = onDisk(w)
  const r = await c.write([]); assert.deepEqual(r.changed, []); assert.deepEqual(onDisk(w), was)
})
await test('discard leaves everything as it was', async (w) => {
  const c = make(w); const p = await c.prepare([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }]); p.discard()
  assert.deepEqual(onDisk(w), {})
})

// ---- 2. Values come back exactly as they went in ---------------------------------------------
const AWKWARD = ['', ' leading and trailing ', 'line one\nline two\n', 'tab\there', 'quote " and \' and `', 'colon: value', '# not a comment', '- not a list', '[not, a, list]', '{not: a map}',
  'no', 'yes', 'on', 'off', 'true', 'null', '~', '12:30', '0123', '1e3', '0x1F', '2026-11-25', '---', '...', '&anchor', '*alias', '!tag', '%directive', '@at', '|', '>', 'é ü ß 中文 🙂', 'x'.repeat(10000)]
await test('awkward text values come back exactly, each as text', async (w) => {
  const c = make(w)
  await c.write(AWKWARD.map((t, i) => ({ op: 'add', kind: 'note', id: `n${String(i).padStart(2, '0')}`, fields: { title: t, text: t } })))
  const back = await c.read()
  assert.deepEqual(back.map(r => r.fields.title), AWKWARD); assert.deepEqual(back.map(r => r.fields.text), AWKWARD)
  assert.deepEqual(await c.check(), [])
})
await test('numbers, yes/no, dates and lists come back as the same type and value', async (w) => {
  const c = make(w)
  const vals = [{ amount: 0 }, { amount: -0.5 }, { amount: 1e21 }, { amount: 0.1 + 0.2 }, { amount: Number.MAX_SAFE_INTEGER }, { done: true }, { done: false }, { due: '2024-02-29' }, { tags: [] }, { tags: ['a', 'no', '1', 'x, y'] }, { size: 5 }]
  await c.write(vals.map((f, i) => ({ op: 'add', kind: 'note', id: `v${String(i).padStart(2, '0')}`, fields: { title: 't', ...f } })))
  assert.deepEqual((await c.read()).map(r => { const rest = {...r.fields}; delete rest.title; return rest }), vals)
})

// ---- 3. Files as people really leave them ---------------------------------------------------
await test('a record written by hand reads: CRLF, a byte-order mark, no newline at the end, YAML comments, quoted values', async (w) => {
  put(w, 'crlf.md', '---\r\nkind: note\r\nid: crlf\r\ntitle: Windows\r\ncreated: "1"\r\n---\r\nBody\r\n')
  put(w, 'bom.md', '﻿---\nkind: note\nid: bom\ntitle: Notepad\ncreated: "2"\n---\n')
  put(w, 'bare.md', '---\nkind: note\nid: bare\ntitle: "No end"\ncreated: "3"\n---')
  put(w, 'comment.md', '---\n# typed by hand\nkind: note # the kind\nid: \'comment\'\ntitle: With a comment\ncreated: "4"\n---\n')
  const c = make(w)
  assert.deepEqual((await c.read()).map(r => [r.id, r.fields.title]), [['crlf', 'Windows'], ['bom', 'Notepad'], ['bare', 'No end'], ['comment', 'With a comment']])
  assert.deepEqual(await c.check(), [])
})
await test('a hand-written record can be changed, and the change is checked like any other', async (w) => {
  put(w, 'bom.md', '﻿---\r\nkind: note\r\nid: bom\r\ntitle: Notepad\r\ncreated: "2"\r\n---\r\nKeep me\r\n')
  const c = make(w); await c.write([{ op: 'set', id: 'bom', fields: { size: 2 } }])
  const [r] = await c.read(); assert.deepEqual(r.fields, { title: 'Notepad', size: 2 }); assert.equal(r.body, 'Keep me\r\n')
  // A record file is CoOperate's own: a change writes its header in CoOperate's layout (no
  // byte-order mark, LF), and the body byte for byte.
  assert.equal(onDisk(w)['bom.md'], `---\nkind: note\nid: bom\ntitle: Notepad\ncreated: "2"\nsize: 2\nupdated: ${r.updated}\nupdatedBy:\n  kind: agent\n---\nKeep me\r\n`)
  await refused(w, c.write([{ op: 'set', id: 'bom', fields: { size: 9 } }]), 'contract')
})
await test('a number id written by hand is the same record as its text', async (w) => {
  put(w, '42.md', '---\nkind: note\nid: 42\ntitle: Number\ncreated: "1"\n---\n')
  const c = make(w); await c.write([{ op: 'set', id: '42', fields: { size: 1 } }])
  assert.deepEqual((await c.read())[0].fields, { title: 'Number', size: 1 })
  await refused(w, c.write([{ op: 'add', kind: 'note', id: '42', fields: { title: 'again' } }]), 'duplicate')
})
await test('what isn\'t a record file is left alone: hidden files, leftovers, other files and folders', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  put(w, '.DS_Store', 'binary'); put(w, '.a.md.1234.tmp', 'half written'); put(w, 'readme.txt', 'notes'); put(w, 'a.md.bak', 'old')
  mkdirSync(join(R(w), 'folder.md')); mkdirSync(join(R(w), 'sub')); writeFileSync(join(R(w), 'sub', 'b.md'), rec('note', 'b', { title: 'B' }))
  assert.deepEqual(await ids(c), ['a']); assert.deepEqual(await c.check(), []); assert.deepEqual(Object.keys(c.snapshot()), ['a'])
  await c.write([{ op: 'set', id: 'a', fields: { size: 1 } }, { op: 'add', kind: 'note', id: 'c', fields: { title: 'C' } }])
  assert.deepEqual(await ids(c), ['a', 'c'])
  for (const f of ['.DS_Store', '.a.md.1234.tmp', 'readme.txt', 'a.md.bak']) assert.ok(existsSync(join(R(w), f)), `${f} is still there`)
})
await test('a file that isn\'t a record is a problem named by its file; the others read and can change', async (w) => {
  const broken = {
    'empty.md': '', 'plain.md': 'Just some notes', 'unclosed.md': '---\nkind: note\nid: u\ntitle: x\n', 'badyaml.md': '---\nkind: [note\n---\n',
    'scalar.md': '---\njust text\n---\n', 'list.md': '---\n- a\n- b\n---\n', 'noid.md': '---\nkind: note\ntitle: No id\n---\n', 'nokind.md': '---\nid: nokind\ntitle: No kind\n---\n',
    'listid.md': '---\nkind: note\nid: [a, b]\ntitle: x\n---\n', 'dupkey.md': '---\nkind: note\nid: d\nid: e\ntitle: x\n---\n',
  }
  for (const [f, t] of Object.entries(broken)) put(w, f, t)
  put(w, 'good.md', rec('note', 'good', { title: 'Good' }))
  const c = make(w)
  assert.deepEqual(await ids(c), ['good'])
  const problems = await c.check()
  assert.deepEqual(problems.map(p => p.id).sort(), Object.keys(broken).sort())
  for (const p of problems) assert.ok(typeof p.problem === 'string' && p.problem.length > 5, `${p.id} says what's wrong`)
  await c.write([{ op: 'set', id: 'good', fields: { size: 1 } }]); assert.equal((await c.read())[0].fields.size, 1)
  await refused(w, c.write([{ op: 'set', id: 'nokind', fields: { size: 1 } }]), 'not-found')
})
await test('a record of a kind the extension doesn\'t have, or with a field it doesn\'t have, is a problem', async (w) => {
  put(w, 'x.md', rec('sticker', 'x', { title: 'X' })); put(w, 'y.md', rec('note', 'y', { title: 'Y', mood: 'happy' }))
  const c = make(w)
  assert.deepEqual((await c.check()).map(p => [p.id, p.field ?? null]).sort(), [['x', null], ['y', 'mood']])
})
await test('two files with the same id, in any case, are both problems, and neither can be changed by that id', async (w) => {
  put(w, 'a.md', rec('note', 'same', { title: 'A' })); put(w, 'b.md', rec('note', 'SAME', { title: 'B' })); put(w, 'c.md', rec('note', 'other', { title: 'C' }))
  const c = make(w)
  const p = await c.check(); assert.deepEqual(p.map(x => x.id).sort(), ['a.md', 'b.md'])
  assert.ok(p.every(x => /same id/i.test(x.problem)), 'each problem says the id is used twice')
  await refused(w, c.write([{ op: 'set', id: 'same', fields: { size: 1 } }]), 'invalid-plan')
  await refused(w, c.write([{ op: 'remove', id: 'SAME' }]), 'invalid-plan')
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'Same', fields: { title: 'x' } }]), 'duplicate')
  await c.write([{ op: 'set', id: 'other', fields: { size: 1 } }])
})
await test('a file named differently from its id is the record its id says', async (w) => {
  put(w, 'renamed by hand.md', rec('note', 'real', { title: 'R' }))
  const c = make(w); await c.write([{ op: 'set', id: 'real', fields: { size: 2 } }])
  assert.deepEqual(Object.keys(onDisk(w)), ['renamed by hand.md']); assert.equal((await c.read())[0].fields.size, 2)
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'REAL', fields: { title: 'x' } }]), 'duplicate')
})
await test('a record file that can\'t be opened is a problem; the others read and can change', { skip: process.getuid?.() === 0 }, async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])
  chmodSync(join(R(w), 'b.md'), 0o000)
  try {
    assert.deepEqual(await ids(c), ['a']); assert.deepEqual((await c.check()).map(p => p.id), ['b.md'])
    assert.doesNotThrow(() => c.snapshot())
    await c.write([{ op: 'set', id: 'a', fields: { size: 1 } }]); assert.equal((await c.read())[0].fields.size, 1)
  } finally { chmodSync(join(R(w), 'b.md'), 0o644) }
})

// ---- 4. Plans that are refused, with nothing written ---------------------------------------
await test('a plan that isn\'t a list of known steps is invalid-plan', async (w) => {
  const c = make(w)
  for (const plan of [null, {}, 'add', [null], [{}], [{ op: 'upsert', id: 'a' }], [{ op: 'add', kind: 'sticker', fields: {} }], [{ op: 'add', fields: { title: 'no kind' } }]])
    await refused(w, c.write(plan), 'invalid-plan')
})
await test('an id that can\'t be a file name on every computer is refused', async (w) => {
  const c = make(w)
  for (const id of ['', '../x', 'a/b', 'a\\b', '.hidden', '-dash', 'a b', 'a.b', 'é', 'a:b', 'CON', 'con', 'Nul', 'PRN', 'aux', 'COM1', 'lpt9', 'x'.repeat(101), 7, ['a']])
    await refused(w, c.write([{ op: 'add', kind: 'note', id, fields: { title: 'x' } }]), 'invalid-plan', (e) => assert.ok(e.message.length > 10))
  await c.write([{ op: 'add', kind: 'note', id: 'x'.repeat(100), fields: { title: 'longest' } }, { op: 'add', kind: 'note', id: 'console', fields: { title: 'not reserved' } }, { op: 'add', kind: 'note', id: 'COM10', fields: { title: 'not reserved' } }])
})
await test('each id refusal says which id and why: not a file name, a device name, or too long', async (w) => {
  const c = make(w)
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a b', fields: { title: 'x' } }]), 'invalid-plan', e => assert.equal(e.message, say('badId', { id: 'a b' })))
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'Nul', fields: { title: 'x' } }]), 'invalid-plan', e => assert.equal(e.message, say('deviceName', { id: 'Nul' })))
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'x'.repeat(101), fields: { title: 'x' } }]), 'invalid-plan', e => assert.equal(e.message, say('idTooLong', { max: 100, length: 101 })))
})
await test('what CoOperate keeps can\'t be set, on an add or a set', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  for (const k of ['kind', 'id', 'created', 'updated', 'updatedBy']) {
    await refused(w, c.write([{ op: 'add', kind: 'note', id: 'b', fields: { title: 'B', [k]: 'x' } }]), 'invalid-plan')
    await refused(w, c.write([{ op: 'set', id: 'a', fields: { [k]: 'x' } }]), 'invalid-plan')
  }
})
await test('a step for a record that isn\'t there is not-found, and so is one after its remove', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  await refused(w, c.write([{ op: 'set', id: 'zz', fields: { size: 1 } }]), 'not-found')
  await refused(w, c.write([{ op: 'remove', id: 'zz' }]), 'not-found')
  await refused(w, c.write([{ op: 'remove', id: 'a' }, { op: 'remove', id: 'a' }]), 'not-found')
  await refused(w, c.write([{ op: 'remove', id: 'a' }, { op: 'set', id: 'a', fields: { size: 1 } }]), 'not-found')
})
await test('a step can\'t reach a record of another kind', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  await refused(w, c.write([{ op: 'remove', kind: 'tick', id: 'a' }]), 'invalid-plan')
  await refused(w, c.write([{ op: 'set', kind: 'tick', id: 'a', fields: { note: 'x' } }]), 'invalid-plan')
})
await test('a remove then an add of the same id in one plan is refused as a duplicate', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  await refused(w, c.write([{ op: 'remove', id: 'a' }, { op: 'add', kind: 'note', id: 'a', fields: { title: 'again' } }]), 'duplicate')
})
await test('every value is checked against its kind, every problem is listed, and nothing is written', async (w) => {
  const c = make(w)
  const bad = { colour: 'red', size: 0, due: '2026-02-30', done: 'yes', tags: 'a, b', text: 5, amount: '3' }
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', ...bad } }]), 'contract', (e) => {
    assert.deepEqual(e.details.map(d => d.field).sort(), Object.keys(bad).sort())
  })
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: {} }]), 'contract', (e) => assert.deepEqual(e.details, [{ id: 'a', field: 'title', problem: say('field.required') }]))
})
await test('dates are real days written as YYYY-MM-DD', async (w) => {
  const c = make(w)
  for (const due of ['2026-02-29', '2026-2-3', '2026-13-01', '2026-00-10', '26-11-25', '2026-11-25T10:00', ' 2026-11-25', 20261125, new Date('2026-11-25'), true])
    await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', due } }]), 'contract')
  await c.write([{ op: 'add', kind: 'note', id: 'leap', fields: { title: 'A', due: '2024-02-29' } }, { op: 'add', kind: 'note', id: 'edge', fields: { title: 'B', due: '9999-12-31' } }])
})
await test('numbers must be finite, whole when asked, and within their range', async (w) => {
  const c = make(w)
  for (const size of [NaN, Infinity, -Infinity, '3', 2.5, 0, 6, -1, false]) await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', size } }]), 'contract')
  for (const amount of [NaN, Infinity, '1', {}, []]) await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', amount } }]), 'contract')
  await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', size: 1 } }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B', size: 5 } }])
})
// A choice in another case is the allowed value (Matt, 2026-11-28): recordsChoices.cases.mjs.
await test('a choice must be one of its values', async (w) => {
  const c = make(w)
  for (const colour of ['Yellowish', 'yell ow', 'red', '', ['yellow'], 1]) await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', colour } }]), 'contract')
})
await test('text, lists and yes/no must be their type', async (w) => {
  const c = make(w)
  for (const f of [{ title: 5 }, { title: ['a'] }, { title: { a: 1 } }, { title: 'x', tags: 'a' }, { title: 'x', tags: { 0: 'a' } }, { title: 'x', done: 1 }, { title: 'x', done: 'no' }, { title: 'x', text: false }])
    await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: f }]), 'contract')
})
await test('a field the kind doesn\'t have is refused', async (w) => {
  const c = make(w)
  await refused(w, c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A', mood: 'happy' } }]), 'contract', (e) => assert.deepEqual(e.details, [{ id: 'a', field: 'mood', problem: say('notAField') }]))
})
await test('kinds that are declared wrongly are a contract error, before anything is read or written', async (w) => {
  put(w, 'a.md', rec('note', 'a', { title: 'A' })); const was = onDisk(w)
  for (const kinds of [null, [], { note: null }, { note: {} }, { note: { fields: [] } }, { note: { fields: { t: { type: 'colour' } } } }, { note: { fields: { t: {} } } }, { note: { fields: { c: { type: 'choice' } } } }, { note: { fields: { c: { type: 'choice', allowed: 'a,b' } } } }, { note: { fields: { n: { type: 'number', min: 'one' } } } }, { 'no te': { fields: {} } }])
    assert.throws(() => make(w, kinds), (e) => e.code === 'contract', JSON.stringify(kinds))
  assert.deepEqual(onDisk(w), was)
})

// ---- 5. The check before anything is written, and what can go wrong while writing -------------
await test('verify sees every record\'s text by id, the ids changed and the rows, before anything is written', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  let seen
  await c.write([{ op: 'set', id: 'a', fields: { size: 2 } }, { op: 'add', kind: 'tick', id: 't', fields: { note: 'a' } }], { verify: (texts, changed, extra) => { seen = { texts, changed, rows: extra.rows, disk: onDisk(w) } } })
  assert.deepEqual(Object.keys(seen.texts).sort(), ['a', 't']); assert.match(seen.texts.a, /size: 2/)
  assert.deepEqual(seen.changed, ['a', 't'])
  assert.deepEqual(seen.rows.map(r => [r.id, r.kind, r.fields]).sort(), [['a', 'note', { title: 'A', size: 2 }], ['t', 'tick', { note: 'a' }]])
  assert.deepEqual(Object.keys(seen.disk), ['a.md'], 'nothing was written when verify ran')
})
await test('a verify that fails stops the write, and leaves no temporary files', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  await refused(w, c.write([{ op: 'remove', id: 'a' }], { verify: () => { throw Object.assign(new Error('no'), { code: 'check-failed' }) } }), 'check-failed')
})
await test('records changed between prepare and commit are never written over: edited, added or removed', async (w) => {
  for (const meddle of [(w) => put(w, 'a.md', rec('note', 'a', { title: 'edited elsewhere' })), (w) => put(w, 'z.md', rec('note', 'z', { title: 'new elsewhere' })), (w) => rmSync(join(R(w), 'b.md'))]) {
    rmSync(R(w), { recursive: true, force: true })
    const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])
    const p = await c.prepare([{ op: 'set', id: 'a', fields: { size: 1 } }])
    meddle(w)
    await refused(w, Promise.resolve().then(() => p.commit()), 'changed-since')
  }
})
await test('restore puts every record back exactly: added ones go, removed ones return, changed ones revert', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' }, body: 'x' }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])
  const was = onDisk(w)
  const r = await c.write([{ op: 'set', id: 'a', fields: { size: 3 }, body: 'y' }, { op: 'remove', id: 'b' }, { op: 'add', kind: 'tick', id: 't', fields: { note: 'a' } }])
  r.restore(); assert.deepEqual(onDisk(w), was)
})
await test('restore after someone else changed the records is refused, and changes nothing', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  const r = await c.write([{ op: 'set', id: 'a', fields: { size: 3 } }])
  put(w, 'a.md', rec('note', 'a', { title: 'changed by the user' }))
  await refused(w, Promise.resolve().then(() => r.restore()), 'changed-since')
})
await test('a write that fails part way puts back what it had done, and leaves no temporary files', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }, { op: 'add', kind: 'note', id: 'gone', fields: { title: 'G' } }])
  const p = await c.prepare([{ op: 'set', id: 'a', fields: { size: 2 } }, { op: 'remove', id: 'gone' }, { op: 'add', kind: 'note', id: 'blocked', fields: { title: 'B' } }])
  // A folder appears where the new record's file must go, so that file can't be written.
  mkdirSync(join(R(w), 'blocked.md'))
  const was = onDisk(w)
  await assert.rejects(Promise.resolve().then(() => p.commit()))
  assert.deepEqual(onDisk(w), was, 'every record file is as it was before the write')
})
await test('a failure after the first file is removed restores its original bytes immediately', async w => {
  const c = make(w)
  await c.write([{op:'add',kind:'note',id:'a',fields:{title:'A'}},{op:'add',kind:'note',id:'b',fields:{title:'B'}}])
  const before = onDisk(w)
  const prepared = await c.prepare([{op:'remove',id:'b'},{op:'set',id:'a',fields:{title:'Edited'}}])
  let writes = 0
  assert.throws(() => prepared.commit(undefined, () => {
    if (++writes === 2) {
      assert.equal(existsSync(join(R(w),'b.md')), false)
      throw new Error('observer could not persist the next preimage')
    }
  }), /observer could not persist the next preimage.*Nothing was changed/)
  assert.equal(writes, 2)
  assert.deepEqual(onDisk(w), before)
  assert.equal(existsSync(join(w,'.record-action.pending.json')), false)
})
await test('a write into a records folder that can\'t be changed is refused, and changes nothing', { skip: process.getuid?.() === 0 }, async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  chmodSync(R(w), 0o555)
  try {
    const was = onDisk(w)
    await assert.rejects(c.write([{ op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }, { op: 'set', id: 'a', fields: { size: 1 } }]))
    assert.deepEqual(onDisk(w), was)
  } finally { chmodSync(R(w), 0o755) }
})
await test('a change to one record among many writes only that record\'s file, quickly', async (w) => {
  const c = make(w)
  const MANY = Number(process.env.RECORDS_MANY ?? 1500)
  await c.write(Array.from({ length: MANY }, (_, i) => ({ op: 'add', kind: 'note', id: `n${i}`, fields: { title: `Note ${i}`, size: 1 + (i % 5) } })))
  const was = onDisk(w); const t0 = Date.now()
  const mid = `n${Math.floor(MANY / 2)}`
  await c.write([{ op: 'set', id: mid, fields: { size: 2 } }])
  const ms = Date.now() - t0; const now = onDisk(w)
  assert.deepEqual(Object.keys(now).filter(f => now[f] !== was[f]), [`${mid}.md`])
  assert.ok(ms < 5000, `took ${ms} ms`)
  assert.equal((await c.read()).length, MANY)
})

await test('two windows writing the same records at once: the second is refused, and nothing is lost', async (w) => {
  const a = make(w), b = make(w); await a.write([{ op: 'add', kind: 'note', id: 'n', fields: { title: 'N' } }])
  const pa = await a.prepare([{ op: 'set', id: 'n', fields: { size: 1 } }]), pb = await b.prepare([{ op: 'add', kind: 'note', id: 'm', fields: { title: 'M' } }])
  pa.commit()
  await refused(w, Promise.resolve().then(() => pb.commit()), 'changed-since')
  assert.deepEqual((await a.read()).map(r => [r.id, r.fields.size ?? null]), [['n', 1]])
  await b.write([{ op: 'add', kind: 'note', id: 'm', fields: { title: 'M' } }]); assert.deepEqual(await ids(a), ['n', 'm'])
})
await test('a long body comes back exactly', async (w) => {
  const body = Array.from({ length: 20000 }, (_, i) => `Line ${i}: ${'é🙂'.repeat(i % 7)}`).join('\n')
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' }, body }]); assert.equal((await c.read())[0].body, body)
})
await test('one plan can change records of both kinds, each step naming its own kind', async (w) => {
  const c = make(w); await c.write([{ op: 'add', kind: 'note', id: 'n', fields: { title: 'N' } }, { op: 'add', kind: 'tick', id: 't', fields: { note: 'n' } }])
  await c.write([{ op: 'set', kind: 'note', id: 'n', fields: { size: 2 } }, { op: 'remove', kind: 'tick', id: 't' }, { op: 'add', kind: 'tick', id: 't2', fields: { note: 'n' } }])
  assert.deepEqual((await c.read()).map(r => [r.kind, r.id]), [['note', 'n'], ['tick', 't2']])
})

// ---- 6. Random sequences, checked against a simple model -------------------------------------
// Each step is a plan of one to four random steps, some of them wrong on purpose. After each
// step the records must be what the model says: a refused plan changes nothing at all; an
// accepted one changes exactly what it said. Now and then the last write is undone.
const SEED = Number(process.env.SEED ?? 1), RUNS = Number(process.env.RECORD_RUNS ?? 20), STEPS = Number(process.env.STEPS ?? 25)
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
await test(`random plans: ${RUNS} sequences of ${STEPS}, every result as a simple model says`, async (w) => {
  let steps = 0
  for (let run = 0; run < RUNS; run++) {
    rmSync(R(w), { recursive: true, force: true })
    const rand = rng(SEED * 1000 + run); const pick = (a) => a[Math.floor(rand() * a.length)]
    const c = make(w); let model = new Map(); const undo = []
    const someId = () => model.size && rand() < 0.85 ? pick([...model.keys()]) : pick(['ghost', 'n1', 'N1', 'n2'])
    const value = () => pick([{ size: 1 + Math.floor(rand() * 5) }, { size: 9 }, { colour: pick(['yellow', 'blue', 'red']) }, { title: pick(['x', 'no', '12:30', 'é', '']) }, { title: null }, { due: pick(['2026-11-25', '2026-02-30']) }, { done: pick([true, 'yes']) }, { tags: pick([['a'], 'a']) }])
    for (let s = 0; s < STEPS; s++, steps++) {
      if (undo.length && rand() < 0.1) { const { restore, model: m } = undo.pop(); restore(); model = m; undo.length = 0 }
      else {
        const plan = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => {
          const r = rand()
          if (r < 0.4) return { op: 'add', kind: 'note', id: rand() < 0.2 ? someId() : `n${Math.floor(rand() * 40)}`, fields: { title: 't', ...(rand() < 0.5 ? value() : {}) } }
          if (r < 0.8) return { op: 'set', id: someId(), fields: value() }
          return { op: 'remove', id: someId() }
        })
        // The model: apply the plan step by step; any wrong step refuses the whole plan.
        const next = new Map([...model].map(([k, v]) => [k, { ...v }])); let ok = true; const lower = () => new Set([...next.keys()].map(k => k.toLowerCase()))
        const removed = new Set()
        for (const st of plan) {
          if (st.op === 'add') { if (lower().has(st.id.toLowerCase()) || removed.has(st.id.toLowerCase())) { ok = false; break } next.set(st.id, Object.fromEntries(Object.entries(st.fields).filter(([, v]) => v !== null))) }
          else if (!next.has(st.id)) { ok = false; break }
          else if (st.op === 'remove') { next.delete(st.id); removed.add(st.id.toLowerCase()) }
          else { const f = next.get(st.id); for (const [k, v] of Object.entries(st.fields)) { if (v === null) delete f[k]; else f[k] = v } }
        }
        if (ok) for (const f of next.values()) {
          if (typeof f.title !== 'string' || (f.size !== undefined && (f.size < 1 || f.size > 5)) || (f.colour !== undefined && !['yellow', 'blue'].includes(f.colour)) || f.due === '2026-02-30' || (f.done !== undefined && typeof f.done !== 'boolean') || (f.tags !== undefined && !Array.isArray(f.tags))) { ok = false; break }
        }
        const was = onDisk(w)
        let r = null, err = null
        try { r = await c.write(plan) } catch (e) { err = e }
        if (ok !== !err) throw new Error(`run ${run} step ${s}: the model says ${ok ? 'accept' : 'refuse'}, the engine ${err ? `refused (${err.code}: ${err.message})` : 'accepted'}: ${JSON.stringify(plan)}`)
        if (err) { assert.deepEqual(onDisk(w), was, `run ${run} step ${s}: a refused plan changed files`); assert.ok(err.code, 'a refusal has a code') }
        else { undo.push({ restore: r.restore, model }); model = next }
      }
      const back = new Map((await c.read()).map(x => [x.id, x.fields]))
      assert.deepEqual(back, model, `run ${run} step ${s}: the records aren't what the model says`)
      assert.deepEqual(Object.keys(onDisk(w)).filter(f => f.startsWith('.')), [], 'no temporary files are left')
    }
  }
  process.stderr.write(`        (${steps} random steps)\n`)
})


await test('declares the item store target and rejects malformed kind definitions with the exact field', async w => {
  assert.deepEqual(make(w).spec(), {kind:'records',recordKinds:['note','tick'],target:R(w)})
  for(const [decl,reason] of [
    [null,say('kinds.notASet')],
    [{'a b':{}},say('kinds.badName',{name:'a b'})],
    [{note:{}},say('kinds.noFields',{name:'note'})],
    [{note:{fields:{created:{type:'text'}}}},say('kinds.keptByApp',{name:'note',field:'created'})],
    [{note:{fields:{x:{type:'bad'}}}},say('kinds.needsType',{name:'note',field:'x',types:'text, markdown, number, date, choice, yesno, list, link, file'})],
    [{note:{fields:{x:{type:'choice',allowed:['red',0]}}}},say('kinds.choiceWithoutList',{name:'note',field:'x'})],
    [{note:{fields:{x:{type:'number',max:'5'}}}},say('kinds.boundNotNumber',{name:'note',field:'x',bound:'max'})],
  ]) assert.throws(()=>make(w,decl),{code:'contract',message:say('kindsWrong',{reason})})
})

await test('the explicit check uses only the supplied rows and returns a problem for each broken field', async w => {
  const fields={...KINDS.note.fields,link:{type:'link'},file:{type:'file'}}
  const c=make(w,{note:{fields}})
  const values={colour:'red',size:1.25,due:'2026-02-30',done:'yes',tags:'word',text:1,amount:NaN,link:' ',file:'',extra:2}
  assert.deepEqual(c.check([{id:'n',kind:'note',fields:values},{id:'m',kind:'foreign',fields:{}}]),[
    ...Object.entries({title:say('field.required'),colour:say('field.notOneOf',{allowed:'yellow, blue'}),size:say('field.outOfRange'),due:say('field.notDate'),done:say('field.notYesNo'),tags:say('field.notList'),text:say('field.notText'),amount:say('field.outOfRange'),link:say('field.notReference'),file:say('field.notReference'),extra:say('notAField')}).map(([field,problem])=>({id:'n',field,problem})),
    {id:'m',problem:say('unknownKind',{kind:'foreign'})}
  ])
  assert.deepEqual(c.check([{id:'n',kind:'note',fields:{title:'N',link:'other',file:'a.txt',due:'2024-02-29'}}]),[])
  assert.deepEqual(c.check([{id:'n',kind:'note',fields:{title:7,tags:['good',1],due:'2024-02-29T12:00:00Z'}}]),[
    {id:'n',field:'title',problem:say('field.notText')},{id:'n',field:'due',problem:say('field.notDate')},{id:'n',field:'tags',problem:say('field.notList')}
  ])
})

await test('invalid operations precisely identify the record, field or ambiguous file without touching disk', async w=>{
  const c=make(w)
  await c.write([{op:'add',kind:'note',id:'suffixcon',fields:{title:'A'}}])
  for(const [plan,code,message] of [
    [{},'invalid-plan',say('planNotList')],
    [[{}],'invalid-plan',say('unknownStep',{op:'undefined'})],
    [[{op:'add',kind:'wrong'}],'invalid-plan',say('noSuchKind',{kind:'wrong'})],
    [[{op:'add',kind:'note',id:'suffixcon'}],'duplicate',say('alreadyThere',{id:'suffixcon'})],
    [[{op:'add',kind:'note',fields:{id:'x'}}],'invalid-plan',say('keptByApp',{field:'id'})],
    [[{op:'set',id:'suffixcon',fields:{kind:'x'}}],'invalid-plan',say('keptByApp',{field:'kind'})],
    [[{op:'set',id:'suffixcon',kind:'tick'}],'invalid-plan',say('wrongKind',{id:'suffixcon',kind:'note',expected:'tick'})],
    [[{op:'set'}],'not-found',say('nameRecord')],
    [[{op:'remove',id:'ghost'}],'not-found',say('noRecord',{id:'ghost'})],
    [[{op:'set',id:'suffixcon',fields:{size:9}}],'contract',say('breakRules')],
  ]) await assert.rejects(c.write(plan),{code,message})
  for(const id of ['a','b','c'])put(w,id+'.md',rec('note','n',{title:id}))
  const matches=c.check().filter(p=>p.problem.includes('same id'))
  assert.deepEqual(matches, ['a','b','c'].map(id=>({id:id+'.md',problem:say('sameId',{id:'n',files:['a','b','c'].filter(other=>id!==other).map(o=>o+'.md').join(', ')})})))
  await assert.rejects(c.write([{op:'remove',id:'n'}]),{code:'invalid-plan',message:say('sameIdTwice',{id:'n'})})
})

await test('malformed record files are diagnosed and included byte-for-byte in a proposed verification',async w=>{
  const c=make(w)
  const samples={
    'bad.md':['prefix---\nid: bad\n---\n',say('notRecordFile')],
    'array.md':['---\n- first\n---\n',say('notRecordFile')],
    'id.md':['---\nkind: note\n---\n',say('noId')],
    'kind.md':['---\nid: hello\n---\n',say('noKind')]
  }
  for(const [name,[bytes]] of Object.entries(samples))put(w,name,bytes)
  assert.deepEqual(c.check(),Object.entries(samples).sort(([a],[b])=>a.localeCompare(b)).map(([id,[,cause]])=>({id,problem:say('notRecordFileBecause',{reason:cause})})))
  const snapshots=c.snapshot()
  assert.equal(snapshots['array.md'],samples['array.md'][0])
  let verified=false
  await c.prepare([],{verify:(after,changes)=>{
    verified=true
    assert.equal(after['bad.md'],samples['bad.md'][0])
    assert.equal(after['array.md'],samples['array.md'][0])
    assert.deepEqual(changes,[])
  }})
  assert.equal(verified,true)
})

await test('the ordinary record clock, nested field views and restore refusal reflect what is on disk', async w=>{
  const c=recordsConnector(w,KINDS)
  const result=await c.write([{op:'add',kind:'note',id:'n',fields:{title:'A',tags:['old']}}])
  const [row]=c.read()
  assert.equal(new Date(row.created).toISOString(),row.created)
  assert.equal(row.updated,row.created)
  row.fields.tags.push('new')
  assert.deepEqual(c.read()[0].fields.tags,['old'])
  put(w,'external.md',rec('note','other',{title:'outside'}))
  assert.throws(()=>result.restore(),{code:'changed-since',message:say('changedAfterWrite')})
})

await test('shares the ordinary data-layer body requirement and size limit with action records',async w=>{
  const c=make(w,{note:{fields:{},body:{type:'markdown',required:true,meaning:'The note text'}}})
  for(const [body,message] of [['  ','body is required: The note text'],['x'.repeat(1024*1024+1),'body must be at most 1 MB']]){
    await refused(w,c.write([{op:'add',kind:'note',id:'body',body}]),'contract',error=>{
      assert.deepEqual(error.details,[{id:'body',field:'body',problem:message}])
    })
  }
  await c.write([{op:'add',kind:'note',id:'body',body:'A valid body'}])
  assert.equal(c.read()[0].body,'A valid body')
})
for(const op of ['set','remove'])await test('an outside edit just before '+op+' is kept, and the write changes nothing',async w=>{
  const c=make(w)
  await c.write([{op:'add',kind:'note',id:'a',fields:{title:'A'}},{op:'add',kind:'note',id:'b',fields:{title:'B'}}])
  const was=onDisk(w)
  // a is written first; b is edited from outside just before its own step.
  const prepared=await c.prepare([{op:'set',id:'a',fields:{title:'A2'}},{op,id:'b',fields:{title:'changed'}}])
  const external=rec('note','b',{title:'external'})
  assert.throws(()=>prepared.commit(undefined,path=>{if(path.endsWith('b.md'))put(w,'b.md',external)}),error=>{
    assert.equal(error.code,'write-failed')
    assert.match(error.message,/Nothing was changed\./)
    if(op==='remove')assert.match(error.message,/The record changed before removal\./)
    return true
  })
  assert.deepEqual(onDisk(w),{...was,'b.md':external})
  assert.deepEqual(readdirSync(w).sort(),['records'])
})

await test('keeps hidden and malformed files intact, requires scalar frontmatter to be a mapping, and orders names independently of creation', async w=>{
  const c=recordsConnector(w,KINDS)
  assert.deepEqual(c.discover(),KINDS)
  put(w,'.hidden.md',rec('note','hidden',{title:'Hidden'}))
  put(w,'Opaque.MD','ignored')
  put(w,'BadCase.md','---\n42\n---\nends')
  assert.deepEqual(c.check(),[{id:'BadCase.md',problem:say('notRecordFileBecause',{reason:say('notRecordFile')})}])
  assert.deepEqual(c.read(),[])
  await assert.rejects(c.write([{op:'add',kind:'note',id:'badcase',fields:{title:'replace'}}]),{code:'duplicate'})
  const first=await c.write([{op:'add',kind:'note',id:'z',fields:{title:'Z'}},{op:'set',kind:'note',id:'z',fields:{size:1}},{op:'add',kind:'note',id:'a',fields:{title:'A'}}])
  const raw=readFileSync(join(R(w),'a.md'),'utf8')
  assert.match(raw,/updatedBy:\n {2}kind: agent\n---\n$/)
  assert.equal(c.read().find(r=>r.id==='a').body,'')
  first.restore()
  assert.equal(onDisk(w)['.hidden.md'],rec('note','hidden',{title:'Hidden'}))
})

await test('explicitly null optional fields are absent, required ones are diagnosed, and whole applies only to number fields',async w=>{
  const c=make(w,{note:{fields:{name:{type:'text',whole:true},info:{type:'text',required:true}}}})
  assert.deepEqual(c.check([{id:'n',kind:'note',fields:{name:'not a number',info:null}}]),[{id:'n',field:'info',problem:say('field.required')}])
  assert.deepEqual(c.check([{id:'n',kind:'note',fields:{name:null,info:'ok'}}]),[])
})
await test('reports the original changed-since diagnostic before a stale staged plan writes anything',async w=>{
  const c=make(w)
  const prepared=await c.prepare([{op:'add',id:'a',kind:'note',fields:{title:'A'}}])
  put(w,'outside.md',rec('note','external',{title:'External'}))
  assert.throws(()=>prepared.commit(),{code:'changed-since',message:say('changedWhileWriting')})
})
