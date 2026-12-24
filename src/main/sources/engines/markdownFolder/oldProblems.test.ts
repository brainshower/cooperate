// A value with a problem already in a note never blocks a change to another field, and never lets a
// new value with a problem of its own in (REQ-012 c4, REQ-010 c6, T-U-035). All notes are made up.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { markdownFolder } from './markdownFolder'

let dir: string
beforeEach(() => { dir = join(mkdtempSync(join(tmpdir(), 'markdown-old-problems-')), 'notes'); mkdirSync(dir) })
afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }))
const fields = { id: { type: 'text' }, n: { type: 'number', min: 0 }, yes: { type: 'yesno' }, c: { type: 'choice', allowed: ['Red', 'Blue'] }, day: { type: 'date' }, list: { type: 'list', of: 'number' }, note: { type: 'text', required: true } }
const BAD = { yaml: '---\nid: a\nn: abc\nyes: maybe\nc: Green\nday: 2026-01-01T10:00:00Z\nlist: [x]\n---\n', toml: '+++\nid = "a"\nn = "abc"\nyes = "maybe"\nc = "Green"\nday = "2026-01-01T10:00:00Z"\nlist = ["x"]\n+++\n' }
function open(text: string) {
  const path = join(dir, 'a.md'); writeFileSync(path, text); writeFileSync(join(dir, 'other.md'), '---\nid: b\nn: 1\nnote: x\n---\n')
  const c = markdownFolder(dir, { identifier: 'id', fields })
  c.read()
  return { c, disk: () => readFileSync(path, 'utf8') }
}
for (const format of ['yaml', 'toml'] as const) {
  it.each([['n', 'xyz'], ['n', -9], ['yes', 'perhaps'], ['c', 'Purple'], ['day', 'soon'], ['day', '2026-02-02T09:00:00Z'], ['list', ['y']]])(`T-U-035 ${format}: a new bad %s (%j) is refused where the old one was bad too`, async (field, value) => {
    const { c, disk } = open(BAD[format])
    await expect(c.write([{ op: 'set', id: 'a', fields: { [field]: value } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', row: 'a.md', field }] })
    expect(disk()).toBe(BAD[format])
  })
  it(`T-U-035 ${format}: the same bad values written again, or left alone, block nothing, and each can be fixed on its own`, async () => {
    const { c, disk } = open(BAD[format])
    await c.write([{ op: 'set', id: 'a', fields: { n: 'abc', yes: 'maybe', c: 'Green', day: '2026-01-01T10:00:00Z', list: ['x'] } }])
    expect(disk()).toBe(BAD[format])
    await c.write([{ op: 'set', id: 'a', fields: { day: '2026-01-01' } }])
    await c.write([{ op: 'set', id: 'a', fields: { note: 'x' } }])
    expect(c.check().map(p => p.field)).toEqual(['n', 'yes', 'c', 'list'])
  })
}
