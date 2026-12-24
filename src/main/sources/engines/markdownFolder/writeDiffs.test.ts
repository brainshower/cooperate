// What each Markdown-folder write does to notes as Obsidian and Hugo keep them (Test Plan
// T-U-051, T-U-053): every note is compared before and after, line by line with each line's
// ending, against a hand-written expected change. A change to any other line, note or byte
// fails the test. All notes are made up.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { markdownFolder, type MarkdownContract } from './markdownFolder'
import { desktopTrashOperations } from './trash'
import { fileDiff } from '../../../../test/fileDiff'

// A reading note as Obsidian keeps it: YAML properties, a block list of tags, a plain date.
const hobbit = [
  '---', 'title: The Hobbit', 'author: J. R. R. Tolkien', 'status: reading', 'rating: 4', 'tags:', '  - fantasy', '  - classic', 'started: 2026-10-02', '---',
  '', '# The Hobbit', '', 'Bilbo leaves the Shire. Notes on chapter 3:', '', '- the trolls', '- Rivendell', '',
].join('\n')
// A Hugo page with TOML front matter.
const maps = '+++\ntitle = "Maps of Small Rivers"\nstatus = "to-read"\nrating = 3\n+++\nBody text.\n'
const contract: MarkdownContract = {
  identifier: 'title',
  fields: {
    title: { key: 'title', type: 'text', required: true },
    status: { key: 'status', type: 'choice', allowed: ['to-read', 'reading', 'read'] },
    rating: { key: 'rating', type: 'number', whole: true },
    tags: { key: 'tags', type: 'list', of: 'text' },
    started: { key: 'started', type: 'date' },
  },
  body: 'body',
}

let root: string, folder: string, bin: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'markdown-write-diffs-'))
  folder = join(root, 'notes'); bin = join(root, 'trash')
  mkdirSync(folder); mkdirSync(bin)
  writeFileSync(join(folder, 'The Hobbit.md'), hobbit)
  writeFileSync(join(folder, 'maps.md'), maps)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const engine = () => markdownFolder(folder, contract, desktopTrashOperations(() => ({ files: bin })))
const note = (name: string) => readFileSync(join(folder, name), 'utf8')
async function written(plan: unknown[]) {
  const e = engine(); e.read()
  await e.write(plan as never)
}
/** Every note that changed, with its diff; a note that didn't change isn't listed. */
const changes = (was: Record<string, string>) => Object.fromEntries(readdirSync(folder).sort()
  .map(name => [name, fileDiff(was[name] ?? '', note(name))] as const).filter(([, diff]) => diff.length))
const both = { 'The Hobbit.md': hobbit, 'maps.md': maps }

it('T-U-051 Obsidian: a set changes only the two values, in their own lines', async () => {
  await written([{ op: 'set', id: 'The Hobbit', fields: { status: 'read', rating: 5 } }])
  expect(changes(both)).toEqual({ 'The Hobbit.md': [{ line: 4, removed: ['status: reading\n', 'rating: 4\n'], added: ['status: read\n', 'rating: 5\n'] }] })
})

it('T-U-051 Obsidian: a tag added to a block list is one more "- " line, not the list rewritten in another style', async () => {
  // The list was once written back as "  [fantasy, classic, reread]", rewriting both tags' lines.
  await written([{ op: 'set', id: 'The Hobbit', fields: { tags: ['fantasy', 'classic', 'reread'] } }])
  expect(changes(both)).toEqual({ 'The Hobbit.md': [{ line: 9, removed: [], added: ['  - reread\n'] }] })
})

it('T-U-051 Obsidian: the tags kept from the start keep their own text and comments; a change that would drop a comment is refused', async () => {
  const tagged = hobbit.replace('  - fantasy\n  - classic\n', '  - "sci-fi: hard"\n  # shelf two\n  - classic # gift\n')
  writeFileSync(join(folder, 'The Hobbit.md'), tagged)
  await written([{ op: 'set', id: 'The Hobbit', fields: { tags: ['sci-fi: hard', 'classic', 'reread'] } }])
  expect(changes({ ...both, 'The Hobbit.md': tagged })).toEqual({ 'The Hobbit.md': [{ line: 10, removed: [], added: ['  - reread\n'] }] })
  // Refused on purpose: replacing the first tag rewrites the lines below it, and "# shelf two"
  // and "# gift" would go with them.
  const e = engine(); e.read()
  await expect(e.write([{ op: 'set', id: 'The Hobbit', fields: { tags: ['fiction', 'classic'] } }])).rejects.toMatchObject({
    code: 'contract', message: 'The Markdown frontmatter cannot safely change the field tags in this layout.' })
  expect(note('The Hobbit.md')).toBe(tagged.replace('  - classic # gift\n', '  - classic # gift\n  - reread\n'))
})

it('T-U-051 Obsidian: a plain date stays a plain date, so Obsidian still reads it as a date', async () => {
  // It was once written "2026-11-01" in quotes, which a YAML 1.1 reader takes for text.
  await written([{ op: 'set', id: 'The Hobbit', fields: { started: '2026-11-01' } }])
  expect(changes(both)).toEqual({ 'The Hobbit.md': [{ line: 9, removed: ['started: 2026-10-02\n'], added: ['started: 2026-11-01\n'] }] })
})

it('T-U-051 Obsidian: clearing a value takes out only its line', async () => {
  await written([{ op: 'set', id: 'The Hobbit', fields: { rating: null } }])
  expect(changes(both)).toEqual({ 'The Hobbit.md': [{ line: 5, removed: ['rating: 4\n'], added: [] }] })
})

it('T-U-051 Hugo: a set changes the one TOML value and keeps its quotes', async () => {
  await written([{ op: 'set', id: 'Maps of Small Rivers', fields: { status: 'reading' } }])
  expect(changes(both)).toEqual({ 'maps.md': [{ line: 3, removed: ['status = "to-read"\n'], added: ['status = "reading"\n'] }] })
})

it('T-U-051 an add makes one new note named from its title, with the contract\'s fields in order and its body', async () => {
  await written([{ op: 'add', fields: { title: 'Salt and Ledger', status: 'to-read', tags: ['history'], body: 'Lent by Ana.\n' } }])
  expect(changes(both)).toEqual({ 'salt-and-ledger.md': [{ line: 1, removed: [], added: ['---\n', 'title: Salt and Ledger\n', 'status: to-read\n', 'tags: [history]\n', '---\n', 'Lent by Ana.\n'] }] })
  // A title YAML would misread is quoted; the file name keeps only letters, digits and dashes.
  await written([{ op: 'add', fields: { title: 'Salt: A History?', status: 'to-read' } }])
  expect(note('salt-a-history.md')).toBe('---\ntitle: "Salt: A History?"\nstatus: to-read\n---\n')
})

it('T-U-051 a remove moves the note to the Trash whole, and an undo brings back the same bytes', async () => {
  const e = engine(); e.read()
  const done = (await e.prepare([{ op: 'remove', id: 'The Hobbit' }])).commit()
  expect(readdirSync(folder)).toEqual(['maps.md'])
  const trashed = readdirSync(bin)
  expect(trashed).toHaveLength(1)
  expect(readFileSync(join(bin, trashed[0]), 'utf8')).toBe(hobbit)
  done.restore()
  expect(changes(both)).toEqual({})
  expect(readdirSync(bin)).toEqual([])
})

it('T-U-053 nothing to change, and an undo of a set, leave every note byte for byte', async () => {
  const e = engine(); e.read()
  await e.write([])
  expect(changes(both)).toEqual({})
  const done = (await e.prepare([{ op: 'set', id: 'The Hobbit', fields: { status: 'read' } }, { op: 'set', id: 'Maps of Small Rivers', fields: { rating: 4 } }])).commit()
  expect(changes(both)).toEqual({
    'The Hobbit.md': [{ line: 4, removed: ['status: reading\n'], added: ['status: read\n'] }],
    'maps.md': [{ line: 4, removed: ['rating = 3\n'], added: ['rating = 4\n'] }],
  })
  done.restore()
  expect(changes(both)).toEqual({})
})

it('T-U-051 a note saved with a byte-order mark and CRLF keeps both on a set', async () => {
  const windows = '﻿' + hobbit.replaceAll('\n', '\r\n')
  writeFileSync(join(folder, 'The Hobbit.md'), windows)
  await written([{ op: 'set', id: 'The Hobbit', fields: { tags: ['fantasy'], started: '2026-11-01' } }])
  expect(changes({ ...both, 'The Hobbit.md': windows })).toEqual({ 'The Hobbit.md': [
    { line: 8, removed: ['  - classic\r\n', 'started: 2026-10-02\r\n'], added: ['started: 2026-11-01\r\n'] },
  ] })
})
