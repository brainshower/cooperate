import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import process from 'node:process'
import { markdownFolder, type MarkdownContract } from '../markdownFolder/markdownFolder'
import { desktopTrashOperations } from '../markdownFolder/trash'
import { recordSequences } from './recordSequences'
import type { CaseResult, CorpusEntry } from './shared.corpus'

const otherYaml: { load(s: string): unknown } = createRequire(join(process.cwd(), 'package.json'))('js-yaml')
function inspectNote(text: string) {
  const clean = text.replace(/^\uFEFF/, '')
  const lines = clean.split(/\r?\n/),
    marker = lines[0]
  if (marker !== '---' && marker !== '+++') return { fields: {} as Record<string, unknown>, body: clean }
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === marker)
  if (end < 0) throw Error('bad header')
  const head = lines.slice(1, end).join('\n')
  const fields = (
    marker === '---'
      ? otherYaml.load(head)
      : Object.fromEntries(
          lines.slice(1, end).flatMap((line) => {
            const field = /^(\w+)\s*=\s*(["'])(.*?)\2/.exec(line)
            return field ? [[field[1], field[3]]] : []
          }),
        )
  ) as Record<string, unknown> | null
  return { fields: fields ?? {}, body: lines.slice(end + 1).join('\n') }
}
async function exercise({
  entry,
  fixture,
  scratch,
}: {
  entry: CorpusEntry
  fixture?: string
  scratch: string
}): Promise<CaseResult> {
  const folder = join(scratch, 'notes'),
    bin = join(scratch, 'trash'),
    id = entry.name
  mkdirSync(folder)
  mkdirSync(bin)
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text)
  if (id === 'gray-matter-frontmatter' && fixture) {
    const source = readFileSync(fixture, 'utf8'),
      path = join(folder, 'published.md')
    write('published.md', source)
    const engine = markdownFolder(folder, {
      identifier: 'name',
      fields: { name: { key: 'title', type: 'text' } },
      body: 'body',
    })
    assert.deepEqual(engine.read(), [{ id: 'Has Matter!', fields: { name: 'Has Matter!', body: 'Boom.' } }])
    const none = await engine.prepare([])
    none.commit()
    assert.equal(readFileSync(path, 'utf8'), source)
    const p = await engine.prepare([{ op: 'set', id: 'Has Matter!', fields: { body: 'Published.' } }])
    const written = p.commit()
    assert.equal(readFileSync(path, 'utf8'), source.replace('Boom.', 'Published.'))
    written.restore()
    assert.equal(readFileSync(path, 'utf8'), source)
    return { status: 'working' }
  }
  if (fixture) cpSync(fixture, folder, { recursive: true })
  else {
    write('A.md', '---\nid: a\ntitle: First\n---\nBody\n')
    write('B.md', '---\nid: b\ntitle: Second\n---\nBody\n')
    if (id === 'bom-crlf') write('A.md', '\uFEFF---\r\nid: a\r\ntitle: First\r\n---\r\nBody\r\n')
    if (id === 'empty-frontmatter') write('empty.md', '---\n---\nAlready empty\n')
    if (id === 'missing-frontmatter') write('empty.md', 'Body with no header\n---\nMid-body rule\n')
    if (id === 'long-body')
      write('A.md', '---\nid: a\ntitle: First\n---\n' + 'Long fictional text.\n'.repeat(100000))
    if (id === 'subfolders') {
      mkdirSync(join(folder, 'archive'))
      write('archive/work.md', '---\nid: a\n---\nOther')
      write('notes.txt', 'Ignored')
    }
    if (id === 'ten-thousand')
      for (let i = 2; i < 10000; i++)
        write('fixture-' + i + '.md', '---\nid: f' + i + '\ntitle: Entry ' + i + '\n---\n')
    if (id === 'broken-header') write('broken.md', '---\nid: [\n---\nUnreadable')
    if (id === 'unsafe-alias') write('A.md', '---\nid: a\ntitle: &label First\nelsewhere: *label\n---\nBody')
  }
  const contract: MarkdownContract = {
    identifier: 'id',
    fields: { id: { type: 'text', required: true }, name: { key: 'title', type: 'text' } },
    body: 'body',
  }
  const c = markdownFolder(
    folder,
    contract,
    desktopTrashOperations(() => ({ files: bin })),
  )
  const contents = () =>
    new Map(
      readdirSync(folder, { withFileTypes: true })
        .filter((f) => f.isFile() && f.name.endsWith('.md'))
        .map((f) => [f.name, readFileSync(join(folder, f.name), 'utf8')]),
    )
  const original = contents()
  const independent = () =>
    new Map(
      [...contents().values()].flatMap((text) => {
        const { fields } = inspectNote(text)
        return typeof fields.id === 'string' ? [[fields.id, String(fields.title)] as const] : []
      }),
    )
  try {
    const rows = c.read()
    if (entry.refusal) {
      if (id === 'broken-header') {
        assert(rows.some((r) => r.id === 'a'))
        assert(c.check().some((p) => p.row === 'broken.md'))
        await c.write([{ op: 'remove', row: 'broken.md' }])
      } else await c.write([{ op: 'set', id: 'a', fields: { name: 'Changed' } }])
      return { status: 'failed', reason: 'Expected a safe refusal' }
    }
    const model = independent()
    assert.deepEqual(new Map(rows.filter((r) => r.id !== null).map((r) => [r.id, r.fields.name])), model)
    const noop = await c.prepare([])
    noop.commit()
    assert.deepEqual(contents(), original)
    if (id === 'random-sequences')
      return { status: 'working', ...(await recordSequences(c, independent, 20261126)) }
    const update = await c.prepare([
      { op: 'set', id: 'a', fields: { name: 'Changed' } },
      { op: 'remove', id: 'b' },
      { op: 'add', fields: { id: 'The Hobbit', name: 'New' } },
    ])
    const committed = update.commit()
    model.set('a', 'Changed')
    model.delete('b')
    model.set('The Hobbit', 'New')
    assert.deepEqual(independent(), model)
    assert(existsSync(join(folder, 'the-hobbit.md')))
    for (const [name, text] of original) {
      const p = inspectNote(text)
      if (p.fields.id === 'a')
        assert.equal(readFileSync(join(folder, name), 'utf8'), text.replace('First', 'Changed'))
      else if (p.fields.id !== 'b') assert.equal(readFileSync(join(folder, name), 'utf8'), text)
    }
    committed.restore()
    assert.deepEqual(contents(), original)
    return { status: 'working' }
  } catch (error) {
    if (!isSame(contents(), original)) return { status: 'damaged', reason: String(error) }
    const code = (error as { code?: string }).code
    return entry.refusal?.includes(code ?? '')
      ? { status: 'refused', reason: code + ': ' + String(error) }
      : { status: 'failed', reason: String(error) }
  }
}
function isSame(a: Map<string, string>, b: Map<string, string>) {
  return a.size === b.size && [...a].every(([k, v]) => b.get(k) === v)
}
exercise(JSON.parse(readFileSync(0, 'utf8')))
  .then((result) => process.stdout.write(JSON.stringify(result)))
  .catch((e) => {
    process.stderr.write(String(e))
    process.exitCode = 1
  })
