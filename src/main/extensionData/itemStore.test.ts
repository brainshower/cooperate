import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { NOTES_MANIFEST, TRACKER_MANIFEST, DASHBOARD_MANIFEST } from '../../shared/__fixtures__/declarations'
import { BRAND } from '../../shared/brand'
import { ITEM_ID_PATTERN, type DataChangeSet } from '../../shared/extensionData'
import { localItemFs } from './itemFs'
import { AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith } from './testWorkspace'

afterEach(closeWorkspaces)

const NOTES_IN_FOLDER = { ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, newItemsIn: { folder: 'notes/boards' } } }
const history = async (folder: string) => {
  const dir = path.join(folder, '.history')
  const lines: Array<{ by: unknown; changes: Array<{ action: string; fields?: string[] }> }> = []
  for (const name of (await fsp.readdir(dir)).sort()) for (const line of (await fsp.readFile(path.join(dir, name), 'utf8')).split('\n')) if (line) lines.push(JSON.parse(line))
  return lines
}

describe('items and their folders (REQ-028)', () => {
  it('T-U-075 data new makes the folder layout in the workspace\'s own storage, registered', async () => {
    const workspace = await openWorkspace()
    const result = done(await workspace.items.run(AGENT, 'new', { extension: 'Notes Fixture', name: 'Vendor renewal', description: 'Renewal terms' }))
    const id = result.item.id as string
    expect(result).toStrictEqual({ item: { id, name: 'Vendor renewal', extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 1 }, kind: 'board', savedIn: 'workspace', open: true, inControl: true } })
    const folder = `.cooperate/extensions/notes-fixture/${id}`
    expect(parse(await workspace.read(folder, 'item.yaml'))).toMatchObject({ id, extension: 'notes-fixture', kind: 'board', name: 'Vendor renewal', description: 'Renewal terms', settings: {}, formatVersion: 1, archivedAt: null, controllers: [AGENT.id] })
    const readme = await workspace.read(folder, 'README.md')
    expect(readme).toContain('Vendor renewal')
    expect(readme).toContain(BRAND.name)
    expect(readme).toContain('Notes Fixture extension')
    expect(readme).toContain('| color | Paper color | choice |')
    expect(readme).toContain('groups')
    expect(readme).not.toMatch(/\bapp\b/)
    await expect(workspace.exists(folder, 'records')).resolves.toBe(true)
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[id]).toMatchObject({ extension: 'notes-fixture', kind: 'board', path: folder, savedIn: 'workspace', archivedAt: null })
    expect(workspace.opened).toStrictEqual([id])
  })

  it('T-U-075 in a declared folder the item is saved under a slug of its name, de-duplicated', async () => {
    const workspace = await openWorkspace([knownExtension(NOTES_IN_FOLDER)])
    const first = done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Q1 Planning: Ideas!' }))
    const second = done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Q1 planning ideas' }))
    expect(first.item.savedIn).toBe('folder')
    const registry = JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))
    expect(registry[first.item.id].path).toBe('notes/boards/q1-planning-ideas')
    expect(registry[second.item.id].path).toBe('notes/boards/q1-planning-ideas-2')
    expect(registry[second.item.id].savedIn).toBe('folder')
    expect(parse(await workspace.read('notes/boards/q1-planning-ideas-2/item.yaml')).name).toBe('Q1 planning ideas')
    await expect(workspace.exists('notes/boards/q1-planning-ideas/README.md')).resolves.toBe(true)
  })

  it('T-U-076 item ids are itm_ and six hex digits, and never repeat', async () => {
    const workspace = await openWorkspace()
    const ids = new Set<string>()
    for (let index = 0; index < 12; index += 1) ids.add(await newBoard(workspace, `Board ${index}`))
    expect(ids.size).toBe(12)
    for (const id of ids) expect(id).toMatch(ITEM_ID_PATTERN)
  })

  it('T-U-076 a single kind\'s item is made once, lazily, named after the extension', async () => {
    const workspace = await openWorkspace([knownExtension(DASHBOARD_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(NOTES_MANIFEST)])
    await expect(workspace.exists('.cooperate/extensions/dashboard-fixture')).resolves.toBe(false)
    const [first, second, opened] = await Promise.all([workspace.items.run(AGENT, 'list', {}), workspace.items.run(USER, 'list', {}), workspace.items.resolveOpenTarget(AGENT, 'dashboard-fixture')])
    const dashboards = done(first).items.filter((item: { kind: string }) => item.kind === 'dashboard')
    expect(dashboards).toHaveLength(1)
    expect(dashboards[0]).toMatchObject({ name: 'Dashboard Fixture', kind: 'dashboard' })
    expect(done(second).items.filter((item: { kind: string }) => item.kind === 'dashboard')).toHaveLength(1)
    expect(done(opened).item.id).toBe(dashboards[0].id)
    await workspace.reopen()
    expect(done(await workspace.items.run(AGENT, 'list', {})).items.filter((item: { kind: string }) => item.kind === 'dashboard').map((item: { id: string }) => item.id)).toStrictEqual([dashboards[0].id])
  })

  it('T-U-076 a single kind\'s item is made the first time it is read by name: show, history, records by item and across the extension', async () => {
    // One dashboard per workspace, and any number of pin lists beside it.
    const PINBOARD = { ...DASHBOARD_MANIFEST, data: {
      itemKinds: { dashboard: { label: 'dashboard', plural: 'dashboards', actions: ['open'], single: true }, list: { label: 'list', plural: 'lists', actions: ['new', 'open'], records: ['pin'] } },
      recordKinds: { pin: { label: 'pin', plural: 'pins', fields: {} } },
    } }
    const fresh = () => openWorkspace([knownExtension(PINBOARD), knownExtension(TRACKER_MANIFEST), knownExtension(NOTES_MANIFEST)])
    const registered = async (workspace: Awaited<ReturnType<typeof fresh>>) => Object.keys(JSON.parse(await workspace.read('.cooperate/extensions/registry.json').catch(() => '{}')))

    // show, by the extension's name, in a workspace where nothing listed or opened it yet.
    let workspace = await fresh()
    await expect(registered(workspace)).resolves.toStrictEqual([])
    const shown = done(await workspace.items.run(AGENT, 'show', { item: 'Dashboard Fixture' }))
    expect(shown).toMatchObject({ name: 'Dashboard Fixture', kind: 'dashboard', extension: { id: 'dashboard-fixture' } })
    await expect(registered(workspace)).resolves.toStrictEqual([shown.id])
    // Made once: reading it again, by name or id, or listing, makes no second one.
    expect(done(await workspace.items.run(USER, 'show', { item: 'dashboard fixture' })).id).toBe(shown.id)
    expect(done(await workspace.items.run(AGENT, 'history', { item: shown.id })).entries).toHaveLength(1)
    expect(done(await workspace.items.run(AGENT, 'list', {})).items.map((item: { id: string }) => item.id)).toStrictEqual([shown.id])

    // history and records <item> by name.
    workspace = await fresh()
    expect(done(await workspace.items.run(AGENT, 'history', { item: 'Dashboard Fixture' })).entries[0].changes).toStrictEqual([{ action: 'new' }])
    workspace = await fresh()
    expect(done(await workspace.items.run(AGENT, 'records', { item: 'Dashboard Fixture' }))).toStrictEqual({ records: [], total: 0, items: 0, nextCursor: null })
    await expect(registered(workspace)).resolves.toHaveLength(1)

    // records across the extension is a read of it too: its one item is there afterwards, made once.
    workspace = await fresh()
    expect(done(await workspace.items.run(AGENT, 'records', { extension: 'dashboard-fixture', kind: 'pin' }))).toStrictEqual({ records: [], total: 0, items: 0, nextCursor: null })
    const single = await registered(workspace)
    expect(single).toHaveLength(1)
    await expect(workspace.items.view(single[0]!)).resolves.toMatchObject({ kind: 'dashboard', name: 'Dashboard Fixture' })
    done(await workspace.items.run(AGENT, 'records', { extension: 'Dashboard Fixture', kind: 'pin' }))
    await expect(registered(workspace)).resolves.toStrictEqual(single)
  })

  it('T-U-076 a name that is no item\'s is still no-such-item, and a removed or hidden extension\'s single item isn\'t made by a read', async () => {
    const workspace = await openWorkspace([knownExtension(DASHBOARD_MANIFEST, { installed: false }), knownExtension(NOTES_MANIFEST)])
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'Dashboard Fixture' }), 'no-such-item')
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'Nothing by this name' }), 'no-such-item')
    refusedWith(await workspace.items.run(AGENT, 'read', { item: 'Dashboard Fixture', record: 'pin_000000' }), 'no-such-item')
    await expect(workspace.exists('.cooperate/extensions/dashboard-fixture')).resolves.toBe(false)
    // An id that isn't registered makes nothing either.
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'itm_000000' }), 'no-such-item')
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json').catch(() => '{}'))).toStrictEqual({})
  })

  it('T-U-078 an unwritable location is write-failed and nothing is registered', async () => {
    const workspace = await openWorkspace([knownExtension(NOTES_IN_FOLDER)])
    await fsp.mkdir(workspace.path('notes'), { recursive: true })
    await fsp.writeFile(workspace.path('notes', 'boards'), 'a file where the folder should be')
    const refused = refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Blocked' }), 'write-failed')
    expect(refused.message).toContain('Blocked')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items).toStrictEqual([])
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json').catch(() => '{}'))).toStrictEqual({})
    expect(workspace.opened).toStrictEqual([])
  })
})

describe('the user\'s own actions on an item (REQ-016, REQ-017)', () => {
  it('T-U-049 Keep in workspace moves the folder, keeps the id, and links still resolve', async () => {
    const workspace = await openWorkspace([knownExtension(TRACKER_MANIFEST)])
    const contacts = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Northwind team', kind: 'contact-list' })).item.id
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Renewals', kind: 'pipeline' })).item.id
    const person = done(await workspace.items.run(AGENT, 'add', { item: contacts, kind: 'person', set: { name: 'Dana Whitfield' } })).record.id
    const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind', contact: person } })).record.id
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))

    await expect(workspace.items.keepInWorkspace(contacts, 'people/northwind')).resolves.toStrictEqual({ ok: true, path: 'people/northwind' })
    await expect(workspace.exists(`.cooperate/extensions/tracker-fixture/${contacts}`)).resolves.toBe(false)
    expect(parse(await workspace.read('people/northwind/item.yaml')).id).toBe(contacts)
    await expect(workspace.items.view(contacts)).resolves.toMatchObject({ id: contacts, savedIn: 'folder', path: 'people/northwind', missing: false })
    expect(events).toContain(`changed:${contacts}`)
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: deal })).links.contact).toStrictEqual({ id: person, kind: 'person', label: 'Dana Whitfield', missing: false, item: contacts })
    expect(done(await workspace.items.resolveOpenTarget(AGENT, contacts)).item.name).toBe('Northwind team')
    // An absolute path inside the workspace works too, and the item can be changed where it now is.
    await expect(workspace.items.keepInWorkspace(pipeline, workspace.path('deals', 'renewals'))).resolves.toStrictEqual({ ok: true, path: 'deals/renewals' })
    done(await workspace.items.run(AGENT, 'edit', { item: pipeline, record: deal, set: { value: 1200 } }))
    await expect(workspace.read('deals/renewals/records', `${deal}.md`)).resolves.toContain('value: 1200')
  })

  it('T-U-049 Keep in workspace refuses outside, .cooperate, the root, a non-empty folder and another item\'s folder', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const other = await newBoard(workspace, 'Q1 planning')
    await workspace.items.keepInWorkspace(other, 'kept/q1')
    await fsp.mkdir(workspace.path('docs'), { recursive: true })
    await fsp.writeFile(workspace.path('docs', 'readme.txt'), 'here')
    const reasonOf = async (destination: string) => refusedWith(await workspace.items.keepInWorkspace(board, destination), 'bad-args').reason
    await expect(reasonOf(path.join(workspace.dir, '..', 'elsewhere'))).resolves.toBe('outside-workspace')
    await expect(reasonOf('../elsewhere')).resolves.toBe('outside-workspace')
    await expect(reasonOf('.cooperate/boards/mine')).resolves.toBe('inside-cate')
    await expect(reasonOf(workspace.dir)).resolves.toBe('workspace-root')
    await expect(reasonOf('.')).resolves.toBe('workspace-root')
    await expect(reasonOf('docs')).resolves.toBe('not-empty')
    await expect(reasonOf('kept/q1')).resolves.toBe('other-item')
    await expect(reasonOf('kept/q1/inside')).resolves.toBe('other-item')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ savedIn: 'workspace', path: `.cooperate/extensions/notes-fixture/${board}` })
    expect(refusedWith(await workspace.items.keepInWorkspace('itm_000000', 'x'), 'no-such-item').code).toBe('no-such-item')
    // An empty folder that exists is fine.
    await fsp.mkdir(workspace.path('empty'))
    await expect(workspace.items.keepInWorkspace(board, 'empty')).resolves.toStrictEqual({ ok: true, path: 'empty' })
  })

  it('T-U-049 a move across volumes copies, then deletes; a failed copy leaves the item where it was', async () => {
    const exdev = () => Promise.reject(Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' }))
    const workspace = await openWorkspace(undefined, { fs: localItemFs({ renamePath: exdev }) })
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Ask about multi-year pricing')
    const from = `.cooperate/extensions/notes-fixture/${board}`
    await expect(workspace.items.keepInWorkspace(board, 'moved/board')).resolves.toStrictEqual({ ok: true, path: 'moved/board' })
    await expect(workspace.exists(from)).resolves.toBe(false)
    await expect(workspace.read('moved/board/records', `${note}.md`)).resolves.toContain('Ask about multi-year pricing')

    // The destination's parent can't be written: nothing moves, the registry is unchanged.
    await fsp.mkdir(workspace.path('locked'))
    await fsp.chmod(workspace.path('locked'), 0o555)
    try {
      refusedWith(await workspace.items.keepInWorkspace(board, 'locked/board'), 'write-failed')
    } finally { await fsp.chmod(workspace.path('locked'), 0o755) }
    await expect(workspace.exists('locked/board')).resolves.toBe(false)
    await expect(workspace.items.view(board)).resolves.toMatchObject({ path: 'moved/board', missing: false })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Ask about multi-year pricing')
  })

  it('T-U-050 rename, keep and archive from the frame are immediate and logged as the user\'s', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const changes: DataChangeSet[] = []
    workspace.items.subscribe(change => changes.push(change))
    expect(done(await workspace.items.run(USER, 'set', { item: board, name: 'Northwind renewal' })).item.name).toBe('Northwind renewal')
    await workspace.items.keepInWorkspace(board, 'boards/northwind')
    expect(done(await workspace.items.run(USER, 'archive', { item: board }))).toStrictEqual({ item: { id: board, name: 'Northwind renewal', archived: true } })
    await expect(workspace.items.view(board)).resolves.toMatchObject({ name: 'Northwind renewal', archived: true, readOnly: 'archived' })
    expect(done(await workspace.items.run(USER, 'restore', { item: board })).item.archived).toBe(false)
    const logged = (await history(workspace.path('boards', 'northwind'))).slice(1)
    expect(logged.map(entry => entry.by)).toStrictEqual([{ kind: 'user' }, { kind: 'user' }, { kind: 'user' }, { kind: 'user' }])
    expect(logged.map(entry => entry.changes)).toStrictEqual([[{ action: 'set', fields: ['name'] }], [{ action: 'set', fields: ['location'] }], [{ action: 'archive' }], [{ action: 'restore' }]])
    expect(changes.map(change => change.changes[0]!.action)).toStrictEqual(['set', 'set', 'archive', 'restore'])
    expect(changes.every(change => change.by.kind === 'user')).toBe(true)
  })

  describe('a kept item\'s folder follows its name', () => {
    it('a rename by the user moves the folder to the new name, keeping the id and the records, logged as a move', async () => {
      const workspace = await openWorkspace()
      const board = await newBoard(workspace, 'Q4 planning')
      const note = await addNote(workspace, board, 'Hire a designer')
      await workspace.items.keepInWorkspace(board, 'planning/q4-planning')
      expect(done(await workspace.items.run(USER, 'set', { item: board, name: 'Q4 roadmap' })).item.name).toBe('Q4 roadmap')
      await expect(workspace.exists('planning/q4-planning')).resolves.toBe(false)
      expect(parse(await workspace.read('planning/q4-roadmap/item.yaml'))).toMatchObject({ id: board, name: 'Q4 roadmap' })
      await expect(workspace.read('planning/q4-roadmap/records', `${note}.md`)).resolves.toContain('Hire a designer')
      await expect(workspace.items.view(board)).resolves.toMatchObject({ id: board, name: 'Q4 roadmap', savedIn: 'folder', path: 'planning/q4-roadmap', missing: false })
      const logged = (await history(workspace.path('planning', 'q4-roadmap'))).map(entry => entry.changes)
      expect(logged.slice(-2)).toStrictEqual([[{ action: 'set', fields: ['name'] }], [{ action: 'set', fields: ['location'] }]])
    })

    it('an agent\'s rename moves it too', async () => {
      const workspace = await openWorkspace()
      const board = await newBoard(workspace, 'Vendor renewal')
      await workspace.items.keepInWorkspace(board, 'boards/vendor-renewal')
      done(await workspace.items.run(AGENT, 'set', { item: board, name: 'Northwind renewal' }))
      await expect(workspace.items.view(board)).resolves.toMatchObject({ path: 'boards/northwind-renewal' })
    })

    it('the folder name is the name made safe for a folder: lower case, accents dropped, other characters one hyphen', async () => {
      const workspace = await openWorkspace()
      const board = await newBoard(workspace)
      await workspace.items.keepInWorkspace(board, 'boards/vendor-renewal')
      done(await workspace.items.run(USER, 'set', { item: board, name: 'Café menu: Spring/Summer 2026!' }))
      await expect(workspace.items.view(board)).resolves.toMatchObject({ path: 'boards/cafe-menu-spring-summer-2026' })
      done(await workspace.items.run(USER, 'set', { item: board, name: '★★★' }))
      await expect(workspace.items.view(board)).resolves.toMatchObject({ name: '★★★', path: 'boards/item' })
    })

    it('a name taken in that folder is numbered; a folder already named for it (or numbered from a clash) stays', async () => {
      const workspace = await openWorkspace()
      const board = await newBoard(workspace, 'Q4 planning')
      await workspace.items.keepInWorkspace(board, 'planning/q4-planning')
      await fsp.mkdir(workspace.path('planning', 'roadmap'))
      await fsp.writeFile(workspace.path('planning', 'roadmap', 'notes.md'), 'mine')
      done(await workspace.items.run(USER, 'set', { item: board, name: 'Roadmap' }))
      await expect(workspace.items.view(board)).resolves.toMatchObject({ path: 'planning/roadmap-2' })
      await expect(workspace.read('planning/roadmap/notes.md')).resolves.toBe('mine')
      // Same folder name either way: nothing moves.
      done(await workspace.items.run(USER, 'set', { item: board, name: 'ROADMAP!' }))
      await expect(workspace.items.view(board)).resolves.toMatchObject({ name: 'ROADMAP!', path: 'planning/roadmap-2' })
    })

    it('a change that is not the name, and a rename of an item still under .cooperate, move nothing', async () => {
      const workspace = await openWorkspace()
      const kept = await newBoard(workspace, 'Q4 planning')
      await workspace.items.keepInWorkspace(kept, 'planning/q4-planning')
      done(await workspace.items.run(USER, 'set', { item: kept, description: 'Next quarter' }))
      await expect(workspace.items.view(kept)).resolves.toMatchObject({ path: 'planning/q4-planning' })
      const unfiled = await newBoard(workspace, 'Scratch')
      done(await workspace.items.run(USER, 'set', { item: unfiled, name: 'Scratch board' }))
      await expect(workspace.items.view(unfiled)).resolves.toMatchObject({ savedIn: 'workspace', path: `.cooperate/extensions/notes-fixture/${unfiled}` })
    })

    it('a refused rename moves nothing', async () => {
      const workspace = await openWorkspace()
      const board = await newBoard(workspace, 'Q4 planning')
      await workspace.items.keepInWorkspace(board, 'planning/q4-planning')
      refusedWith(await workspace.items.run(USER, 'set', { item: board, name: '   ' }), 'bad-args')
      await expect(workspace.items.view(board)).resolves.toMatchObject({ name: 'Q4 planning', path: 'planning/q4-planning' })
    })

    it('when the folder can\'t be moved, the new name stands and the item stays where it was', async () => {
      const workspace = await openWorkspace()
      const board = await newBoard(workspace, 'Q4 planning')
      await workspace.items.keepInWorkspace(board, 'planning/q4-planning')
      await fsp.chmod(workspace.path('planning'), 0o555)
      try {
        expect(done(await workspace.items.run(USER, 'set', { item: board, name: 'Q4 roadmap' })).item.name).toBe('Q4 roadmap')
      } finally { await fsp.chmod(workspace.path('planning'), 0o755) }
      await expect(workspace.items.view(board)).resolves.toMatchObject({ name: 'Q4 roadmap', path: 'planning/q4-planning', missing: false })
    })
  })

  it('T-U-052 the user\'s delete removes only the item\'s folder and registry entry; links to it show as missing', async () => {
    const workspace = await openWorkspace([knownExtension(TRACKER_MANIFEST)], { inGitRepository: async () => true })
    const contacts = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Northwind team', kind: 'contact-list' })).item.id
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Renewals', kind: 'pipeline' })).item.id
    const company = done(await workspace.items.run(AGENT, 'add', { item: contacts, kind: 'company', set: { name: 'Northwind' } })).record.id
    const person = done(await workspace.items.run(AGENT, 'add', { item: contacts, kind: 'person', set: { name: 'Dana Whitfield', company } })).record.id
    const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind', contact: person } })).record.id
    const dealFile = await workspace.read(`.cooperate/extensions/tracker-fixture/${pipeline}/records/${deal}.md`)

    await expect(workspace.items.deleteInfo(contacts)).resolves.toStrictEqual({
      name: 'Northwind team', kindLabel: 'contact list', savedIn: 'workspace', gitFolder: null, folder: null,
      counts: [{ count: 1, label: 'person', plural: 'people' }, { count: 1, label: 'company', plural: 'companies' }],
      pointing: [{ count: 1, recordLabel: 'deal', recordPlural: 'deals', itemName: 'Renewals' }],
    })
    await workspace.items.keepInWorkspace(pipeline, 'deals/renewals')
    await expect(workspace.items.deleteInfo(pipeline)).resolves.toMatchObject({ savedIn: 'folder', gitFolder: 'deals/renewals', folder: 'deals/renewals', counts: [{ count: 1, label: 'deal', plural: 'deals' }], pointing: [] })
    await expect(workspace.items.deleteInfo('itm_000000')).resolves.toBeNull()

    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await expect(workspace.items.deleteItem(contacts)).resolves.toStrictEqual({ ok: true })
    expect(events).toContain(`deleted:${contacts}`)
    await expect(workspace.exists(`.cooperate/extensions/tracker-fixture/${contacts}`)).resolves.toBe(false)
    await expect(workspace.items.view(contacts)).resolves.toBeNull()
    expect(Object.keys(JSON.parse(await workspace.read('.cooperate/extensions/registry.json')))).toStrictEqual([pipeline])
    // Nothing else changed: the deal still names the person, who now shows as missing.
    await expect(workspace.read('deals/renewals/records', `${deal}.md`)).resolves.toBe(dealFile)
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: deal })).links.contact).toStrictEqual({ id: person, kind: 'person', missing: true, item: contacts })
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, contacts), 'no-such-item')
    refusedWith(await workspace.items.deleteItem(contacts), 'no-such-item')
  })

  it('T-U-052 a folder that can\'t be deleted keeps its registry entry, shown as missing', async () => {
    const fs = localItemFs()
    const workspace = await openWorkspace(undefined, { fs: { ...fs, remove: async target => { if (ITEM_ID_PATTERN.test(path.basename(target))) throw new Error('permission denied'); await fs.remove(target) } } })
    const board = await newBoard(workspace)
    await addGroup(workspace, board, 'Pricing')
    refusedWith(await workspace.items.deleteItem(board), 'write-failed')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ id: board, missing: true })
  })
})
