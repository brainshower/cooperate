import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { markdownFolder, type MarkdownContract } from './markdownFolder'
import { desktopTrashOperations } from './trash'

let root: string, folder: string, bin: string
const contract: MarkdownContract = {
  identifier: 'id',
  fields: {
    id: { key: 'title', type: 'text', required: true },
    count: { key: 'copies', type: 'number', min: 0, whole: true },
  },
  body: 'body',
}
const note =
  '\uFEFF---\r\n# Keep this comment\r\ntitle: The Hobbit\r\ncopies: 2 # on loan\r\nother: 1.00\r\n---\r\nLong body\r\n```\r\n---\r\n```\r\n'
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cooperate-md-'))
  folder = join(root, 'notes')
  bin = join(root, 'trash')
  mkdirSync(folder)
  mkdirSync(bin)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const engine = () =>
  markdownFolder(
    folder,
    contract,
    desktopTrashOperations(() => ({ files: bin })),
  )
const put = (name: string, text: string) => writeFileSync(join(folder, name), text)
const get = (name: string) => readFileSync(join(folder, name), 'utf8')

it('alters one frontmatter scalar and preserves every other byte; Undo restores both files', async () => {
  put('A.md', note)
  put('B.md', note.replace('The Hobbit', 'River'))
  const c = engine()
  expect(c.read().map((r) => r.id)).toEqual(['The Hobbit', 'River'])
  const prepared = await c.prepare([{ op: 'set', id: 'the hobbit', fields: { count: 5 } }])
  expect(get('A.md')).toBe(note)
  const captured: string[] = []
  const written = prepared.commit(undefined, (path, before, after) => {
    expect(before?.fp).toHaveLength(64)
    expect(after).toHaveLength(64)
    captured.push(path)
  })
  expect(captured).toEqual([realpathSync(join(folder, 'A.md'))])
  expect(get('A.md')).toBe(note.replace('copies: 2', 'copies: 5'))
  expect(get('B.md')).toBe(note.replace('The Hobbit', 'River'))
  written.restore()
  expect(get('A.md')).toBe(note)
})
it('slugifies an identifier, skips occupied names, and removes through an actual recoverable Trash', async () => {
  put('the-hobbit.md', '---\ntitle: Other\n---\n')
  const c = engine()
  c.read()
  await c.write([{ op: 'add', fields: { id: 'The Hobbit', count: 3, body: 'A body' } }])
  expect(get('the-hobbit-2.md')).toBe('---\ntitle: The Hobbit\ncopies: 3\n---\nA body')
  const op = await c.prepare([{ op: 'remove', id: 'The Hobbit' }])
  const receipts: (string | undefined)[] = []
  const removed = op.commit(undefined, (_path, before, after, receipt) => {
    expect(before?.bytes.length).toBeGreaterThan(0)
    expect(after).toBeNull()
    receipts.push(receipt)
  })
  expect(receipts[0]).toMatch(/^[a-f0-9-]{36}$/)
  expect(readdirSync(folder)).toEqual(['the-hobbit.md'])
  expect(readdirSync(bin)).toHaveLength(1)
  expect(readFileSync(join(bin, readdirSync(bin)[0]), 'utf8')).toBe('---\ntitle: The Hobbit\ncopies: 3\n---\nA body')
  removed.restore()
  expect(get('the-hobbit-2.md')).toBe('---\ntitle: The Hobbit\ncopies: 3\n---\nA body')
  expect(readdirSync(bin)).toEqual([])
})
it('reads only direct Markdown files; lists malformed files and both duplicates, and refuses ambiguous changes', async () => {
  put('A.md', note)
  put('B.md', note)
  put('Broken.md', '---\na: [\n---\nbody')
  put('extra.txt', 'ignored')
  mkdirSync(join(folder, 'sub'))
  writeFileSync(join(folder, 'sub', 'Other.md'), note)
  symlinkSync(join(folder, 'extra.txt'), join(folder, 'Linked.md'))
  const c = engine()
  expect(c.read()).toHaveLength(4)
  const issues = c.check()
  expect(issues.map((p) => p.row)).toEqual(['A.md', 'B.md', 'Broken.md', 'Linked.md'])
  await expect(c.prepare([{ op: 'remove', id: 'The Hobbit' }])).rejects.toMatchObject({ code: 'duplicate' })
  await expect(c.prepare([{ op: 'remove', row: 'Broken.md' }])).rejects.toMatchObject({
    code: 'invalid-plan',
  })
  expect(get('A.md')).toEqual(note)
  await c.write([{ op: 'set', row: 'B.md', fields: { id: 'Other' } }])
  expect(get('A.md')).toEqual(note)
  expect(c.read()[1].id).toBe('Other')
})
it('refuses stale folders, tampered copies, unreadable Trash and occupied restore destinations', async () => {
  put('A.md', note)
  const c = engine()
  c.read()
  const p = await c.prepare([{ op: 'set', id: 'The Hobbit', fields: { count: 1 } }])
  put('A.md', note + 'Outside')
  expect(() => p.commit()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  expect(get('A.md')).toBe(note + 'Outside')
  c.read()
  await expect(
    c.prepare([{ op: 'set', id: 'The Hobbit', fields: { count: 1 } }], {
      tamper: (tmp) => writeFileSync(tmp, 'Tampered'),
    }),
  ).rejects.toMatchObject({ code: 'check-failed' })
  const bad = markdownFolder(
    folder,
    contract,
    desktopTrashOperations(() => {
      throw new Error('no desktop')
    }),
  )
  bad.read()
  await expect(bad.write([{ op: 'remove', id: 'The Hobbit' }])).rejects.toMatchObject({
    code: 'write-failed',
  })
  const remove = await c.prepare([{ op: 'remove', id: 'The Hobbit' }])
  const done = remove.commit()
  put('A.md', 'Someone else')
  expect(() => done.restore()).toThrow()
  expect(get('A.md')).toBe('Someone else')
})
