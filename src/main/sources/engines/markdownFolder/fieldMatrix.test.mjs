// T-U-166: the field matrix (../fieldMatrix.mjs) over the Markdown-folder engine: YAML and TOML
// frontmatter, and the body as a field. The independent readers are js-yaml and smol-toml over the
// file's own text; the expected values are written by hand.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { parse as parseToml } from 'smol-toml'
import { CHOICES, START, fieldMatrix, refused } from '../fieldMatrix.mjs'
import { markdownFolder } from './markdownFolder'
import { desktopTrashOperations } from './trash'

const outcomes = {
  text: { 'half a character': refused('invalid-value'), 'a number': refused('contract'), 'a no': refused('contract'), 'a list': refused('contract') },
  number: { 'minus zero': { disk: 0, read: 0 }, 'not a number': refused('invalid-value'), infinite: refused('invalid-value'), text: refused('contract'), 'a yes': refused('contract'), 'a list': refused('contract') },
  date: { 'date and time': refused('contract'), 'local date and time': refused('contract'), 'no such day': refused('contract'), 'no such month': refused('contract'), unpadded: refused('contract'), 'another format': refused('contract'), 'not a date': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('contract') },
  choice: { 'another case': { disk: 'Red', read: 'Red' }, 'not allowed': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('contract') },
  list: { 'nothing in it': refused('contract'), 'list in it': refused('contract'), 'not a list': refused('contract'), 'not finite': refused('invalid-value') },
  yesno: { word: refused('contract'), 'other word': refused('contract'), 'true as text': refused('contract'), one: refused('contract'), zero: refused('contract'), 'a list': refused('contract') },
}

/** layout(id, value): a note's text. split(text): its frontmatter's values and its body. */
function engine({ name, types, layout, split, changes = {}, contract = {}, body = false, nothing, cleared, values, shared }) {
  const folder = dir => join(dir, 'notes')
  const note = (dir, id) => readFileSync(join(folder(dir), id + '.md'), 'utf8')
  return {
    name, types, nothing, cleared, values, shared,
    outcomes: Object.fromEntries(Object.entries(outcomes).map(([type, own]) => [type, { ...own, ...changes[type] }])),
    make(dir, type) {
      mkdirSync(folder(dir)); mkdirSync(join(dir, 'bin'))
      for (const id of ['a', 'b', 'c']) writeFileSync(join(folder(dir), id + '.md'), layout(id, id === 'b' ? START[type] : undefined))
      writeFileSync(join(folder(dir), 'other.txt'), 'Made up, not a note')
    },
    open: (dir, type) => markdownFolder(folder(dir), { identifier: 'id', ...contract, fields: { id: { type: 'text', required: true }, kept: { type: 'text' }, value: { type, ...(type === 'choice' && { allowed: CHOICES }) } } }, desktopTrashOperations(() => ({ files: join(dir, 'bin') }))),
    rows: dir => readdirSync(folder(dir)).filter(f => f.endsWith('.md')).sort().map(f => {
      const parts = split(note(dir, f.slice(0, -3)))
      return { id: parts.values.id, kept: parts.values.kept, value: body ? parts.body : parts.values.value ?? null }
    }),
    // The other file, and in each note of the fixture the keys and the body the contract doesn't name.
    rest: dir => ({
      other: readFileSync(join(folder(dir), 'other.txt'), 'utf8'),
      notes: ['a', 'c'].map(id => { const { values, body: text } = split(note(dir, id)); return { rest: Object.entries(values).filter(([key]) => !['id', 'kept', 'value'].includes(key)), text, lines: note(dir, id).split('\n').length } }),
      body: readdirSync(folder(dir)).filter(f => /^[abc]\.md$/.test(f) && !body).map(f => split(note(dir, f.slice(0, -3))).body).filter((text, i, all) => text !== all[0]),
    }),
  }
}
const yamlNote = (id, value) => `---\ntitle: Made up # the title\nid: ${id}\nkept: Kept ${id}\n${value === undefined ? '' : Array.isArray(value) ? 'value:\n' + value.map(x => `  - ${x}\n`).join('') : `value: ${JSON.stringify(value)} # held\n`}tags: [x, "no"]\n---\n# Body\n\n--- not a fence\n`
const yamlSplit = text => { const [, header, body] = /^---\n([\s\S]*?\n)---\n([\s\S]*)$/.exec(text); return { values: yaml.load(header), body } }
fieldMatrix(engine({ name: 'Markdown folder', layout: yamlNote, split: yamlSplit }))

const tomlNote = (id, value) => `+++\ntitle = "Made up" # the title\nid = "${id}"\nkept = "Kept ${id}"\n${value === undefined ? '' : `value = ${JSON.stringify(value)} # held\n`}tags = ["x"]\n+++\n# Body\n`
// smol-toml reads a whole number as a number, and keeps a fraction's sign.
const tomlSplit = text => { const [, header, body] = /^(?:\+\+\+|---)\n([\s\S]*?\n)(?:\+\+\+|---)\n([\s\S]*)$/.exec(text); return { values: text.startsWith('+++') ? parseToml(header) : yaml.load(header), body } }
fieldMatrix(engine({ name: 'Markdown folder, TOML', layout: tomlNote, split: tomlSplit, changes: {} }))

// The body as the field: any text is kept as it is.
fieldMatrix(engine({
  name: 'Markdown body', types: ['text'], contract: { body: 'value' }, body: true, nothing: '', cleared: '',
  layout: (id, value) => `---\nid: ${id}\nkept: Kept ${id}\n---\n${value ?? ''}`, split: yamlSplit,
  changes: { text: { 'a number': refused('invalid-plan'), 'a no': refused('invalid-plan'), 'a list': refused('invalid-plan') } },
}))
