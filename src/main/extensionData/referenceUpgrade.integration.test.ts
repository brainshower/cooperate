// The reference extension's own upgrade (Extensions REQ-023, REQ-034): its
// format-1 sample item, copied into a workspace, is upgraded at load by the
// real isolated runner and comes out as a valid format-2 item.
import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { invalidFields } from './fieldChecks'
import { AGENT, closeWorkspaces, done, knownExtension, openWorkspace } from './testWorkspace'

const reference = path.resolve('resources/skills/cooperate-build-extension/reference')
const ITEM = 'itm_5a17c0'

afterEach(closeWorkspaces)

async function referenceExtension() {
  const manifest: unknown = JSON.parse(await fsp.readFile(path.join(reference, 'manifest.json'), 'utf8'))
  const upgradeSource = await fsp.readFile(path.join(reference, 'upgrade.js'), 'utf8')
  return knownExtension(manifest, { version: 2, upgradeSource })
}

describe('the reference extension\'s upgrade', () => {
  it('T-I-004 upgrades its format-1 sample item to format 2, and the result passes the new declaration', async () => {
    const extension = await referenceExtension()
    const workspace = await openWorkspace([extension], { load: false })
    await fsp.cp(path.join(reference, 'sample-format-1'), workspace.path('.cooperate', 'extensions', extension.id, ITEM), { recursive: true })
    await workspace.items.load()

    const shown = done(await workspace.items.run(AGENT, 'show', { item: ITEM }))
    expect(shown).toMatchObject({ id: ITEM, kind: 'reading-list', name: 'Pricing and positioning', formatVersion: 2, readOnly: null })
    // "Pricing" and "pricing" were one place; "Positioning" another.
    expect(shown.counts).toStrictEqual({ book: 4, section: 2 })

    const { records } = done<{ records: Array<{ id: string; kind: string; fields: Record<string, unknown> }> }>(await workspace.items.run(AGENT, 'records', { item: ITEM }))
    const sections = records.filter(record => record.kind === 'section')
    const books = records.filter(record => record.kind === 'book')
    expect(sections.map(section => section.fields.name).sort()).toStrictEqual(['Positioning', 'Pricing'])
    // New records get real ids, and the books that named them follow.
    for (const section of sections) expect(section.id).toMatch(/^section_[0-9a-f]{6}$/)
    const sectionNamed = (name: string) => sections.find(section => section.fields.name === name)!.id
    const book = (id: string) => books.find(candidate => candidate.id === id)!
    expect(book('book_3fa2c1').fields).toMatchObject({ status: 'finished', finished: '2026-11-04', section: sectionNamed('Pricing'), cover: 'cover.svg', tags: ['pricing', 'packaging'] })
    expect(book('book_8b10e4').fields).toMatchObject({ status: 'to-read', section: sectionNamed('Positioning') })
    expect(book('book_d41e09').fields).toMatchObject({ status: 'to-read', section: sectionNamed('Pricing') })
    expect(book('book_c2d977').fields.section).toBeUndefined()

    // Every record, read in full, holds only what format 2 declares.
    for (const record of records) {
      const full = done<{ fields: Record<string, unknown>; body: string; links: Record<string, { missing: boolean }> }>(await workspace.items.run(AGENT, 'read', { item: ITEM, record: record.id }))
      const { created: _created, updated: _updated, updatedBy: _updatedBy, ...declared } = full.fields
      expect(declared).not.toHaveProperty('done')
      expect(declared).not.toHaveProperty('shelf')
      expect(invalidFields(extension.declaration.data.recordKinds[record.kind]!, declared, full.body), record.id).toStrictEqual([])
      for (const [name, link] of Object.entries(full.links ?? {})) expect(link.missing, `${record.id} ${name}`).toBe(false)
    }
    // The text and the attached cover (held by the `cover` field) came along.
    const kept = done<{ body: string; fields: Record<string, unknown> }>(await workspace.items.run(AGENT, 'read', { item: ITEM, record: 'book_3fa2c1' }))
    expect(kept.body).toContain('Ask what people will pay **before** building')
    expect(kept.fields.cover).toBe('cover.svg')
    await expect(workspace.exists('.cooperate', 'extensions', extension.id, ITEM, 'files', 'book_3fa2c1', 'cover.svg')).resolves.toBe(true)

    // The old format is kept as a copy, and the log says who did it.
    const { backups } = done<{ backups: Array<{ formatVersion: number }> }>(await workspace.items.run(AGENT, 'backups', { item: ITEM }))
    expect(backups).toMatchObject([{ formatVersion: 1 }])
    const { entries } = done<{ entries: Array<{ by: unknown; changes: Array<{ action: string }> }> }>(await workspace.items.run(AGENT, 'history', { item: ITEM }))
    expect(entries[0]).toMatchObject({ by: { kind: 'cate', reason: 'upgrade' }, changes: [{ action: 'upgrade' }] })
  })

  it('T-I-004 the reference\'s current sample item is already format 2 and is left as it is', async () => {
    const extension = await referenceExtension()
    const workspace = await openWorkspace([extension], { load: false })
    await fsp.cp(path.join(reference, 'sample'), workspace.path('.cooperate', 'extensions', extension.id, ITEM), { recursive: true })
    const before = await workspace.read('.cooperate', 'extensions', extension.id, ITEM, 'records', 'book_8b10e4.md')
    await workspace.items.load()

    expect(done(await workspace.items.run(AGENT, 'show', { item: ITEM }))).toMatchObject({ formatVersion: 2, readOnly: null, counts: { book: 3, section: 2 } })
    await expect(workspace.read('.cooperate', 'extensions', extension.id, ITEM, 'records', 'book_8b10e4.md')).resolves.toBe(before)
    expect(done<{ backups: unknown[] }>(await workspace.items.run(AGENT, 'backups', { item: ITEM })).backups).toStrictEqual([])
    const { records } = done<{ records: Array<{ id: string; kind: string; fields: Record<string, unknown>; invalid?: string[] }> }>(await workspace.items.run(AGENT, 'records', { item: ITEM }))
    for (const record of records) expect(record.invalid ?? [], record.id).toStrictEqual([])
  })
})
