import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { parseRegistry, recoverStoredPaths } from './itemRegistry'
import { AGENT, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, until } from './testWorkspace'

afterEach(closeWorkspaces)

const REGISTRY = '.cooperate/extensions/registry.json'
const listed = async (workspace: Awaited<ReturnType<typeof openWorkspace>>) => done(await workspace.items.run(AGENT, 'list', { archived: true })).items as Array<{ id: string; name: string; missing?: boolean; path: string }>

describe('the item registry (REQ-028.4 – .6)', () => {
  it('T-U-077 an entry records extension, kind, path, savedIn, archivedAt and updatedAt', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const entry = JSON.parse(await workspace.read(REGISTRY))[board]
    expect(Object.keys(entry).sort()).toStrictEqual(['archivedAt', 'extension', 'kind', 'path', 'savedIn', 'updatedAt'])
    expect(entry).toMatchObject({ extension: 'notes-fixture', kind: 'board', path: `.cooperate/extensions/notes-fixture/${board}`, savedIn: 'workspace', archivedAt: null })
    expect(entry.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    expect(JSON.parse(await workspace.read(REGISTRY))[board].archivedAt).toMatch(/^\d{4}-/)
  })

  it('T-U-077 a registry file is trusted only when every entry is whole', () => {
    expect(parseRegistry('{}')).toStrictEqual({})
    expect(parseRegistry('not json')).toBeNull()
    expect(parseRegistry('[]')).toBeNull()
    expect(parseRegistry(JSON.stringify({ itm_0000aa: { extension: 'x' } }))).toBeNull()
    expect(parseRegistry(JSON.stringify({ nope: { extension: 'x', kind: 'k', path: 'p', savedIn: 'workspace', archivedAt: null, updatedAt: 't' } }))).toBeNull()
  })

  it('T-U-077 an entry whose path leaves the workspace makes the registry corrupt: it is set aside and rebuilt, and nothing outside is touched', async () => {
    const entry = (path: unknown) => JSON.stringify({ itm_0000aa: { extension: 'x', kind: 'k', path, savedIn: 'folder', archivedAt: null, updatedAt: 't' } })
    expect(parseRegistry(entry('people/northwind'))).not.toBeNull()
    for (const path of ['../x', '../../Documents/x', 'a/../../x', '/etc', 'C:/Users/x', 'a\\..\\x', './a', 'a//b', 'a/', '', 7]) expect(parseRegistry(entry(path)), String(path)).toBeNull()

    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const outside = path.join(path.dirname(workspace.dir), `outside-${path.basename(workspace.dir)}`)
    await fsp.mkdir(outside)
    await fsp.writeFile(path.join(outside, 'keep.txt'), 'not an item')
    try {
      await workspace.items.close()
      const registry = JSON.parse(await workspace.read(REGISTRY))
      registry.itm_0000aa = { ...registry[board], path: `../${path.basename(outside)}`, savedIn: 'folder' }
      await fsp.writeFile(workspace.path(REGISTRY), JSON.stringify(registry))
      await workspace.reopen()
      expect((await fsp.readdir(workspace.path('.cooperate/extensions'))).filter(name => name.startsWith('registry.json.corrupt-'))).toHaveLength(1)
      expect(Object.keys(JSON.parse(await workspace.read(REGISTRY)))).toStrictEqual([board])
      // The user's Delete can't reach it: there is no such item any more.
      await expect(workspace.items.deleteItem('itm_0000aa')).resolves.toMatchObject({ ok: false, code: 'no-such-item' })
      await expect(fsp.readFile(path.join(outside, 'keep.txt'), 'utf8')).resolves.toBe('not an item')
    } finally { await fsp.rm(outside, { recursive: true, force: true }) }
  })

  it('T-U-077 a corrupt registry is set aside and rebuilt by scanning the item folders', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const kept = await newBoard(workspace, 'Kept in a folder')
    await workspace.items.keepInWorkspace(kept, 'notes/boards/kept')
    const note = await addNote(workspace, board, 'Still here')
    await workspace.items.close()
    await fsp.writeFile(workspace.path(REGISTRY), '{ "itm_7c2e19": { "extension": ')
    // The folder-kept item is found again by walking the workspace: its extension declares no folder.
    await workspace.reopen()
    const names = (await fsp.readdir(workspace.path('.cooperate/extensions'))).filter(name => name.startsWith('registry.json.corrupt-'))
    expect(names).toHaveLength(1)
    await expect(workspace.read('.cooperate/extensions', names[0]!)).resolves.toBe('{ "itm_7c2e19": { "extension": ')
    const rebuilt = JSON.parse(await workspace.read(REGISTRY))
    expect(Object.keys(rebuilt).sort()).toStrictEqual([board, kept].sort())
    expect(rebuilt[kept]).toMatchObject({ path: 'notes/boards/kept', savedIn: 'folder' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Still here')
  })

  it('T-U-077 a folder that appears is registered within 5 s, keeping its id', async () => {
    const source = await openWorkspace()
    const board = await newBoard(source, 'Pulled through git')
    const note = await addNote(source, board, 'Came with the folder')
    const workspace = await openWorkspace()
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await fsp.cp(source.path(`.cooperate/extensions/notes-fixture/${board}`), workspace.path(`.cooperate/extensions/notes-fixture/${board}`), { recursive: true })
    const waited = await until(async () => (await listed(workspace)).some(item => item.id === board))
    expect(waited).toBeLessThan(5000)
    expect(events).toContain(`changed:${board}`)
    expect(done(await workspace.items.run(AGENT, 'read', { item: 'Pulled through git', record: note })).body).toBe('Came with the folder')
  })

  it('T-U-077 an item kept in an ordinary folder is registered when the folder is copied or pulled into another workspace, with its id', async () => {
    const source = await openWorkspace()
    const kept = await newBoard(source, 'Northwind')
    const note = await addNote(source, kept, 'Travels with the folder')
    done(await source.items.keepInWorkspace(kept, 'people/northwind'))
    await source.items.close()

    // Already there when the workspace opens (a clone): registered at load.
    const cloned = await openWorkspace([knownExtension(NOTES_MANIFEST)], { load: false })
    await fsp.cp(source.path('people/northwind'), cloned.path('people/northwind'), { recursive: true })
    await cloned.items.load()
    expect(JSON.parse(await cloned.read(REGISTRY))[kept]).toMatchObject({ extension: 'notes-fixture', path: 'people/northwind', savedIn: 'folder' })

    // Appearing while the workspace is open (a pull): registered within 5 s, and told.
    const workspace = await openWorkspace()
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await fsp.cp(source.path('people/northwind'), workspace.path('clients/2026/northwind'), { recursive: true })
    const waited = await until(async () => (await listed(workspace)).some(item => item.id === kept))
    expect(waited).toBeLessThan(5000)
    expect(events).toContain(`changed:${kept}`)
    expect((await listed(workspace)).find(item => item.id === kept)).toMatchObject({ name: 'Northwind', path: 'clients/2026/northwind' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: kept, record: note })).body).toBe('Travels with the folder')

    // With the registry deleted, the next open finds it again under the same id.
    await workspace.items.close()
    await fsp.rm(workspace.path(REGISTRY))
    await workspace.reopen()
    expect(JSON.parse(await workspace.read(REGISTRY))[kept]).toMatchObject({ path: 'clients/2026/northwind', savedIn: 'folder' })
  })

  it('T-U-077 the walk for kept items leaves alone hidden folders, node_modules, links, unknown extensions and what is inside an item', async () => {
    const source = await openWorkspace()
    const kept = await newBoard(source, 'Northwind')
    done(await source.items.keepInWorkspace(kept, 'people/northwind'))
    await source.items.close()
    const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST)], { load: false })
    const copyTo = (...parts: string[]) => fsp.cp(source.path('people/northwind'), workspace.path(...parts), { recursive: true })
    await copyTo('node_modules/some-package/northwind')
    await copyTo('.git/northwind')
    await copyTo('.venv/lib/northwind')
    await copyTo('people/northwind')
    // An item folder is not looked into: a copy nested in its files is an attachment, not an item.
    await copyTo('people/northwind/files/nested')
    await fsp.mkdir(workspace.path('other'), { recursive: true })
    await fsp.symlink(workspace.path('people'), workspace.path('other/linked-people'))
    await fsp.mkdir(workspace.path('stray'), { recursive: true })
    await fsp.writeFile(workspace.path('stray/item.yaml'), stringify({ id: 'itm_aaaaaa', extension: 'unknown-thing', kind: 'x', name: 'Stray' }))
    await fsp.mkdir(workspace.path('broken'), { recursive: true })
    await fsp.writeFile(workspace.path('broken/item.yaml'), ': not yaml: [')
    // An item.yaml at the workspace's own root is not an item folder.
    await fsp.copyFile(source.path('people/northwind/item.yaml'), workspace.path('item.yaml'))
    await workspace.items.load()
    await new Promise(resolve => setTimeout(resolve, 900))
    expect((await listed(workspace)).map(item => item.path)).toStrictEqual(['people/northwind'])
  })

  it('T-U-077 a corrupt registry\'s legible paths are looked in when rebuilding, and unsafe ones are not', async () => {
    expect(recoverStoredPaths('{ "itm_0000aa": { "path": "people/northwind", "x": 1 }, "b": { "path": "../outside" }, "c": { "path": "/abs" }, "d": { "path": "a/./b" }, "e": {"path":"deep/er/item"')).toStrictEqual(['people/northwind', 'deep/er/item'])
    expect(recoverStoredPaths('nothing here')).toStrictEqual([])
    const workspace = await openWorkspace()
    const kept = await newBoard(workspace, 'Deep down')
    // Deeper than the walk goes: found again only because the old registry still names it.
    const deep = 'a/b/c/d/e/f/g/h/i/j/deep-down'
    done(await workspace.items.keepInWorkspace(kept, deep))
    await workspace.items.close()
    await fsp.writeFile(workspace.path(REGISTRY), `${(await workspace.read(REGISTRY)).trimEnd().slice(0, -1)}`)
    await workspace.reopen()
    expect(JSON.parse(await workspace.read(REGISTRY))[kept]).toMatchObject({ path: deep, savedIn: 'folder' })
  })

  it('T-U-077 a folder whose id is taken gets a new id, and the log records it', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace, 'Original')
    const folder = `.cooperate/extensions/notes-fixture/${board}`
    await fsp.cp(workspace.path(folder), workspace.path('.cooperate/extensions/notes-fixture/copied-by-hand'), { recursive: true })
    await until(async () => (await listed(workspace)).length === 2)
    const copy = (await listed(workspace)).find(item => item.id !== board)!
    expect(copy.id).toMatch(/^itm_[0-9a-f]{6}$/)
    expect(copy.path).toBe('.cooperate/extensions/notes-fixture/copied-by-hand')
    expect(parse(await workspace.read(copy.path, 'item.yaml')).id).toBe(copy.id)
    expect(parse(await workspace.read(folder, 'item.yaml')).id).toBe(board)
    const entries = done(await workspace.items.run(AGENT, 'history', { item: copy.id })).entries
    expect(entries[0]).toMatchObject({ by: { kind: 'file' }, changes: [{ action: 'set', fields: ['id'] }] })
  })

  it('T-U-077 a folder of an extension never installed here is left alone', async () => {
    const workspace = await openWorkspace()
    await fsp.mkdir(workspace.path('.cooperate/extensions/unknown-thing/stray'), { recursive: true })
    await fsp.writeFile(workspace.path('.cooperate/extensions/unknown-thing/stray/item.yaml'), stringify({ id: 'itm_aaaaaa', extension: 'unknown-thing', kind: 'x', name: 'Stray' }))
    await new Promise(resolve => setTimeout(resolve, 500))
    await expect(listed(workspace)).resolves.toStrictEqual([])
  })

  it('T-U-077 a folder removed outside is marked missing, at once and at the next load; put back, it returns', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace, 'Going away')
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    // Out of the walk's sight (a hidden folder): moved to an ordinary folder it would be followed there instead.
    const aside = path.join(workspace.dir, '.aside')
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await fsp.rename(folder, aside)
    await until(async () => JSON.parse(await workspace.read(REGISTRY))[board].missing === true)
    expect(events).toContain(`changed:${board}`)
    expect((await listed(workspace))[0]).toMatchObject({ id: board, name: 'Going away', missing: true })
    await expect(workspace.items.view(board)).resolves.toMatchObject({ missing: true })
    await expect(workspace.items.run(AGENT, 'show', { item: board })).resolves.toMatchObject({ ok: false, code: 'no-such-item', missing: true })
    await workspace.reopen()
    expect(JSON.parse(await workspace.read(REGISTRY))[board].missing).toBe(true)
    await fsp.rename(aside, folder)
    await until(async () => JSON.parse(await workspace.read(REGISTRY))[board].missing === undefined)
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).name).toBe('Going away')
  })
})
