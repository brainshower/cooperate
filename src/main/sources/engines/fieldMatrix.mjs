// The field matrix: every field type of a source contract (Requirements §7.2), with everyday and
// boundary values, put through every operation of an engine: add, change, clear and remove, and
// undo after each. Each engine's fieldMatrix.test says where its outcome differs from "kept
// exactly"; the values and the operations are the same for all.
//
// A value is written through the connector's own write, its check included, and read back from the
// disk by a reader that isn't the engine's. The expected results are written by hand, never taken
// from an engine. All data is made up.
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { setImmediate } from 'node:timers'
import { afterAll, beforeAll, describe, it } from 'vitest'

const LIMIT = 32767 // the most characters a workbook cell holds
/** The choices a choice field allows, and those of the other engines' rules. */
export const CHOICES = ['Red', 'Grün', 'yes', '007', 'a, b', '日本']

/** type → [name, value][]. Every engine must say what it does with each (default: kept exactly). */
export const VALUES = {
  text: [
    ['plain', 'Oak table'], ['one letter', 'x'], ['empty', ''], ['leading zeros', '007'], ['long digits', '0630996510285'],
    ['looks like an exponent', '1e5'], ['looks like a fraction', '1.50'], ['looks like yes/no', 'no'], ['looks like true', 'true'], ['looks like null', 'null'], ['tilde', '~'],
    ['looks like a date', '2026-01-02'], ['looks like a time', '12:30'],
    ['formula', '=SUM(A1)'], ['plus', '+49 30 1'], ['minus', '-5'], ['at', '@name'], ['apostrophe', "'quoted"], ['apostrophe formula', "'=x"],
    ['quotes', 'say "hi"'], ['separators', 'a, b; c|d'], ['tab', 'a\tb'], ['hash', '# not a comment'], ['mid hash', 'a # b'], ['colon', 'key: value'], ['dash', '- item'], ['brackets', '[x] {y}'],
    ['markup', '<b>&amp; & </b>'], ['anchor', '&anchor'], ['alias', '*alias'], ['tag', '!tag'], ['percent', '50 % off'], ['fence', '---'], ['dots', '...'], ['escape look-alike', '_x0041_'], ['backslash', 'C:\\new\\table'], ['placeholder', '{{name}} $1 $&'], ['prototype name', '__proto__'],
    ['line break', 'one\ntwo'], ['two line breaks', 'one\n\ntwo'], ['CRLF', 'one\r\ntwo'], ['lone CR', 'one\rtwo'], ['ends in a line break', 'one\n'], ['ends in two', 'one\n\n'], ['only line breaks', '\n\n'], ['line break and indent', 'one\n  two\n three'],
    ['padded', '  padded  '], ['spaces only', '   '], ['no-break space', '\u00A0x\u00A0'], ['line separator', 'a\u2028b'], ['next line', 'a\u0085b'],
    ['non-Latin', '日本語 Ω Жук עברית العربية'], ['emoji', '👩‍👩‍👧 🪑'], ['combining', 'e\u0301'], ['byte-order mark inside', 'a\uFEFFb'],
    ['longest a cell holds', 'x'.repeat(LIMIT)], ['longer than a cell holds', 'x'.repeat(LIMIT + 1)],
    ['delete character', 'a\u007Fb'], ['control character', 'a\u0007b'], ['zero character', 'a\u0000b'], ['half a character', 'a\uD800b'],
    ['a number', 5], ['a no', false], ['a list', ['x']],
  ],
  number: [
    ['zero', 0], ['minus zero', -0], ['one', 1], ['negative', -42], ['fraction', 1.5], ['negative fraction', -0.25], ['binary fraction', 0.1 + 0.2],
    ['large', 123456789012345680000], ['exponent', 1e21], ['small', 1e-7], ['largest exact', 9007199254740991], ['smallest', 5e-324], ['largest', 1.7976931348623157e308],
    ['not a number', NaN], ['infinite', Infinity], ['text', 'five'], ['empty text', ''], ['a yes', true], ['a list', [1]],
  ],
  date: [
    ['plain', '2026-02-28'], ['leap day', '2024-02-29'], ['first safe Excel day', '1900-03-01'], ['before it', '1900-02-28'], ['last', '9999-12-31'], ['two-digit year', '0099-01-01'],
    ['no such day', '2026-02-30'], ['no such month', '2026-13-01'], ['date and time', '2026-01-02T10:30:00Z'], ['local date and time', '2026-01-02T10:30:00'], ['unpadded', '2026-1-2'], ['another format', '02.01.2026'], ['not a date', 'n/a'], ['a number', 20260102], ['a yes', true], ['a list', ['2026-02-28']],
  ],
  choice: [
    ...CHOICES.map(choice => ['choice ' + choice, choice]), ['another case', 'RED'], ['not allowed', 'Blue'], ['a number', 7], ['a yes', true], ['a list', ['Red']],
  ],
  list: [
    ['one', ['Oak']], ['several', ['b', 'a', 'c']], ['repeated', ['x', 'x']], ['none', []], ['text look-alikes', ['yes', '007', '1e5', 'null', '2026-01-02']], ['formula', ['=x', '-y']],
    ['quotes', ['say "hi"', "it's"]], ['line break', ['one\ntwo', 'z']], ['non-Latin', ['日本', 'Ωmega', '🪑']], ['long', Array.from({ length: 500 }, (_, i) => 'item' + i)],
    ['item with the separator', ['a, b', 'c']], ['item with a comma', ['a,b']], ['empty item', ['', 'a']], ['padded item', [' a ', 'b']],
    ['numbers', [1, 2.5, -3]], ['yes and no', [true, false]], ['nothing in it', [null]], ['list in it', [['x']]], ['not a list', 'a'], ['not finite', [NaN]],
  ],
  yesno: [
    ['yes', true], ['no', false], ['word', 'yes'], ['other word', 'maybe'], ['true as text', 'true'], ['one', 1], ['zero', 0], ['a list', [true]],
  ],
}
/** The value the row a change is made to holds at first, by type. */
export const START = { text: 'Start', number: 3, date: '2026-01-15', choice: 'Red', list: ['x', 'y'], yesno: true }

/** Refused with this code; the file must stay byte for byte as it was. */
export const refused = code => ({ refused: code })
const at = (table, type, name) => Object.hasOwn(table, type) && Object.hasOwn(table[type], name) ? table[type][name] : undefined

const tree = path => {
  if (statSync(path).isFile()) return { '': readFileSync(path).toString('latin1') }
  const out = {}
  const walk = folder => { for (const entry of readdirSync(folder, { withFileTypes: true })) { const p = join(folder, entry.name); if (entry.isDirectory()) walk(p); else out[relative(path, p)] = readFileSync(p).toString('latin1') } }
  walk(path)
  return out
}

/**
 * engine:
 *   name                      shown in the test names
 *   types?                    the types it has (default: every type of VALUES)
 *   values?                   { type: [name, value][] }, types of its own (or more values of a type)
 *   shared?                   false: only the engine's own values
 *   required?                 the contract requires the field: clearing it, and an add without it, are refused
 *   emptyRefused?             { type: code } for empty text in a required field (default: contract)
 *   start?                    { type: value }, with a value for each type of its own
 *   file(dir)                 the source's path in a folder
 *   make(dir, type)           writes the fixture: rows a, b and c, each with "Kept <id>", b holding
 *                             START[type] (all three, when the field is required)
 *   open(dir, type)           a new connector on it
 *   rows(dir, type)           the rows on disk, by an independent reader: [{ id, kept, value }], file order
 *                             (a value that isn't there is undefined or null)
 *   rest(dir, type)           everything else the file holds, which no operation may change
 *   add(id, fields), set(id, fields), remove(id)   a step, when the engine's differ from the usual
 *   outcomes                  { type: { name: refused(code) | { disk?, read?, back? } } } where not kept
 *                             exactly: on disk, read back, and on disk once what was read is written
 *   disk(type, value)         how a kept value looks on disk to the reader (default: itself)
 *   nothing?                  what a read gives for a cleared field (default: null)
 *   cleared?                  what the reader gives for a cleared field (default: null)
 *   empty?(value)             true for a value that leaves the field empty, read back as null
 */
export function fieldMatrix(engine) {
  const types = engine.types ?? Object.keys(VALUES)
  const step = {
    add: engine.add ?? ((id, fields) => ({ op: 'add', fields: { id, ...fields } })),
    set: engine.set ?? ((id, fields) => ({ op: 'set', id, fields })),
    remove: engine.remove ?? (id => ({ op: 'remove', id })),
  }
  const same = (a, b, message) => assert.deepEqual(a ?? null, b ?? null, message)
  let home
  beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'field-matrix-')) })
  afterAll(() => rmSync(home, { recursive: true, force: true }))
  for (const type of types) describe(`${engine.name}: ${type}`, () => {
    let template, n = 0
    beforeAll(async () => { template = join(home, type); mkdirSync(template); await engine.make(template, type) })
    const fresh = () => { const dir = join(home, `${type}-${++n}`); cpSync(template, dir, { recursive: true }); return dir }
    const start = engine.start?.[type] ?? START[type]
    const idle = engine.required ? start : engine.nothing ?? null
    const disk = (value) => engine.disk ? engine.disk(type, value) : value
    const reading = async dir => (await engine.open(dir, type).read()).map(r => [String(r.id), r.fields.value ?? null])
    const before = async dir => ({ rows: await engine.rows(dir, type), rest: await engine.rest(dir, type), bytes: tree(dir) })
    // Every row but the named one as it was, in place, and nothing else in the file changed.
    const others = async (dir, was, id, message) => {
      const now = await engine.rows(dir, type)
      same(now.filter(r => r.id !== id), was.rows.filter(r => r.id !== id), message)
      same(await engine.rest(dir, type), was.rest, message)
      return now.find(r => r.id === id)
    }
    async function refusal(steps, code, message) {
      const dir = fresh(), was = await before(dir)
      const connector = engine.open(dir, type)
      await connector.read()
      await assert.rejects(async () => { await connector.write(steps) }, error => { assert.equal(error.code, code, `${message}: ${error.code} ${error.message} ${JSON.stringify(error.details)?.slice(0, 300)}`); return true }, message)
      same(tree(dir), was.bytes, message + ': left as it was, with no copy beside it')
    }
    async function write(dir, steps) {
      // Most engines write without a wait of their own: give the test runner its turn.
      await new Promise(resolve => { setImmediate(resolve) })
      const connector = engine.open(dir, type)
      await connector.read()
      const prepared = await connector.prepare(steps)
      const done = await prepared.commit()
      return done
    }

    it('T-U-166 the fixture reads the same in the engine and in the independent reader', async () => {
      const dir = fresh()
      same((await engine.rows(dir, type)).map(r => [r.id, r.kept, r.value ?? null]), ['a', 'b', 'c'].map(id => [id, 'Kept ' + id, id === 'b' || engine.required ? disk(start) : engine.cleared ?? null]))
      same(await reading(dir), [['a', idle], ['b', start], ['c', idle]])
      same(await engine.open(dir, type).check(), [])
    })
    if (engine.required) it('T-U-166 a required field: clearing it, an empty value and an add without it are refused', async () => {
      await refusal([step.set('b', { value: null })], 'contract', 'clear')
      await refusal([step.set('b', { value: '' })], engine.emptyRefused?.[type] ?? 'contract', 'empty')
      await refusal([step.add('new', { kept: 'Kept new' })], 'contract', 'add')
    })
    else it('T-U-166 clears a field set to nothing, and undo puts it back', async () => {
      const dir = fresh(), was = await before(dir)
      const done = await write(dir, [step.set('b', { value: null })])
      const row = await others(dir, was, 'b', 'clear')
      same(row, { id: 'b', kept: 'Kept b', value: engine.cleared ?? null })
      same(await reading(dir), [['a', idle], ['b', idle], ['c', idle]])
      await done.restore()
      same(tree(dir), was.bytes, 'undone')
    })
    if (!engine.required) it('T-U-166 adds a row without the field, and clearing an empty field changes nothing in it', async () => {
      const dir = fresh(), was = await before(dir)
      await write(dir, [step.add('new', { kept: 'Kept new' })])
      const row = await others(dir, was, 'new', 'add')
      same({ ...row, value: row.value ?? null }, { id: 'new', kept: 'Kept new', value: engine.cleared ?? null })
      const added = await before(dir)
      await write(dir, [step.set('new', { value: null })])
      same((await others(dir, added, 'new', 'clear')).value, engine.cleared ?? null)
    })

    const own = engine.values?.[type] ?? [], shared = engine.shared === false ? [] : VALUES[type] ?? []
    const names = [...shared, ...own].map(([name]) => name)
    for (const name of Object.keys(engine.outcomes[type] ?? {})) if (!names.includes(name)) throw new Error(`No ${type} value named ${name}`)
    for (const [name, value] of [...shared, ...own]) {
      const outcome = at(engine.outcomes, type, name) ?? {}
      if (outcome.refused) {
        it(`T-U-166 ${name}: an add and a change are refused (${outcome.refused}), and the file stays as it was`, async () => {
          await refusal([step.add('new', { kept: 'Kept new', value })], outcome.refused, 'add')
          await refusal([step.set('b', { value })], outcome.refused, 'change')
          // Beside a change that could be made, still nothing is written.
          await refusal([step.set('a', { kept: 'Other' }), step.set('b', { value })], outcome.refused, 'with another change')
        })
        continue
      }
      const onDisk = Object.hasOwn(outcome, 'disk') ? outcome.disk : engine.empty?.(value) ? engine.cleared ?? null : disk(value)
      const read = Object.hasOwn(outcome, 'read') ? outcome.read : engine.empty?.(value) ? idle : value
      it(`T-U-166 ${name}: added, changed to, cleared and removed, each with nothing else changed`, async () => {
        // Change, read back, and undo.
        let dir = fresh(), was = await before(dir)
        const changed = await write(dir, [step.set('b', { value })])
        same(await others(dir, was, 'b', 'change'), { id: 'b', kept: 'Kept b', value: onDisk }, 'change')
        same(await reading(dir), [['a', idle], ['b', read], ['c', idle]], 'change read back')
        same(await engine.open(dir, type).check(), [], 'change: no problems')
        await changed.restore()
        same(tree(dir), was.bytes, 'change undone')
        // Add, with the neighbours as they were; clear it; change it back.
        dir = fresh(); was = await before(dir)
        await write(dir, [step.add('new', { kept: 'Kept new', value })])
        same(await others(dir, was, 'new', 'add'), { id: 'new', kept: 'Kept new', value: onDisk }, 'add')
        same(await reading(dir), [['a', idle], ['b', start], ['c', idle], ['new', read]], 'add read back')
        if (!engine.required) {
          await write(dir, [step.set('new', { value: null })])
          same(await others(dir, was, 'new', 'clear'), { id: 'new', kept: 'Kept new', value: engine.cleared ?? null }, 'clear')
        }
        await write(dir, [step.set('new', { value })])
        same(await others(dir, was, 'new', 'set again'), { id: 'new', kept: 'Kept new', value: onDisk }, 'set again')
        // What a read gave, written back, changes nothing but a value the file writes another way.
        if (read !== null && Object.hasOwn(outcome, 'read')) {
          await write(dir, [step.set('new', { value: read })])
          same((await others(dir, was, 'new', 'written back')).value, Object.hasOwn(outcome, 'back') ? outcome.back : onDisk, 'written back')
        }
        // A neighbour's change and removal leave it as it is, where it then is; then it's removed.
        const held = await engine.rows(dir, type)
        await write(dir, [step.set('a', { kept: 'Other' }), step.remove('b')])
        same(await engine.rows(dir, type), held.filter(r => r.id !== 'b').map(r => r.id === 'a' ? { ...r, kept: 'Other' } : r), 'beside a change and a removal')
        await write(dir, [step.remove('new'), step.set('a', { kept: 'Kept a' })])
        same(await engine.rows(dir, type), was.rows.filter(r => r.id !== 'b'), 'remove')
        same(await engine.rest(dir, type), was.rest, 'remove')
      })
    }
  })
}

/**
 * A source that is never written: every operation, of every type and value, is refused with
 * `read-only`, through write and prepare, and the file and its folder stay byte for byte.
 *   make(dir), open(dir)   as above
 */
export function readOnlyMatrix(engine) {
  let home
  beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'field-matrix-')) })
  afterAll(() => rmSync(home, { recursive: true, force: true }))
  for (const type of Object.keys(VALUES)) it(`T-U-166 ${engine.name}, ${type}: an add, a change, a clear and a remove are refused (read-only)`, async () => {
    const dir = mkdtempSync(join(home, type))
    await engine.make(dir)
    const was = tree(dir), connector = engine.open(dir)
    const steps = VALUES[type].flatMap(([, value]) => [{ op: 'add', fields: { id: 'new', value } }, { op: 'set', id: 'b', fields: { value } }])
    for (const step of [...steps, { op: 'set', id: 'b', fields: { value: null } }, { op: 'remove', id: 'b' }]) {
      for (const call of ['prepare', 'write']) await assert.rejects(async () => { await connector[call]([step]) }, { code: 'read-only' })
    }
    assert.deepEqual(tree(dir), was)
  })
}
