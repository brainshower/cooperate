import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { ATTACHMENT_LIMIT_BYTES } from '../../shared/extensionData'
import { attachmentName, attachmentType, freeName } from './attachments'
import { localItemFs } from './itemFs'
import { AGENT, OTHER_AGENT, addNote, closeWorkspaces, done, folderSnapshot, knownExtension, newBoard, openWorkspace, refusedWith } from './testWorkspace'

afterEach(closeWorkspaces)

async function boardWithFile() {
  const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)])
  const board = await newBoard(workspace)
  const note = await addNote(workspace, board, 'Northwind proposes a 12% uplift')
  const source = workspace.path('pricing-sheet.png')
  await fsp.writeFile(source, Buffer.from('not really a png'))
  const files = workspace.path(`.cooperate/extensions/notes-fixture/${board}/files/${note}`)
  return { workspace, board, note, source, files }
}

describe('attachments (REQ-031)', () => {
  it('T-U-085 attach copies the file to files/<record>/ and lists it on the record', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    const result = done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    expect(result).toStrictEqual({ record: note, attachment: { name: 'pricing-sheet.png', type: 'image/png', bytes: 16 } })
    await expect(fsp.readFile(path.join(files, 'pricing-sheet.png'), 'utf8')).resolves.toBe('not really a png')
    await expect(fsp.readFile(source, 'utf8')).resolves.toBe('not really a png')
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.attachments).toStrictEqual([{ name: 'pricing-sheet.png', type: 'image/png', bytes: 16 }])
    expect(read.fields.updatedBy).toStrictEqual({ kind: 'agent', id: AGENT.id, name: AGENT.name })
    expect(JSON.stringify(read)).not.toContain(workspace.dir)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries[0].changes).toStrictEqual([{ action: 'attach', record: note, kind: 'note' }])
  })

  it('T-U-085 resolves a workspace-relative attachment path and replaces the file field', async () => {
    const { workspace, board, note, files } = await boardWithFile()
    const folder = workspace.path('Shared Drive (Fixture)')
    const nested = 'Opportunities/Olympus 2027 (Dana Ray)/Proposal/x v4.pptx'
    const source = path.join(folder, nested)
    await fsp.mkdir(path.dirname(source), { recursive: true })
    await fsp.writeFile(source, 'first deck')
    const file = path.relative(workspace.dir, source)
    const args = { item: board, record: note, file, field: 'picture' }
    const attach = () => workspace.items.run(AGENT, 'attach', args)
    expect(done(await attach()).attachment.name).toBe('x v4.pptx')
    await fsp.writeFile(source, 'replacement deck')
    const replacement = done(await attach()).attachment.name
    await expect(fsp.readdir(files)).resolves.toStrictEqual([replacement])
    await expect(fsp.readFile(path.join(files, replacement), 'utf8')).resolves.toBe('replacement deck')
    expect(done(await workspace.items.run(AGENT, 'read', args)).fields.picture).toBe(replacement)
    expect(refusedWith(await workspace.items.run(AGENT, 'attach', { ...args, file: '../outside.pptx' }), 'bad-args').message).toContain('outside')
  })

  it('T-U-085 a second file of the same name is kept beside the first; a panel can hand over the bytes', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    expect(done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source })).attachment.name).toBe('pricing-sheet-2.png')
    const dropped = done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'attach', { item: board, record: note, name: 'notes.txt', data: Buffer.from('dropped on the panel').toString('base64') }))
    expect(dropped.attachment).toStrictEqual({ name: 'notes.txt', type: 'text/plain', bytes: 20 })
    expect((await fsp.readdir(files)).sort()).toStrictEqual(['notes.txt', 'pricing-sheet-2.png', 'pricing-sheet.png'])
    expect(freeName('a.tar.gz', ['a.tar.gz', 'a.tar-2.gz'])).toBe('a.tar-3.gz')
    expect(freeName('README', ['README'])).toBe('README-2')
    expect(attachmentType('Photo.JPG')).toBe('image/jpeg')
    expect(attachmentType('data.bin')).toBe('application/octet-stream')
    expect(attachmentName('../../etc/passwd')).toBe('passwd')
    expect(attachmentName('.hidden')).toBeNull()
  })

  it('T-U-085 with a field, the file is set in that declared file field, and a later one replaces it', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source, field: 'picture' }))
    let read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.fields.picture).toBe('pricing-sheet.png')
    expect(read.attachments).toStrictEqual([])
    const second = workspace.path('newer.png')
    await fsp.writeFile(second, 'newer')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: second, field: 'picture' }))
    read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.fields.picture).toBe('newer.png')
    await expect(fsp.readdir(files)).resolves.toStrictEqual(['newer.png'])
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries[0].changes).toStrictEqual([{ action: 'attach', record: note, kind: 'note', fields: ['picture'] }])
    expect(refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source, field: 'color' }), 'unknown-field')).toMatchObject({ field: 'color' })
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source, field: 'nope' }), 'unknown-field')
    refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, unset: ['picture'] }), 'field-not-changeable')
  })

  it('T-U-085 detach unlists the file and deletes the copy', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source, field: 'picture' }))
    expect(done(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'pricing-sheet.png' }))).toStrictEqual({ record: note, detached: 'pricing-sheet.png' })
    await expect(fsp.readdir(files)).resolves.toStrictEqual(['pricing-sheet-2.png'])
    done(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'pricing-sheet-2.png' }))
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.attachments).toStrictEqual([])
    expect(read.fields.picture).toBeUndefined()
    refusedWith(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'pricing-sheet.png' }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: '../../item.yaml' }), 'bad-args')
    // Removing the record takes its files with it.
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: note }))
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/${board}/files/${note}`)).resolves.toBe(false)
  })

  it('T-U-085 a file over 25 MB, a missing file or a folder is bad-args; nothing is copied', async () => {
    const { workspace, board, note, files } = await boardWithFile()
    const big = workspace.path('big.bin')
    const handle = await fsp.open(big, 'w')
    await handle.truncate(ATTACHMENT_LIMIT_BYTES + 1)
    await handle.close()
    expect(refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: big }), 'bad-args').message).toContain('25 MB')
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: workspace.path('nowhere.png') }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: workspace.dir }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: 'note_000000', file: big }), 'no-such-record')
    await expect(workspace.exists(files)).resolves.toBe(false)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).attachments).toStrictEqual([])
    const exact = workspace.path('exact.bin')
    const atLimit = await fsp.open(exact, 'w')
    await atLimit.truncate(ATTACHMENT_LIMIT_BYTES)
    await atLimit.close()
    expect(done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: exact })).attachment.bytes).toBe(ATTACHMENT_LIMIT_BYTES)
  })

  it('T-U-085 when the record can\'t be written, the copied file is taken out again and the file it would have replaced stays', async () => {
    const fs = localItemFs()
    let failOn: string | null = null
    const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST)], { fs: { ...fs, writeText: async (file, content) => { if (failOn && file.includes(failOn)) throw new Error('disk full'); await fs.writeText(file, content) } } })
    const board = await newBoard(workspace)
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    const note = await addNote(workspace, board, 'With a picture')
    const bare = await addNote(workspace, board, 'No files yet')
    const first = workspace.path('first.png'); await fsp.writeFile(first, 'first')
    const second = workspace.path('second.png'); await fsp.writeFile(second, 'second')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: first, field: 'picture' }))
    const before = await folderSnapshot(folder)
    failOn = 'records'
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: second, field: 'picture' }), 'write-failed')
    refusedWith(await workspace.items.run(AGENT, 'attach', { item: board, record: bare, file: second }), 'write-failed')
    refusedWith(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'first.png' }), 'write-failed')
    failOn = null
    await expect(folderSnapshot(folder)).resolves.toStrictEqual(before)
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/${board}/files/${bare}`)).resolves.toBe(false)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.picture).toBe('first.png')
    // Written whole, the new file replaces the old one.
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: second, field: 'picture' }))
    await expect(fsp.readdir(path.join(folder, 'files', note))).resolves.toStrictEqual(['second.png'])
  })

  it('T-U-085 a panel can\'t attach by path, inside the workspace or outside it: bad-args, and nothing is written', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    const outside = path.join(path.dirname(workspace.dir), `outside-${path.basename(workspace.dir)}.txt`)
    await fsp.writeFile(outside, 'a private key')
    try {
      const own = { kind: 'panel', extension: 'notes-fixture' } as const
      for (const file of [source, 'pricing-sheet.png', outside, '~/.ssh/id_rsa']) {
        expect(refusedWith(await workspace.items.run(own, 'attach', { item: board, record: note, file }), 'bad-args').message, file).toContain('not a path')
        // A name alone doesn't make it bytes, and neither does a field.
        refusedWith(await workspace.items.run(own, 'attach', { item: board, record: note, file, name: 'copy.txt', field: 'picture' }), 'bad-args')
      }
      // Another extension's panel gets no further (it may read notes, not change them).
      await expect(workspace.items.run({ kind: 'panel', extension: 'dashboard-fixture' }, 'attach', { item: board, record: note, file: outside })).resolves.toMatchObject({ ok: false })
      await expect(workspace.exists(files)).resolves.toBe(false)
      expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).attachments).toStrictEqual([])
      expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries.some((entry: { changes: Array<{ action: string }> }) => entry.changes.some(change => change.action === 'attach'))).toBe(false)
      // The same path is still an agent's to attach; a panel still hands over bytes.
      expect(done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: outside })).attachment.bytes).toBe(13)
      expect(done(await workspace.items.run(own, 'attach', { item: board, record: note, name: 'dropped.txt', data: Buffer.from('bytes').toString('base64') })).attachment.name).toBe('dropped.txt')
    } finally { await fsp.rm(outside, { force: true }) }
  })

  it('T-U-086 an attachment that is a symbolic link is not listed, served, detached or written through', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    const secret = workspace.path('secret.txt')
    await fsp.writeFile(secret, 'a private key')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    await fsp.symlink(secret, path.join(files, 'linked.txt'))
    const own = { kind: 'panel', extension: 'notes-fixture' } as const
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).attachments).toStrictEqual([{ name: 'pricing-sheet.png', type: 'image/png', bytes: 16 }])
    for (const caller of [own, AGENT]) refusedWith(await workspace.items.attachmentPath(caller, board, note, 'linked.txt'), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'linked.txt' }), 'bad-args')
    await expect(fsp.readFile(secret, 'utf8')).resolves.toBe('a private key')
    // The real file beside it is still served.
    await expect(workspace.items.attachmentPath(own, board, note, 'pricing-sheet.png')).resolves.toMatchObject({ ok: true })

    // A record's whole files folder that is a link: nothing in it is an attachment, and nothing is written into it.
    const other = await addNote(workspace, board, 'A second note')
    const elsewhere = workspace.path('elsewhere')
    await fsp.mkdir(elsewhere)
    await fsp.writeFile(path.join(elsewhere, 'id_rsa.txt'), 'another private key')
    await fsp.symlink(elsewhere, path.join(path.dirname(files), other))
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: other })).attachments).toStrictEqual([])
    refusedWith(await workspace.items.attachmentPath(own, board, other, 'id_rsa.txt'), 'bad-args')
    refusedWith(await workspace.items.run(own, 'attach', { item: board, record: other, name: 'planted.txt', data: Buffer.from('x').toString('base64') }), 'bad-args')
    await expect(fsp.readdir(elsewhere)).resolves.toStrictEqual(['id_rsa.txt'])
  })

  it('T-U-086 an attachment is served to the item\'s own panel and to extensions that declared reading that kind of record, and to no other', async () => {
    const { workspace, board, note, source, files } = await boardWithFile()
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    const group = done(await workspace.items.run(AGENT, 'add', { item: board, kind: 'group', set: { name: 'Pricing' } })).record.id
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: group, file: source }))
    const expected = { ok: true, path: path.join(files, 'pricing-sheet.png'), type: 'image/png' }
    await expect(workspace.items.attachmentPath({ kind: 'panel', extension: 'notes-fixture' }, board, note, 'pricing-sheet.png')).resolves.toStrictEqual(expected)
    // The dashboard declared reading notes, not groups; the tracker declared nothing.
    await expect(workspace.items.attachmentPath({ kind: 'panel', extension: 'dashboard-fixture' }, board, note, 'pricing-sheet.png')).resolves.toStrictEqual(expected)
    refusedWith(await workspace.items.attachmentPath({ kind: 'panel', extension: 'dashboard-fixture' }, board, group, 'pricing-sheet.png'), 'not-declared')
    refusedWith(await workspace.items.attachmentPath({ kind: 'panel', extension: 'tracker-fixture' }, board, note, 'pricing-sheet.png'), 'not-declared')
    // An agent reads any item; names that aren't attachments are refused.
    await expect(workspace.items.attachmentPath(OTHER_AGENT, board, note, 'pricing-sheet.png')).resolves.toStrictEqual(expected)
    refusedWith(await workspace.items.attachmentPath(AGENT, board, note, 'other.png'), 'bad-args')
    refusedWith(await workspace.items.attachmentPath(AGENT, board, note, `../../records/${note}.md`), 'bad-args')
    refusedWith(await workspace.items.attachmentPath(AGENT, board, 'note_000000', 'pricing-sheet.png'), 'no-such-record')
    refusedWith(await workspace.items.attachmentPath(AGENT, 'itm_000000', note, 'pricing-sheet.png'), 'no-such-item')
  })
})
