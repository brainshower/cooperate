// The records files the field matrix (../fieldMatrix.mjs) runs over. The independent readers are
// JSON.parse and js-yaml, with every type YAML 1.1 and 1.2 readers know; the expected values are
// written by hand. All data is made up.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { CHOICES, START, refused } from '../fieldMatrix.mjs'
import { jsonConnector } from './recordsFile'

const outcomes = {
  text: { 'a number': { disk: 5, read: '5', back: '5' }, 'a no': { disk: false, read: 'false', back: 'false' }, 'a list': refused('invalid-value') },
  number: { 'minus zero': { disk: 0, read: 0 }, 'not a number': refused('invalid-value'), infinite: refused('invalid-value'), text: refused('contract'), 'empty text': refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value') },
  date: { 'date and time': refused('contract'), 'local date and time': refused('contract'), 'no such day': refused('contract'), 'no such month': refused('contract'), unpadded: refused('contract'), 'another format': refused('contract'), 'not a date': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value') },
  choice: { 'another case': { disk: 'Red', read: 'Red' }, 'not allowed': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value') },
  list: { 'nothing in it': refused('contract'), 'list in it': refused('invalid-value'), 'not a list': refused('invalid-value'), 'not finite': refused('invalid-value') },
  yesno: { word: refused('contract'), 'other word': refused('contract'), 'true as text': refused('contract'), one: refused('contract'), zero: refused('contract'), 'a list': refused('invalid-value') },
}

const record = (id, value) => ({ id, kept: 'Kept ' + id, ...(value !== undefined && { value }), extra: { list: [1, 2], no: 'no' } })
/** layout: how the fixture's text is written, from its records. */
export function recordsEngine({ name, format = 'json', layout, records = doc => doc.things, contract = { records: 'things' }, changes = {}, field = {}, disk, at = r => r.value, types, values, cleared, id = {} }) {
  const path = dir => join(dir, 'things.' + format)
  const text = dir => readFileSync(path(dir), 'utf8')
  const load = dir => format === 'json' ? JSON.parse(text(dir)) : yaml.load(text(dir))
  const raw = dir => { const found = records(load(dir)); return Array.isArray(found) ? found : Object.entries(found).map(([key, r]) => ({ id: key, ...r })) }
  return {
    name, types, values, disk: disk && ((_, value) => disk(value)), cleared,
    outcomes: Object.fromEntries(Object.entries(outcomes).map(([type, own]) => [type, { ...own, ...changes[type] }])),
    make(dir, type) {
      const value = disk ? disk(START[type]) : START[type]
      writeFileSync(path(dir), layout([record('a', cleared === undefined ? undefined : cleared), record('b', value), record('c', cleared === undefined ? undefined : cleared)]))
    },
    open: (dir, type) => jsonConnector(path(dir), { format, identifier: 'id', ...contract, fields: { id: { type: 'text', ...id }, kept: { type: 'text' }, value: { type, ...(type === 'choice' && { allowed: CHOICES }), ...field[type], ...field.every } } }),
    rows: dir => raw(dir).map(r => ({ id: r.id, kept: r.kept, value: at(r) ?? null })),
    // Keys the contract doesn't name, in the fixture's records and at the top, and their text.
    rest: dir => {
      const top = Object.entries(load(dir)).filter(([key]) => key !== 'things')
      return { top, extra: raw(dir).filter(r => ['a', 'b', 'c'].includes(r.id)).map(r => r.extra).slice(-1), start: text(dir).slice(0, text(dir).search(/"?\bthings\b/)), end: text(dir).slice(-12) }
    },
  }
}
