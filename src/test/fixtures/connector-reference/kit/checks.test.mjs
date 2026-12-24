// The safety checks themselves. With correct engine code, a check that's switched off changes
// nothing a test can see. So each check is shown a bad write on purpose, the copy tampered with
// before it's checked, or a stand-in engine that misbehaves, and must refuse it, leaving the
// user's file as it was.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spreadsheetConnector } from './xlsx/spreadsheet-connector.mjs'
import { csvConnector } from './csv/csv-connector.mjs'
import { jsonConnector } from './json/json-connector.mjs'
import { recordsConnector } from './records-connector.mjs'
import { variant } from './xlsx/variant.mjs'
import { runAction } from './actions.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const contract = (ext, name) => JSON.parse(readFileSync(join(ROOT, 'extensions', ext, 'sources', `${name}.contract.json`), 'utf8'))
const fp = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
let passed = 0, failed = 0
async function test(name, fn) {
  const work = mkdtempSync(join(tmpdir(), 'checks-test-'))
  try { await fn(work); passed++; console.log(`  pass  ${name}`) }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`) }
  finally { rmSync(work, { recursive: true, force: true }) }
}
const refuses = async (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return true })
const noCopyLeft = (dir) => assert.deepEqual(readdirSync(dir).filter(f => f.includes('.tmp')), [])

await test('Excel: a copy with a change the plan didn\'t make is refused (the cell check)', async (w) => {
  const f = join(w, 'stock.xlsx'); cpSync(join(ROOT, 'extensions/inventory/test-files/stock-total-beside.xlsx'), f)
  const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read(); const was = fp(f)
  await refuses(c.write([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }], { tamper: (tmp) => variant(tmp, tmp, (v) => v.setFormula('Stock', 'H3', 'SUM(D:D)+1')) }), 'check-failed')
  assert.equal(fp(f), was); noCopyLeft(w)
})
await test('Excel: a copy with another row\'s value changed is refused', async (w) => {
  const f = join(w, 'stock.xlsx'); cpSync(join(ROOT, 'extensions/inventory/test-files/stock-total-beside.xlsx'), f)
  const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read(); const was = fp(f)
  await refuses(c.write([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }], { tamper: async (tmp) => {
    await variant(tmp, tmp, async (v) => { const p = v.sheetPath('Stock'); v.set(p, (await v.get(p)).replace(/(<c r="D4"[^>]*><v>)\d+(<\/v>)/, '$199$2')) })
  } }), 'check-failed')
  assert.equal(fp(f), was)
})
await test('CSV: a copy with a record the plan didn\'t touch changed is refused', async (w) => {
  const f = join(w, 'people.csv'); cpSync(join(ROOT, 'samples/people-csv/people.csv'), f)
  const c = csvConnector(f, contract('people-csv', 'people')); c.read(); const was = fp(f)
  await refuses(c.write([{ op: 'set', id: 'avery@northwind.example', fields: { status: 'Won' } }], { tamper: (tmp) => writeFileSync(tmp, readFileSync(tmp, 'utf8').replace('Blake Moreno', 'Blake Morena')) }), 'check-failed')
  assert.equal(fp(f), was); noCopyLeft(w)
})
await test('JSON: a copy with a book the plan didn\'t touch changed is refused', async (w) => {
  const f = join(w, 'books.json'); cpSync(join(ROOT, 'samples/books/books.json'), f)
  const c = jsonConnector(f, contract('books', 'books')); c.read(); const was = fp(f)
  await refuses(c.write([{ op: 'set', id: '978-0-00-000003-5', fields: { status: 'reading' } }], { today: '2026-11-25', tamper: (tmp) => writeFileSync(tmp, readFileSync(tmp, 'utf8').replace('The Quiet Orchard', 'The Quiet Garden')) }), 'check-failed')
  assert.equal(fp(f), was); noCopyLeft(w)
})
await test('Own records: a record that breaks its kind\'s rules is refused before anything is written', async (w) => {
  cpSync(join(ROOT, 'samples/sticky-board'), w, { recursive: true })
  const kinds = JSON.parse(readFileSync(join(ROOT, 'extensions/sticky-board/extension.json'), 'utf8')).data.recordKinds
  const c = recordsConnector(w, kinds); const was = readdirSync(join(w, 'records')).sort()
  await refuses(c.write([{ op: 'add', kind: 'note', fields: { text: 'x', color: 'brown', x: 0, y: 0, z: 1 } }]), 'contract')
  assert.deepEqual(readdirSync(join(w, 'records')).sort(), was)
})

// CoOperate's own checks, around every engine, shown a stand-in engine that misbehaves.
const ext = { schema: { id: 't', actions: { touch: { title: 'T', description: 'T', access: 'write', uses: ['s'], returns: { type: 'nothing', meaning: '-' } } } },
  code: { touch: async () => ({ plan: { s: [{ op: 'set', id: 'a', fields: { v: 2 } }] } }) } }
const stand = (behaviour) => {
  let rows = { a: '{"v":1}', b: '{"v":1}' }
  return { spec: () => ({ kind: 'spreadsheet' }), read: () => [], check: () => [], snapshot: () => ({ ...rows }),
    async write(plan, { verify }) { const after = { ...rows, a: '{"v":2}' }; behaviour(after); if (behaviour.skipVerify !== true) await verify(after, ['a']); rows = after; if (behaviour.after) behaviour.after(rows); return { changed: ['a'] } } }
}
await test('CoOperate: an engine whose copy also changes a record the plan didn\'t name is refused', async () => {
  await refuses(runAction(ext, 'touch', {}, { s: stand((after) => { after.b = '{"v":9}' }) }), 'check-failed')
})
await test('CoOperate: an engine that writes something after the check is caught', async () => {
  const b = Object.assign(() => {}, { after: (rows) => { rows.b = '{"v":9}' } })
  await refuses(runAction(ext, 'touch', {}, { s: stand(b) }), 'check-failed')
})
await test('CoOperate: an engine that never runs the check is caught', async () => {
  const b = Object.assign(() => {}, { skipVerify: true })
  await refuses(runAction(ext, 'touch', {}, { s: stand(b) }), 'check-failed')
})
await test('CoOperate: a correct engine passes', async () => {
  const r = await runAction(ext, 'touch', {}, { s: stand(() => {}) }); assert.deepEqual(r.changed, ['s:a'])
})

console.log(failed ? `\n${failed} failing, ${passed} passing` : `\nall ${passed} passing`)
process.exitCode = failed ? 1 : 0
