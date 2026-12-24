// T-U-166: the field matrix (../sources/engines/fieldMatrix.mjs) over an item's own records, with
// the types only they have (markdown, link, file). The independent reader is js-yaml over each
// record file's own text; the expected values are written by hand.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { CHOICES, START, VALUES, fieldMatrix, refused } from '../sources/engines/fieldMatrix.mjs'
import { recordsConnector } from './recordsConnector'

const wrongKind = { 'a number': refused('contract'), 'a no': refused('contract'), 'a list': refused('contract') }
const start = { markdown: '# Start\n\ntext', link: 'note_abc123', file: 'photo.png' }
const outcomes = {
  text: { ...wrongKind, 'half a character': refused('invalid-value') },
  markdown: { number: refused('contract'), 'half a character': refused('invalid-value') },
  // js-yaml drops a zero's sign; the engine keeps it.
  number: { 'minus zero': { disk: 0, read: -0 }, 'not a number': refused('contract'), infinite: refused('contract'), text: refused('contract'), 'empty text': refused('contract'), 'a yes': refused('contract'), 'a list': refused('contract') },
  // A calendar day only: the data layer's own times aren't an action's dates.
  date: { 'date and time': refused('contract'), 'local date and time': refused('contract'), 'no such day': refused('contract'), 'no such month': refused('contract'), unpadded: refused('contract'), 'another format': refused('contract'), 'not a date': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('contract') },
  choice: { 'another case': { disk: 'Red', read: 'Red' }, 'not allowed': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('contract') },
  list: { numbers: refused('contract'), 'yes and no': refused('contract'), 'nothing in it': refused('contract'), 'list in it': refused('contract'), 'not a list': refused('contract'), 'not finite': refused('contract') },
  yesno: { word: refused('contract'), 'other word': refused('contract'), 'true as text': refused('contract'), one: refused('contract'), zero: refused('contract'), 'a list': refused('contract') },
  link: { empty: refused('contract'), spaces: refused('contract'), number: refused('contract'), list: refused('contract') },
  file: { empty: refused('contract'), number: refused('contract'), list: refused('contract') },
}
const values = {
  markdown: [...VALUES.text.filter(([, v]) => typeof v === 'string'), ['number', 5]],
  link: [['id', 'note_0f9e8d'], ['empty', ''], ['spaces', '  '], ['number', 5], ['list', ['note_abc123']]],
  file: [['name', 'a, b (1).png'], ['non-Latin', '写真.jpg'], ['empty', ''], ['number', 5], ['list', ['photo.png']]],
}
const engine = ({ name, types, changes = {} }) => ({
  name, types, values, start,
  outcomes: Object.fromEntries(Object.entries(outcomes).map(([type, own]) => [type, { ...own, ...changes[type] }])),
  make(dir, type) {
    mkdirSync(join(dir, 'records'))
    const at = '2026-01-01T00:00:00.000Z'
    for (const id of ['a', 'b', 'c']) writeFileSync(join(dir, 'records', id + '.md'), `---\nkind: thing\nid: ${id}\nkept: Kept ${id}\n${id === 'b' ? `value: ${JSON.stringify(start[type] ?? START[type])}\n` : ''}created: "${at}"\nupdated: "${at}"\n---\nBody of ${id}\n`)
    writeFileSync(join(dir, 'records', 'other.md'), `---\nkind: other\nid: other\nname: "no"\n---\n`)
  },
  open(dir, type) {
    const engine = recordsConnector(dir, { thing: { fields: { kept: { type: 'text' }, value: { type, ...(type === 'choice' && { allowed: CHOICES }) } } }, other: { fields: { name: { type: 'text' } } } })
    return { ...engine, read: () => engine.read({ kind: 'thing' }).sort((x, y) => x.id < y.id ? -1 : 1), write: engine.write, prepare: engine.prepare }
  },
  rows: dir => readdirSync(join(dir, 'records')).filter(f => f !== 'other.md').sort().map(f => {
    const [, header, body] = /^---\n([\s\S]*?\n)---\n([\s\S]*)$/.exec(readFileSync(join(dir, 'records', f), 'utf8'))
    const { id, kept, value, kind, created } = yaml.load(header, { schema: yaml.CORE_SCHEMA })
    if (kind !== 'thing' || typeof created !== 'string' || body !== (f === 'new.md' ? '' : `Body of ${id}\n`)) throw new Error(`${f}: ${header}${body}`)
    return { id, kept, value: value ?? null }
  }),
  rest: dir => ['c.md', 'other.md'].map(f => readFileSync(join(dir, 'records', f), 'utf8')),
  add: (id, fields) => ({ op: 'add', kind: 'thing', id, fields }),
  set: (id, fields) => ({ op: 'set', id, fields }),
})
fieldMatrix(engine({ name: 'Own records', types: ['text', 'markdown', 'number', 'date', 'choice', 'list', 'yesno', 'link', 'file'] }))
