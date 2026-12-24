import { Buffer } from 'node:buffer'
import { TextDecoder } from 'node:util'
import { URL } from 'node:url'
import {it} from 'vitest'
import process from 'node:process'
// The document engine: a whole file the user owns, read through a parser the extension supplies
// (its hook), and never written. Tested with four kinds of document: Deck Presenter's own .pptx
// parser, a .docx summary, a Markdown file and a JSON file. Normal use first, then what can be
// wrong with the file, then what can be wrong with the parser or the contract, then long random
// sequences of outside edits.
import assert from 'node:assert/strict'
import fs, { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync, mkdirSync, chmodSync, symlinkSync, unlinkSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { BRAND } from '../../../../shared/brand'
import { tmpdir } from 'node:os'
import JSZip from 'jszip'

import { documentConnector } from './documentConnector.ts'
import { runAction } from '../../../actions/runner.ts'
import { recordsConnector } from '../../../extensionData/recordsConnector.ts'
import {documentFixtures} from './documentFixtures.mjs'
const ROOT=documentFixtures()
const {contract:deckContract,parse:parsePptx}=await import(/* @vite-ignore */ new URL('file://'+ROOT+'/extensions/deck-presenter/sources/deck.mjs').href)


const DECKS = join(ROOT, 'samples/deck-presenter')
const sha = (b) => createHash('sha256').update(b).digest('hex')
function test(name, opts, fn) {
  if (typeof opts === 'function') { fn = opts; opts = {} }
  it.skipIf(opts.skip)(name, async () => {
    const work=mkdtempSync(join(tmpdir(),'source-poc-'))
    try {await fn(work)} finally { try { chmodSync(join(work,'records'),0o755) } catch { /* The case may never have created this folder. */ } rmSync(work,{recursive:true,force:true}) }
  }, 120_000)
}

const deck = (w, sample = 'review.pptx', name = 'review.pptx') => { const p = join(w, name); copyFileSync(join(DECKS, sample), p); return p }
// A parser that counts how often it runs.
const counted = (parse) => { const f = async (b) => { f.calls++; return parse(b) }; f.calls = 0; return f }
const code = (c) => (e) => { assert.equal(e.code, c, `expected ${c}, got ${e.code}: ${e.message}`); return true }

// ---- Other kinds of document, each with its own small parser ----------------------------------
async function makeDocx(path, { title = 'Plan', paras = [['Heading1', 'Goals'], [null, 'Ship it.'], ['Heading2', 'Risks'], [null, 'None.']] } = {}) {
  const z = new JSZip()
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  z.file('docProps/core.xml', `<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></cp:coreProperties>`)
  z.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.map(([style, t]) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${t}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`)
  writeFileSync(path, await z.generateAsync({ type: 'nodebuffer' })); return path
}
const docx = {
  parse: async (bytes) => {
    const z = await JSZip.loadAsync(bytes); const body = await z.file('word/document.xml')?.async('string')
    if (!body) throw new Error('there is no word/document.xml')
    const paras = [...body.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)].map(m => ({ style: /w:pStyle w:val="([^"]+)"/.exec(m[1])?.[1] ?? null, text: [...m[1].matchAll(/<w:t>([^<]*)<\/w:t>/g)].map(x => x[1]).join('') }))
    return { title: /<dc:title>([^<]*)<\/dc:title>/.exec(await z.file('docProps/core.xml')?.async('string') ?? '')?.[1] ?? null, paras }
  },
  contract: { format: 'docx', summarize: (d, { title }) => ({ title: d.title ?? title, paragraphs: d.paras.length, headings: d.paras.filter(p => /^Heading/.test(p.style ?? '')).map(p => p.text) }), rules: [{ problem: 'The document has no headings.', test: (s) => s.headings.length > 0 }] },
}
const markdown = {
  parse: (bytes) => { const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); return { lines: text.split(/\r?\n/) } },
  contract: { format: 'md', summarize: (d, { title }) => ({ title: d.lines.find(l => /^# /.test(l))?.slice(2).trim() ?? title, headings: d.lines.filter(l => /^#{1,6} /.test(l)).map(l => l.replace(/^#+ /, '').trim()) }) },
}
const json = {
  parse: (bytes) => JSON.parse(new TextDecoder().decode(bytes)),
  contract: { format: 'json', summarize: (d, { title }) => ({ title: d.name ?? title, keys: Object.keys(d).length }), rules: [{ problem: 'The settings have no name.', test: (s) => typeof s.title === 'string' && s.title.length > 0 }] },
}

// ---- 1. Normal use ----------------------------------------------------------------------------
await test('a deck reads as one record named by its file: the title, slide count and slide titles', async (w) => {
  const c = documentConnector(deck(w), deckContract, parsePptx)
  const rows = await c.read()
  assert.equal(rows.length, 1); assert.equal(rows[0].id, 'review.pptx')
  assert.deepEqual(rows[0].fields, { title: 'review', slides: 5, titles: ['Quarterly review', 'Where we are', 'What changed', 'Next quarter', 'Thank you'] })
  assert.deepEqual(await c.discover(), rows[0].fields); assert.deepEqual(await c.check(), [])
  assert.equal((await c.document()).slides.length, 5)
  assert.deepEqual(c.spec(), { kind: 'document', format: 'pptx', file: 'review.pptx', access: 'read', target: join(w, 'review.pptx') })
})
await test('an edit made in another app is seen: the fingerprint changes and the deck is read again', async (w) => {
  const p = deck(w); const parse = counted(parsePptx); const c = documentConnector(p, deckContract, parse)
  const fp0 = c.snapshot()['review.pptx']; await c.read()
  copyFileSync(join(DECKS, 'review-edited.pptx'), p)
  assert.notEqual(c.snapshot()['review.pptx'], fp0)
  assert.equal((await c.read())[0].fields.slides, 6); assert.equal(parse.calls, 2)
})
await test('a file that hasn\'t changed isn\'t parsed again, even when it was saved again with the same bytes', async (w) => {
  const p = deck(w); const parse = counted(parsePptx); const c = documentConnector(p, deckContract, parse)
  await c.read(); await c.check(); await c.discover(); await c.document()
  writeFileSync(p, readFileSync(p)); await c.read()
  assert.equal(parse.calls, 1)
})
await test('an edit undone in the other app gives the original deck again', async (w) => {
  const p = deck(w); const c = documentConnector(p, deckContract, parsePptx)
  await c.read(); copyFileSync(join(DECKS, 'review-edited.pptx'), p); await c.read(); copyFileSync(join(DECKS, 'review.pptx'), p)
  assert.equal((await c.read())[0].fields.slides, 5)
})
await test('reads at the same moment parse the file once and all get the same answer', async (w) => {
  const parse = counted(parsePptx); const c = documentConnector(deck(w), deckContract, parse)
  const all = await Promise.all([c.read(), c.read(), c.check(), c.discover(), c.read()])
  assert.equal(parse.calls, 1); assert.deepEqual(all[0], all[1]); assert.deepEqual(all[0], all[4])
})
await test('the parser gets exactly the file\'s bytes', async (w) => {
  const p = deck(w); let got
  await documentConnector(p, deckContract, (b) => { got = Buffer.from(b); return parsePptx(b) }).read()
  assert.equal(sha(got), sha(readFileSync(p)))
})
await test('a Word document reads through its own parser, with the same engine', async (w) => {
  const c = documentConnector(await makeDocx(join(w, 'plan.docx')), docx.contract, docx.parse)
  assert.deepEqual((await c.read())[0].fields, { title: 'Plan', paragraphs: 4, headings: ['Goals', 'Risks'] }); assert.deepEqual(await c.check(), [])
  const empty = documentConnector(await makeDocx(join(w, 'empty.docx'), { title: '', paras: [[null, 'Only text']] }), docx.contract, docx.parse)
  assert.deepEqual(await empty.check(), [{ id: 'empty.docx', problem: 'The document has no headings.' }])
})
await test('a Markdown file reads, written with CRLF and a byte-order mark too', async (w) => {
  writeFileSync(join(w, 'notes.md'), '﻿# Trip notes\r\n\r\n## Day 1\r\nText\r\n## Day 2\r\n')
  assert.deepEqual((await documentConnector(join(w, 'notes.md'), markdown.contract, markdown.parse).read())[0].fields, { title: 'Trip notes', headings: ['Trip notes', 'Day 1', 'Day 2'] })
  writeFileSync(join(w, 'plain.md'), 'no headings at all')
  assert.deepEqual((await documentConnector(join(w, 'plain.md'), markdown.contract, markdown.parse).read())[0].fields, { title: 'plain', headings: [] })
})
await test('a JSON file reads whole, and a rule on it reports a problem', async (w) => {
  writeFileSync(join(w, 'settings.json'), JSON.stringify({ name: 'Studio', theme: 'dark' }))
  const c = documentConnector(join(w, 'settings.json'), json.contract, json.parse)
  assert.deepEqual((await c.read())[0].fields, { title: 'Studio', keys: 2 })
  writeFileSync(join(w, 'settings.json'), JSON.stringify({ name: '' }))
  assert.deepEqual(await c.check(), [{ id: 'settings.json', problem: 'The settings have no name.' }])
})
await test('the title comes from the file name: dots, spaces, accents and no extension', async (w) => {
  for (const [name, title] of [['my.deck.v2.pptx', 'my.deck.v2'], ['Q4 review (final).pptx', 'Q4 review (final)'], ['Präsentation 🙂.pptx', 'Präsentation 🙂'], ['deck', 'deck'], ['.hidden.pptx', '.hidden']]) {
    const c = documentConnector(deck(w, 'review.pptx', name), deckContract, parsePptx)
    const [r] = await c.read(); assert.equal(r.id, name); assert.equal(r.fields.title, title, name)
  }
})
await test('a symlink to a deck reads the deck it points at, and sees edits to it', async (w) => {
  const real = deck(w, 'review.pptx', 'real.pptx'); symlinkSync(real, join(w, 'link.pptx'))
  const c = documentConnector(join(w, 'link.pptx'), deckContract, parsePptx)
  assert.equal((await c.read())[0].fields.slides, 5)
  copyFileSync(join(DECKS, 'review-edited.pptx'), real); assert.equal((await c.read())[0].fields.slides, 6)
})
await test('a large deck reads', async (w) => {
  const p=join(w,'big.pptx');copyFileSync('src/main/sources/engines/fixtures/document/large.pptx',p)
  const [r] = await documentConnector(p, deckContract, parsePptx).read()
  assert.equal(r.fields.slides, 150); assert.equal(r.fields.titles[149], 'Slide 150')
})
await test('changing what a read returned doesn\'t change the next read', async (w) => {
  const c = documentConnector(deck(w), deckContract, parsePptx)
  const [r] = await c.read(); r.fields.slides = 99; r.fields.titles.push('injected'); (await c.discover()).title = 'changed'
  assert.deepEqual((await c.read())[0].fields.slides, 5); assert.equal((await c.read())[0].fields.titles.length, 5); assert.equal((await c.discover()).title, 'review')
})

// ---- 2. What can be wrong with the file -------------------------------------------------------
await test('a missing file is no-file for reading and its fingerprint, and a problem for the check', async (w) => {
  const c = documentConnector(join(w, 'gone.pptx'), deckContract, parsePptx)
  for (const f of [() => c.read(), () => c.discover(), () => c.document()]) await assert.rejects(f(), code('no-file'))
  assert.throws(() => c.snapshot(), code('no-file'))
  const p = await c.check(); assert.equal(p.length, 1); assert.equal(p[0].id, 'gone.pptx'); assert.equal(p[0].problem, "gone.pptx isn't there.")
})
await test('a file deleted after it was read is no-file, never the copy read before', async (w) => {
  const p = deck(w); const c = documentConnector(p, deckContract, parsePptx); await c.read(); unlinkSync(p)
  await assert.rejects(c.read(), code('no-file'))
})
await test('a symlink whose file is gone is no-file', async (w) => {
  symlinkSync(join(w, 'nowhere.pptx'), join(w, 'link.pptx'))
  await assert.rejects(documentConnector(join(w, 'link.pptx'), deckContract, parsePptx).read(), code('no-file'))
})
await test('a folder where the file should be is no-file, saying it isn\'t a file', async (w) => {
  mkdirSync(join(w, 'deck.pptx'))
  const c = documentConnector(join(w, 'deck.pptx'), deckContract, parsePptx)
  await assert.rejects(c.read(), (e) => code('no-file')(e) && e.message === "deck.pptx isn't a file.")
  assert.equal((await c.check()).length, 1)
})
await test('a file that can\'t be opened is unreadable, with what to do', { skip: process.getuid?.() === 0 }, async (w) => {
  const p = deck(w); chmodSync(p, 0o000)
  try {
    const c = documentConnector(p, deckContract, parsePptx)
    await assert.rejects(c.read(), (e) => code('unreadable')(e) && e.message === `review.pptx can't be opened. Allow ${BRAND.name} to read it, then try again.`)
    assert.equal((await c.check()).length, 1)
  } finally { chmodSync(p, 0o644) }
})
await test('a file that isn\'t a deck is a contract error naming the file and the format, and a problem for the check', async (w) => {
  const c = documentConnector(deck(w, 'not-a-deck.pptx'), deckContract, parsePptx)
  await assert.rejects(c.read(), (e) => code('contract')(e) && e.message === "review.pptx can't be read as pptx: This file isn't a .pptx (no zip directory found).")
  assert.equal((await c.check()).length, 1)
})
await test('an empty file and random bytes are contract errors, not crashes', async (w) => {
  writeFileSync(join(w, 'empty.pptx'), ''); writeFileSync(join(w, 'noise.pptx'), Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) % 256)))
  for (const f of ['empty.pptx', 'noise.pptx']) await assert.rejects(documentConnector(join(w, f), deckContract, parsePptx).read(), code('contract'))
  writeFileSync(join(w, 'bad.md'), Buffer.from([0xff, 0xfe, 0x00, 0xd8]))
  await assert.rejects(documentConnector(join(w, 'bad.md'), markdown.contract, markdown.parse).read(), code('contract'))
})
await test('after a file that failed is fixed, it reads: a failure is never remembered', async (w) => {
  const p = deck(w, 'not-a-deck.pptx'); const c = documentConnector(p, deckContract, parsePptx)
  await assert.rejects(c.read(), code('contract'))
  copyFileSync(join(DECKS, 'review.pptx'), p); assert.equal((await c.read())[0].fields.slides, 5)
  rmSync(p); await assert.rejects(c.read(), code('no-file'))
  copyFileSync(join(DECKS, 'review.pptx'), p); assert.equal((await c.read())[0].fields.slides, 5)
})
await test('a file saved again while it\'s being read: what\'s read and its fingerprint are from the same save', async (w) => {
  const p = deck(w); const edited = readFileSync(join(DECKS, 'review-edited.pptx'))
  // The other app saves its edit just after CoOperate's first read of the file.
  const real = fs.readFileSync; let saved = false
  fs.readFileSync = function (f, ...rest) { const out = real.call(this, f, ...rest); if (!saved && (String(f) === p || typeof f === 'number' && fs.fstatSync(f).ino === fs.statSync(p).ino)) { saved = true; writeFileSync(p, edited) } return out }
  syncBuiltinESMExports()
  let first
  try { first = (await documentConnector(p, deckContract, parsePptx).read())[0].fields.slides }
  finally { fs.readFileSync = real; syncBuiltinESMExports() }
  const c = documentConnector(p, deckContract, parsePptx); const second = (await c.read())[0].fields.slides
  assert.equal(first, 5, 'the first read is the deck as it was when its fingerprint was taken')
  assert.equal(second, 6)
})

await test('a deck with no slides reads, and the rule reports it', async (w) => {
  const p=join(w,'blank.pptx');copyFileSync('src/main/sources/engines/fixtures/document/blank.pptx',p)
  const c = documentConnector(p, deckContract, parsePptx)
  const [r] = await c.read(); assert.equal(r.fields.slides, 0)
  assert.deepEqual(await c.check(), [{ id: 'blank.pptx', problem: 'The deck has no slides.' }])
})
await test('a Word file given to the deck parser, and a Word file missing its main part, are contract errors', async (w) => {
  await makeDocx(join(w, 'plan.pptx')); await assert.rejects(documentConnector(join(w, 'plan.pptx'), deckContract, parsePptx).read(), code('contract'))
  const z = new JSZip(); z.file('docProps/core.xml', '<x/>'); writeFileSync(join(w, 'half.docx'), await z.generateAsync({ type: 'nodebuffer' }))
  await assert.rejects(documentConnector(join(w, 'half.docx'), docx.contract, docx.parse).read(), (e) => code('contract')(e) && e.message === "half.docx can't be read as docx: there is no word/document.xml")
})
await test('a parser that writes over the bytes it was given changes neither the file nor its fingerprint', async (w) => {
  const p = deck(w); const was = sha(readFileSync(p))
  const c = documentConnector(p, deckContract, async (b) => { const doc = await parsePptx(b); new Uint8Array(b).fill(0); return doc })
  await c.read(); assert.equal(sha(readFileSync(p)), was); assert.equal(c.snapshot()['review.pptx'], was)
  assert.equal((await c.read())[0].fields.slides, 5)
})

// ---- 3. What can be wrong with the parser or the contract -------------------------------------
await test('a parser that throws, throws something that isn\'t an error, or rejects is a contract error', async (w) => {
  const p = deck(w)
  const cantRead = (why) => `review.pptx can't be read as pptx: ${why}`
  for (const [parse, why] of [[() => { throw new Error('bad zip') }, 'bad zip'], [() => { throw 'a string' }, 'a string'], [() => { throw null }, 'no reason given'], [async () => { throw new TypeError('x is undefined') }, 'x is undefined'], [() => Promise.reject(undefined), 'no reason given']])
    await assert.rejects(documentConnector(p, deckContract, parse).read(), (e) => code('contract')(e) && e.message === cantRead(why))
})
await test('a parser that returns nothing is a contract error', async (w) => {
  // The summary here ignores the document, so only the engine itself can notice nothing was read.
  const blind = { ...deckContract, summarize: (d, { title }) => ({ title }) }
  for (const out of [undefined, null]) await assert.rejects(documentConnector(deck(w), blind, () => out).read(), (e) => code('contract')(e) && e.message === "review.pptx can't be read as pptx: its parser found nothing in it")
})
await test('a parser that never finishes is stopped, and is a contract error saying it took too long', async (w) => {
  const c = documentConnector(deck(w), deckContract, () => new Promise(() => {}), { timeoutMs: 200 })
  const t0 = Date.now(); await assert.rejects(c.read(), (e) => code('contract')(e) && e.message === "review.pptx can't be read as pptx: reading it took too long (over 1 s)")
  assert.ok(Date.now() - t0 < 2000)
})
await test('a parser that timed out once is tried again on the next read of the same file', async (w) => {
  let calls = 0
  const c = documentConnector(deck(w), deckContract, (b) => (++calls === 1 ? new Promise(() => {}) : parsePptx(b)), { timeoutMs: 150 })
  await assert.rejects(c.read(), code('contract'))
  assert.equal((await c.read())[0].fields.slides, 5); assert.equal(calls, 2)
})
await test('a contract with no rules has nothing to report', async (w) => {
  const none = {...deckContract}; delete none.rules
  assert.deepEqual(await documentConnector(deck(w), none, parsePptx).check(), [])
})
await test('a summary that throws, or isn\'t a plain set of fields, is a contract error', async (w) => {
  const p = deck(w)
  for (const summarize of [() => { throw new Error('no slides key') }, (d) => d.nothing.length, () => null, () => [1, 2], () => 'text', () => ({ f: () => 1 })])
    await assert.rejects(documentConnector(p, { ...deckContract, summarize }, parsePptx).read(), code('contract'))
})
await test('a rule that throws or is async is a problem, not a crash and never a pass', async (w) => {
  const p = deck(w)
  const c = documentConnector(p, { ...deckContract, rules: [{ problem: 'Throws.', test: () => { throw new Error('boom') } }, { problem: 'Async.', test: async () => true }, { problem: 'Passes.', test: () => true }] }, parsePptx)
  const problems = await c.check()
  assert.deepEqual(problems.map(x => x.problem.split(' ')[0]), ['Throws.', 'Async.'])
  assert.ok(problems.every(x => x.id === 'review.pptx'))
})
await test('a contract or parser that isn\'t set up right is a contract error when the source is made', async (w) => {
  const p = deck(w)
  for (const [contract, parse] of [[null, parsePptx], [{}, parsePptx], [{ ...deckContract, format: '' }, parsePptx], [{ ...deckContract, summarize: 'x' }, parsePptx], [{ ...deckContract, rules: {} }, parsePptx],
    [{ ...deckContract, rules: [{ problem: 'x' }] }, parsePptx], [{ ...deckContract, rules: [{ test: () => true }] }, parsePptx], [{ ...deckContract, rules: [{ test: () => true, problem: '' }] }, parsePptx], [deckContract, null], [deckContract, 'parse']])
    assert.throws(() => documentConnector(p, contract, parse), code('contract'))
})

// ---- 4. Never written -------------------------------------------------------------------------
await test('every way of writing is refused as read-only, and the file is untouched', async (w) => {
  const p = deck(w); const was = sha(readFileSync(p)); const c = documentConnector(p, deckContract, parsePptx)
  assert.throws(() => c.write([{ op: 'set', id: 'review.pptx', fields: { title: 'x' } }]), code('read-only'))
  await assert.rejects(Promise.resolve().then(() => c.prepare([{ op: 'set', id: 'review.pptx', fields: { title: 'x' } }])), code('read-only'))
  assert.equal(sha(readFileSync(p)), was)
})
await test('an action that tries to change the deck is refused before any of its sources is written', async (w) => {
  const p = deck(w); const was = sha(readFileSync(p))
  const kinds = { note: { fields: { title: { type: 'text', required: true } } } }
  const ext = { schema: { id: 't', actions: { go: { access: 'write', uses: ['notes', 'deck'] } } },
    code: { go: async () => ({ plan: { notes: [{ op: 'add', kind: 'note', id: 'n1', fields: { title: 'Seen' } }], deck: [{ op: 'set', id: 'review.pptx', fields: { title: 'x' } }] } }) } }
  await assert.rejects(runAction(ext, 'go', {}, { notes: recordsConnector(w, kinds), deck: documentConnector(p, deckContract, parsePptx) }), code('read-only'))
  assert.equal(sha(readFileSync(p)), was); assert.ok(!fs.existsSync(join(w, 'records', 'n1.md')), 'the note wasn\'t written either')
})
await test('an action that reads the deck gets its summary', async (w) => {
  const ext = { schema: { id: 't', actions: { list: { access: 'read', uses: ['deck'] } } }, code: { list: async (_input, s) => ({ result: (await s.deck.read())[0].fields.titles }) } }
  const r = await runAction(ext, 'list', {}, { deck: documentConnector(deck(w), deckContract, parsePptx) })
  assert.equal((r.result ?? r).length, 5)
})

// ---- 5. Random outside edits ------------------------------------------------------------------
// The file is replaced, emptied, broken, deleted and put back at random, sometimes with the same
// bytes; after each change every way of reading must match the file as it now is.
const SEED = Number(process.env.SEED ?? 1), RUNS = Number(process.env.DOCUMENT_RUNS ?? 10), STEPS = Number(process.env.STEPS ?? 25)
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
await test(`random outside edits: ${RUNS} sequences of ${STEPS}, every read matches the file as it is`, async (w) => {
  const variants = { deck: { bytes: readFileSync(join(DECKS, 'review.pptx')), slides: 5 }, edited: { bytes: readFileSync(join(DECKS, 'review-edited.pptx')), slides: 6 }, broken: { bytes: readFileSync(join(DECKS, 'not-a-deck.pptx')), code: 'contract' }, empty: { bytes: Buffer.alloc(0), code: 'contract' }, gone: { code: 'no-file' } }
  const p = join(w, 'review.pptx'); let steps = 0
  for (let run = 0; run < RUNS; run++) {
    const rand = rng(SEED * 1000 + run); const pick = (a) => a[Math.floor(rand() * a.length)]
    const c = documentConnector(p, deckContract, parsePptx)
    for (let s = 0; s < STEPS; s++, steps++) {
      const v = pick(Object.keys(variants))
      if (v === 'gone') rmSync(p, { force: true }); else writeFileSync(p, variants[v].bytes)
      const want = variants[v]
      const how = pick(['read', 'check', 'discover', 'snapshot'])
      if (how === 'snapshot') { if (want.code === 'no-file') assert.throws(() => c.snapshot(), code('no-file')); else assert.equal(c.snapshot()['review.pptx'], sha(want.bytes)) }
      else if (how === 'check') { const pr = await c.check(); assert.equal(pr.length, want.code ? 1 : 0, `run ${run} step ${s}: ${v}`) }
      else {
        if (want.code) await assert.rejects(how === 'read' ? c.read() : c.discover(), code(want.code))
        else { const got = how === 'read' ? (await c.read())[0].fields : await c.discover(); assert.equal(got.slides, want.slides, `run ${run} step ${s}: ${v}`) }
      }
    }
  }
  process.stderr.write(`        (${steps} random steps)\n`)
})

