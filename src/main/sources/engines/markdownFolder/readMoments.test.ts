// A Markdown folder's reads at one moment of a write share one look at the folder (runner.ts:
// the snapshot after the action, the plan's check and its copy; the landed snapshot and contract
// check after the swaps). The check just before the swaps always looks again, and so does every
// read after a swap or a put-back, or once the moment is over: the landed check never reuses the
// commit's own read after its swaps.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runAction } from '../../../actions/runner'
import { forgetParsedSources } from '../../parsedSources'
import { markdownFolder } from './markdownFolder'

const contract = { identifier: 'id', fields: { id: { key: 'id', type: 'text' }, title: { key: 'title', type: 'text' } } }
const page = (n: number, title = `Note ${n}`) => `---\nid: n${n}\ntitle: ${title}\n---\nMade-up text ${n}.\n`
let folder: string
const titles = (rows: Array<{ fields: Record<string, unknown> }>) => rows.map(row => row.fields.title)
const titled = (snapshot: Record<string, string>) => Object.values(snapshot).map(json => JSON.parse(json).title)
const retitle = (title: string) => [{ op: 'set' as const, id: 'n1', fields: { title } }]

beforeEach(() => {
  forgetParsedSources()
  folder = join(realpathSync(mkdtempSync(join(tmpdir(), 'read-moments-'))), 'notes')
  mkdirSync(folder)
  for (const n of [1, 2]) writeFileSync(join(folder, `note-${n}.md`), page(n))
})
afterEach(() => rmSync(join(folder, '..'), { recursive: true, force: true }))

it('reads in one moment share one look; once it is over, the next read looks again', () => {
  const notes = markdownFolder(folder, contract)
  notes.moment(true)
  expect(titles(notes.read())).toEqual(['Note 1', 'Note 2'])
  writeFileSync(join(folder, 'note-2.md'), page(2, 'Edited'))
  expect(titled(notes.snapshot())).toEqual(['Note 1', 'Note 2'])
  notes.moment(false)
  expect(titled(notes.snapshot())).toEqual(['Note 1', 'Edited'])
})

it('an edit made after the copy was prepared, inside the moment, is still refused before any swap', async () => {
  const notes = markdownFolder(folder, contract)
  notes.moment(true)
  notes.read()
  const prepared = await notes.prepare(retitle('Mine'), { verify() {} })
  writeFileSync(join(folder, 'note-2.md'), page(2, 'Edited outside'))
  expect(() => prepared.commit()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  expect(readFileSync(join(folder, 'note-1.md'), 'utf8')).toBe(page(1))
  // A refused commit ends what the moment saw: the next read sees the outside edit.
  expect(titled(notes.snapshot())).toEqual(['Note 1', 'Edited outside'])
  notes.moment(false)
})

it('after its swaps, a commit looks again, so the landed check sees what is on disk', async () => {
  const notes = markdownFolder(folder, contract)
  notes.moment(true)
  notes.read()
  const prepared = await notes.prepare(retitle('Mine'), { verify() {} })
  prepared.commit()
  expect(titled(notes.snapshot())).toEqual(['Mine', 'Note 2'])
  notes.moment(false)
})

it('the commit\'s own read after its swaps is never kept for the landed check, even inside a moment', async () => {
  const notes = markdownFolder(folder, contract)
  notes.moment(true)
  notes.read()
  ;(await notes.prepare(retitle('Mine'), { verify() {} })).commit()
  // Edited from outside after the commit's last read: the landed snapshot must see it.
  writeFileSync(join(folder, 'note-2.md'), page(2, 'Edited outside'))
  expect(titled(notes.snapshot())).toEqual(['Mine', 'Edited outside'])
  notes.moment(false)
})

it('an outside edit between the commit\'s last read and the landed check is caught by the landed check, and the write is put back', async () => {
  const notes = markdownFolder(folder, contract)
  // The edit lands the moment the commit is over, before the runner's landed check reads.
  const source = { ...notes, async prepare(steps: never, opts: never) {
    const prepared = await notes.prepare(steps, opts)
    return { ...prepared, commit(...hooks: never[]) {
      const done = prepared.commit(...hooks)
      writeFileSync(join(folder, 'note-2.md'), page(2, 'Edited outside'))
      return done
    } }
  } }
  const ext = { schema: { id: 't', actions: { retitle: { title: 'R', description: 'R', access: 'write', uses: ['notes'], returns: { type: 'nothing', meaning: '-' } } } },
    code: { retitle: async () => ({ plan: { notes: retitle('Mine') } }) } }
  await expect(runAction(ext as never, 'retitle', {}, { notes: source as never })).rejects.toMatchObject({ code: 'check-failed', details: { putBack: ['notes'] } })
  // The swapped page is put back; the outside edit is left as it is.
  expect(readFileSync(join(folder, 'note-1.md'), 'utf8')).toBe(page(1))
  expect(readFileSync(join(folder, 'note-2.md'), 'utf8')).toBe(page(2, 'Edited outside'))
})

it('putting a commit back ends what the moment saw, too', async () => {
  const notes = markdownFolder(folder, contract)
  notes.moment(true)
  notes.read()
  const done = (await notes.prepare(retitle('Mine'), { verify() {} })).commit()
  expect(titled(notes.snapshot())).toEqual(['Mine', 'Note 2'])
  done.restore()
  expect(titled(notes.snapshot())).toEqual(['Note 1', 'Note 2'])
  notes.moment(false)
})

it('moments nest: the folder is looked at again only once the outer one is over', () => {
  const notes = markdownFolder(folder, contract)
  notes.moment(true)
  notes.moment(true)
  notes.read()
  writeFileSync(join(folder, 'note-1.md'), page(1, 'Edited'))
  notes.moment(false)
  expect(titles(notes.read())).toEqual(['Note 1', 'Note 2'])
  notes.moment(false)
  expect(titles(notes.read())).toEqual(['Edited', 'Note 2'])
})
