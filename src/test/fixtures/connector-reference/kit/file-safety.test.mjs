// What every write does with the file itself, whatever the engine: the new bytes are on the disk
// before they replace the user's file, and the swap itself is on the disk before the write says
// it's done. Otherwise a power cut or a crash just after a "successful" write can leave the user's
// file empty or half written, on disks that put the rename before the data.
//
// Checked by recording, during a real write by each engine, the order of the file system calls
// that matter: each copy is fsynced before it's renamed or linked into place, and the folder is
// fsynced after.
import assert from 'node:assert/strict'
import fs, { writeFileSync, mkdtempSync, rmSync, readFileSync, copyFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join, resolve, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { csvConnector } from './csv/csv-connector.mjs'
import { jsonConnector } from './json/json-connector.mjs'
import { spreadsheetConnector } from './xlsx/spreadsheet-connector.mjs'
import { recordsConnector } from './records-connector.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
let passed = 0, failed = 0
async function test(name, fn) {
  const work = fs.realpathSync(mkdtempSync(join(tmpdir(), 'file-safety-test-')))
  try { await fn(work); passed++; console.log(`  pass  ${name}`) }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${String(e.stack ?? e).split('\n').slice(0, 6).join('\n        ')}`) }
  finally { rmSync(work, { recursive: true, force: true }) }
}

// Records open, fsync, rename and link calls while `fn` runs, as [what, path] in order.
async function recording(fn) {
  const log = [], fds = new Map()
  const real = { openSync: fs.openSync, fsyncSync: fs.fsyncSync, closeSync: fs.closeSync, renameSync: fs.renameSync, linkSync: fs.linkSync }
  fs.openSync = function (p, ...r) { const fd = real.openSync.call(this, p, ...r); fds.set(fd, String(p)); return fd }
  fs.fsyncSync = function (fd) { log.push(['fsync', fds.get(fd) ?? `fd ${fd}`]); return real.fsyncSync.call(this, fd) }
  fs.closeSync = function (fd) { const out = real.closeSync.call(this, fd); fds.delete(fd); return out }
  fs.renameSync = function (a, b) { log.push(['rename', String(a), String(b)]); return real.renameSync.call(this, a, b) }
  fs.linkSync = function (a, b) { log.push(['link', String(a), String(b)]); return real.linkSync.call(this, a, b) }
  syncBuiltinESMExports()
  try { await fn() } finally { Object.assign(fs, real); syncBuiltinESMExports() }
  return log
}
// Every rename or link onto `target` came from a copy fsynced before it, and the folder was
// fsynced after it.
function durable(log, target) {
  const moves = log.map((e, i) => [e, i]).filter(([e]) => (e[0] === 'rename' || e[0] === 'link') && e[2] === target)
  assert.ok(moves.length > 0, `something was moved onto ${basename(target)}: ${JSON.stringify(log)}`)
  for (const [[, from], i] of moves) {
    assert.ok(log.slice(0, i).some(e => e[0] === 'fsync' && e[1] === from), `the copy ${basename(from)} was fsynced before it replaced ${basename(target)}: ${JSON.stringify(log)}`)
    assert.ok(log.slice(i + 1).some(e => e[0] === 'fsync' && e[1] === dirname(target)), `the folder was fsynced after ${basename(target)} was replaced: ${JSON.stringify(log)}`)
  }
}

const CSV = { format: 'csv', headerRow: 1, identifier: 'id', fields: { id: { column: 'id', type: 'text', required: true }, name: { column: 'name', type: 'text' } } }
const JSONC = { format: 'json', records: 'items', identifier: 'id', fields: { id: { path: 'id', type: 'text', required: true }, name: { path: 'name', type: 'text' } } }

await test('a CSV write: the copy is on the disk before it replaces the file, and the swap before the write returns', async (w) => {
  const p = join(w, 'people.csv'); writeFileSync(p, 'id,name\na,Ann\n')
  const c = csvConnector(p, CSV); await c.read()
  durable(await recording(() => c.write([{ op: 'set', id: 'a', fields: { name: 'Anna' } }])), p)
  assert.match(readFileSync(p, 'utf8'), /Anna/)
})
await test('a JSON write, and a YAML write', async (w) => {
  for (const [name, text, format] of [['items.json', '{ "items": [ { "id": "a", "name": "Ann" } ] }\n', 'json'], ['items.yaml', 'items:\n  - id: a\n    name: Ann\n', 'yaml']]) {
    const p = join(w, name); writeFileSync(p, text)
    const c = jsonConnector(p, { ...JSONC, format }); await c.read()
    durable(await recording(() => c.write([{ op: 'set', id: 'a', fields: { name: 'Anna' } }])), p)
  }
})
await test('an Excel write', async (w) => {
  const p = join(w, 'budget.xlsx'); copyFileSync(join(ROOT, 'extensions/budget/test-files/budget-room.xlsx'), p)
  const contract = JSON.parse(readFileSync(join(ROOT, 'extensions/budget/sources/budget.contract.json'), 'utf8'))
  const c = spreadsheetConnector(p, contract); await c.read()
  durable(await recording(() => c.write([{ op: 'add', fields: { category: 'Gifts', planned: 100, spent: 20 } }])), p)
})
await test('a new Excel file made for a source that starts empty', async (w) => {
  const p = join(w, 'new.xlsx')
  const c = spreadsheetConnector(p, { format: 'xlsx', sheet: 'List', identifier: 'id', fields: { id: { column: 'ID', type: 'text', required: true } } })
  durable(await recording(() => c.create({ title: 'List' })), p)
})
await test('putting a file back after a write (undo)', async (w) => {
  const p = join(w, 'people.csv'); writeFileSync(p, 'id,name\na,Ann\n')
  const c = csvConnector(p, CSV); await c.read()
  const r = (await c.prepare([{ op: 'set', id: 'a', fields: { name: 'Anna' } }])).commit()
  durable(await recording(() => r.restore()), p)
  assert.equal(readFileSync(p, 'utf8'), 'id,name\na,Ann\n')
})
await test('own records: a new record, a changed one, and putting them back', async (w) => {
  const kinds = { note: { fields: { title: { type: 'text', required: true } } } }
  const c = recordsConnector(w, kinds); await c.write([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  const dir = join(w, 'records')
  durable(await recording(() => c.write([{ op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])), join(dir, 'b.md'))
  let r
  durable(await recording(async () => { r = await c.write([{ op: 'set', id: 'a', fields: { title: 'A2' } }]) }), join(dir, 'a.md'))
  durable(await recording(() => r.restore()), join(dir, 'a.md'))
})
await test('a copy that can\'t be made durable is never swapped in, and is thrown away', async (w) => {
  const p = join(w, 'people.csv'); writeFileSync(p, 'id,name\na,Ann\n'); const was = readFileSync(p, 'utf8')
  const c = csvConnector(p, CSV); await c.read()
  const real = fs.fsyncSync; fs.fsyncSync = () => { throw Object.assign(new Error('I/O error'), { code: 'EIO' }) }; syncBuiltinESMExports()
  try { await assert.rejects(c.write([{ op: 'set', id: 'a', fields: { name: 'Anna' } }])) }
  finally { fs.fsyncSync = real; syncBuiltinESMExports() }
  assert.equal(readFileSync(p, 'utf8'), was)
  assert.deepEqual(fs.readdirSync(w).filter(f => f.startsWith('.')), [], 'no copy is left beside the file')
})

console.log(failed ? `\n${failed} failing, ${passed} passing` : `\nall ${passed} passing`)
process.exitCode = failed ? 1 : 0
