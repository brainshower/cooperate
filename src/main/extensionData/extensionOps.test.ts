import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, NOTES_V2_MANIFEST, SERVER_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { BRAND } from '../../shared/brand'
import { DATA_COMMAND_NAMES } from '../../shared/dataCommands'
import { buildRequest, parseCli } from '../../cli/workspaceCli'
import { formatDataHuman } from '../../shared/dataFormat'
import { describeRecordKind } from '../../shared/extensionDeclaration'
import { isRefusal } from '../../shared/extensionData'
import type { BuiltInItem } from './types'
import { AGENT, OTHER_AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, type TestWorkspace, READING } from './testWorkspace'

afterEach(closeWorkspaces)

const allExtensions = () => [knownExtension(NOTES_MANIFEST, { version: 4 }), knownExtension(TRACKER_MANIFEST, { version: 2 }), knownExtension(DASHBOARD_MANIFEST, { version: 3 })]
const ids = (result: unknown): string[] => done(result).items.map((item: { id: string }) => item.id)

describe('naming things, and what change commands return (REQ-036)', () => {
  it('T-U-097 an item is named by its id or by its name when that names one item', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace, 'Vendor renewal')
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).id).toBe(board)
    expect(done(await workspace.items.run(AGENT, 'show', { item: 'Vendor renewal' })).id).toBe(board)
    expect(done(await workspace.items.run(AGENT, 'show', { item: '  vendor RENEWAL ' })).id).toBe(board)
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'Vendor' }), 'no-such-item')
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'itm_000000' }), 'no-such-item')
    for (const item of [undefined, '', '   ', 12, null]) refusedWith(await workspace.items.run(AGENT, 'show', { item }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'show', undefined), 'bad-args')
    // After a rename the new name finds it and the old one doesn't.
    done(await workspace.items.run(AGENT, 'set', { item: board, name: 'Northwind renewal' }))
    expect(done(await workspace.items.run(AGENT, 'show', { item: 'Northwind renewal' })).id).toBe(board)
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'Vendor renewal' }), 'no-such-item')
  })

  it('T-U-097 a name that matches more than one item is ambiguous-item, with the candidates', async () => {
    const workspace = await openWorkspace(allExtensions())
    const first = await newBoard(workspace, 'Renewals')
    const second = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Renewals', kind: 'pipeline' })).item.id
    const refused = refusedWith(await workspace.items.run(AGENT, 'show', { item: 'Renewals' }), 'ambiguous-item')
    expect((refused.candidates as Array<{ id: string }>).sort((a, b) => a.id.localeCompare(b.id))).toStrictEqual([
      { id: first, name: 'Renewals', extension: 'notes-fixture', kind: 'board' }, { id: second, name: 'Renewals', extension: 'tracker-fixture', kind: 'pipeline' },
    ].sort((a, b) => a.id.localeCompare(b.id)))
    expect(refused.message).toContain(first)
    refusedWith(await workspace.items.run(AGENT, 'edit', { item: 'Renewals', record: 'note_000000', set: {} }), 'ambiguous-item')
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, 'Renewals'), 'ambiguous-item')
    // An exact match wins over one that differs in case, and a live item over an archived one of the same name.
    const lower = await newBoard(workspace, 'renewals')
    expect(done(await workspace.items.run(AGENT, 'show', { item: 'renewals' })).id).toBe(lower)
    done(await workspace.items.run(AGENT, 'archive', { item: second }))
    expect(done(await workspace.items.run(AGENT, 'show', { item: 'Renewals' })).id).toBe(first)
  })

  it('T-U-097 an extension is named by its id or its name; an extension still being checked is hidden from other callers', async () => {
    const workspace = await openWorkspace(allExtensions())
    expect(done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'By id' })).item.extension.id).toBe('notes-fixture')
    expect(done(await workspace.items.run(AGENT, 'new', { extension: 'Notes Fixture', name: 'By name' })).item.extension.id).toBe('notes-fixture')
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'Sticky Board', name: 'Nothing' }), 'no-such-extension')
    refusedWith(await workspace.items.run(AGENT, 'list', { extension: 'nope' }), 'no-such-extension')
    refusedWith(await workspace.items.run(AGENT, 'describe', { target: 'Nothing by this name' }), 'no-such-extension')
    refusedWith(await workspace.items.run(AGENT, 'records', { extension: 'nope', kind: 'note' }), 'no-such-extension')
    // Being checked: only the chat that is building it sees it and its items.
    const builder = { kind: 'agent', id: 'agent:builder', name: 'Builder' } as const
    const hidden = await openWorkspace(allExtensions(), { extensions: {
      get: id => allExtensions().find(extension => extension.id === id),
      find: (reference, viewer) => allExtensions().find(extension => (extension.id === reference || extension.name === reference) && (extension.id !== 'notes-fixture' || (viewer.kind === 'agent' && viewer.id === builder.id))),
      list: viewer => allExtensions().filter(extension => extension.id !== 'notes-fixture' || (viewer.kind === 'agent' && viewer.id === builder.id)),
    } })
    const board = done(await hidden.items.run(builder, 'new', { extension: 'notes-fixture', name: 'Being checked' })).item.id
    expect(ids(await hidden.items.run(builder, 'list', {}))).toContain(board)
    expect(ids(await hidden.items.run(AGENT, 'list', {}))).not.toContain(board)
    refusedWith(await hidden.items.run(AGENT, 'show', { item: board }), 'no-such-item')
    refusedWith(await hidden.items.run(AGENT, 'show', { item: 'Being checked' }), 'no-such-item')
    refusedWith(await hidden.items.run(AGENT, 'describe', { target: 'notes-fixture' }), 'no-such-extension')
    refusedWith(await hidden.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Mine' }), 'no-such-extension')
  })

  it('T-U-097 every change command returns what it changed', async () => {
    const workspace = await openWorkspace()
    const made = done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Vendor renewal' }))
    const board = made.item.id
    expect(made.item).toMatchObject({ id: board, name: 'Vendor renewal' })
    expect(done(await workspace.items.run(AGENT, 'set', { item: board, description: 'Terms' })).item).toStrictEqual({ id: board, name: 'Vendor renewal', description: 'Terms', settings: {} })
    const added = done(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1, y: 2 }, body: 'Text' }))
    expect(added.record).toMatchObject({ id: expect.stringMatching(/^note_/), kind: 'note', fields: { x: 1, y: 2 }, body: 'Text' })
    const note = added.record.id
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { x: 5 } }))).toMatchObject({ record: { id: note, fields: { x: 5, y: 2 }, body: 'Text' }, changed: ['x'] })
    const file = workspace.path('a.txt')
    await fsp.writeFile(file, 'hello')
    expect(done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file }))).toMatchObject({ record: note, attachment: { name: 'a.txt', type: 'text/plain', bytes: 5 } })
    expect(done(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'a.txt' }))).toMatchObject({ record: note, detached: 'a.txt' })
    expect(done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [{ op: 'edit', record: note, body: 'More' }] }))).toMatchObject({ applied: 1, added: [], edited: [note], removed: [] })
    expect(done(await workspace.items.run(AGENT, 'remove', { item: board, record: note }))).toMatchObject({ removed: { id: note, kind: 'note' }, linkedFrom: 0 })
    expect(done(await workspace.items.run(AGENT, 'archive', { item: board }))).toStrictEqual({ item: { id: board, name: 'Vendor renewal', archived: true } })
    expect(done(await workspace.items.run(AGENT, 'restore', { item: board }))).toStrictEqual({ item: { id: board, name: 'Vendor renewal', archived: false } })
  })

  it('T-U-053 delete, in any spelling, is human-only; a command that doesn\'t exist is bad-args', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    for (const command of ['delete', 'deleteItem', 'delete-item', 'delete_item', 'remove-item', 'removeItem', 'Delete', 'destroy', 'erase', 'purge', 'rm-item', 'trashItem', 'deleteBoard']) {
      for (const caller of [AGENT, USER, { kind: 'panel', extension: 'notes-fixture' } as const]) {
        const refused = refusedWith(await workspace.items.run(caller, command, { item: board }), 'human-only')
        expect(refused.message, command).toContain('Only the user deletes an item')
        expect(refused.message).toContain('data archive')
      }
    }
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/${board}/item.yaml`)).resolves.toBe(true)
    expect(ids(await workspace.items.run(AGENT, 'list', {}))).toStrictEqual([board])
    expect(DATA_COMMAND_NAMES).not.toContain('delete')
    for (const command of ['', 'frobnicate', 'constructor', 'toString', '__proto__', 'keepInWorkspace', 'grantControl']) {
      expect(refusedWith(await workspace.items.run(AGENT, command, { item: board }), 'bad-args').message, command).toContain('list, describe, show')
    }
    // Housekeeping keys the host adds are ignored.
    expect(done(await workspace.items.run(AGENT, 'show', { item: board, placementGroupId: 'grp_1', somethingElse: true })).id).toBe(board)
  })
})

describe('extension open (REQ-014)', () => {
  it('T-U-042 open <extension> opens a single kind\'s one item, making it if needed; any other extension is bad-args naming data new', async () => {
    const workspace = await openWorkspace(allExtensions())
    const opened = done(await workspace.items.resolveOpenTarget(AGENT, 'dashboard-fixture'))
    expect(opened).toStrictEqual({ item: { id: expect.stringMatching(/^itm_[0-9a-f]{6}$/), name: 'Dashboard Fixture', kind: 'dashboard', extension: 'dashboard-fixture' }, record: null })
    expect(done(await workspace.items.resolveOpenTarget(USER, 'Dashboard Fixture')).item.id).toBe(opened.item.id)
    expect(done(await workspace.items.resolveOpenTarget({ kind: 'panel', extension: 'notes-fixture' }, 'dashboard-fixture')).item.id).toBe(opened.item.id)
    const refused = refusedWith(await workspace.items.resolveOpenTarget(AGENT, 'notes-fixture'), 'bad-args')
    expect(refused.message).toContain('data new notes-fixture')
    expect(refused.message).toContain('Notes Fixture')
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, 'Tracker Fixture'), 'bad-args')
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, ''), 'bad-args')
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, 'nothing-by-this-name'), 'no-such-item')
    // A single kind can't be made with data new, renamed or archived.
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'dashboard-fixture', name: 'Another' }), 'action-not-allowed')
    refusedWith(await workspace.items.run(USER, 'set', { item: opened.item.id, name: 'Renamed' }), 'action-not-allowed')
    refusedWith(await workspace.items.run(USER, 'archive', { item: opened.item.id }), 'action-not-allowed')
  })

  it('T-U-042 open <item> names the item by id or name, and --record must be a record of it', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Northwind team')
    const note = await addNote(workspace, board, 'Text')
    expect(done(await workspace.items.resolveOpenTarget(AGENT, board))).toStrictEqual({ item: { id: board, name: 'Northwind team', kind: 'board', extension: 'notes-fixture' }, record: null })
    expect(done(await workspace.items.resolveOpenTarget(OTHER_AGENT, 'Northwind team', note))).toMatchObject({ item: { id: board }, record: note })
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, board, 'note_000000'), 'no-such-record')
    refusedWith(await workspace.items.resolveOpenTarget(AGENT, 'itm_000000'), 'no-such-item')
    // An archived item still opens (its panel shows the archived state).
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    expect(done(await workspace.items.resolveOpenTarget(AGENT, board)).item.id).toBe(board)
  })
})

describe('data list (REQ-037)', () => {
  it('T-U-100 each item has the reference\'s fields, newest change first', async () => {
    const open = new Set<string>()
    const workspace = await openWorkspace(allExtensions(), { isOpen: id => open.has(id) })
    const board = await newBoard(workspace, 'Vendor renewal')
    const second = await newBoard(workspace, 'Q1 planning', USER)
    const pipeline = done(await workspace.items.run(OTHER_AGENT, 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' })).item.id
    await addGroup(workspace, board, 'Pricing')
    await addNote(workspace, board, 'Text')
    open.add(board)
    const result = done(await workspace.items.run(AGENT, 'list', {}))
    expect(result.nextCursor).toBeNull()
    const dashboard = result.items.find((item: { kind: string }) => item.kind === 'dashboard')
    // The dashboard was made by this very call, so it is the newest.
    expect(result.items.map((item: { id: string }) => item.id)).toStrictEqual([dashboard.id, board, pipeline, second])
    const [, first] = result.items
    expect(Object.keys(first)).toStrictEqual(['id', 'name', 'extension', 'kind', 'records', 'savedIn', 'path', 'open', 'archived', 'readOnly', 'inControl', 'updated'])
    expect(first).toStrictEqual({ id: board, name: 'Vendor renewal', extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 4, installed: true }, kind: 'board', records: 2,
      savedIn: 'workspace', path: `.cooperate/extensions/notes-fixture/${board}`, open: true, archived: false, readOnly: null, inControl: true, updated: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/) })
    expect(result.items[2]).toMatchObject({ id: pipeline, extension: { id: 'tracker-fixture', version: 2 }, records: 0, open: false, inControl: false })
    expect(result.items[3]).toMatchObject({ id: second, inControl: false })
    expect(dashboard).toMatchObject({ name: 'Dashboard Fixture', extension: { id: 'dashboard-fixture', name: 'Dashboard Fixture', version: 3, installed: true }, records: 0 })
    // Exactly the reference's keys, on the result and on every row: nothing for the human output rides along.
    expect(Object.keys(result)).toStrictEqual(['items', 'nextCursor'])
    for (const row of result.items) expect(Object.keys(row)).toStrictEqual(Object.keys(first))
    // Asked for by the CLI when it prints rows, the names come beside the result, which is otherwise the same.
    const forReading = done(await workspace.items.run(AGENT, 'list', READING))
    expect(forReading).toStrictEqual({ ...result, labels: { singles: [dashboard.id] } })
    expect(formatDataHuman('list', forReading, {}).split('\n')[0]).toMatch(/Dashboard Fixture · dashboard\s+single$/)
    expect(done(await workspace.items.run(USER, 'list', {})).items.every((item: { inControl: boolean }) => item.inControl)).toBe(true)
  })

  it('T-U-100 --extension, --kind and --archived filter; paging returns nextCursor', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Vendor renewal')
    const archived = await newBoard(workspace, 'Conference follow-ups')
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' })).item.id
    const contacts = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Northwind team', kind: 'contact-list' })).item.id
    done(await workspace.items.run(AGENT, 'archive', { item: archived }))
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'notes-fixture' }))).toStrictEqual([board])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'Tracker Fixture' }))).toStrictEqual([contacts, pipeline])
    expect(ids(await workspace.items.run(AGENT, 'list', { kind: 'contact-list' }))).toStrictEqual([contacts])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'tracker-fixture', kind: 'board' }))).toStrictEqual([])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'notes-fixture', archived: true }))).toStrictEqual([archived, board])
    expect(done(await workspace.items.run(AGENT, 'list', { extension: 'notes-fixture', archived: true })).items[0]).toMatchObject({ archived: true, readOnly: 'archived' })
    // A workspace with no boards, maps or artifacts: their filters are empty, not an error.
    for (const builtIn of ['board', 'map', 'artifact']) expect(done(await workspace.items.run(AGENT, 'list', { extension: builtIn }))).toStrictEqual({ items: [], nextCursor: null })

    const all = ids(await workspace.items.run(AGENT, 'list', { archived: true }))
    expect(all).toHaveLength(5)
    const first = done(await workspace.items.run(AGENT, 'list', { archived: true, limit: 2 }))
    expect(first.items.map((item: { id: string }) => item.id)).toStrictEqual(all.slice(0, 2))
    const next = done(await workspace.items.run(AGENT, 'list', { archived: true, limit: 2, cursor: first.nextCursor }))
    expect(next.items.map((item: { id: string }) => item.id)).toStrictEqual(all.slice(2, 4))
    const last = done(await workspace.items.run(AGENT, 'list', { archived: true, limit: '2', cursor: next.nextCursor }))
    expect(last.items.map((item: { id: string }) => item.id)).toStrictEqual(all.slice(4))
    expect(last.nextCursor).toBeNull()
    expect(ids(await workspace.items.run(AGENT, 'list', { archived: true, limit: 5000 }))).toHaveLength(5)
    for (const bad of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: 'many' }, { cursor: 'x' }, { cursor: 12 }]) refusedWith(await workspace.items.run(AGENT, 'list', bad), 'bad-args')
  })

  it('T-U-100 items of a removed extension are listed with installed: false, and a missing folder is flagged', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Vendor renewal')
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' })).item.id
    workspace.extensions.remove('tracker-fixture')
    await fsp.rm(workspace.path(`.cooperate/extensions/notes-fixture/${board}`), { recursive: true })
    const items = done(await workspace.items.run(AGENT, 'list', {})).items
    expect(items.find((item: { id: string }) => item.id === pipeline)).toMatchObject({ name: 'Enterprise renewals', extension: { id: 'tracker-fixture', name: 'Tracker Fixture', version: 2, installed: false } })
    expect(items.find((item: { id: string }) => item.id === pipeline).missing).toBeUndefined()
    expect(items.find((item: { id: string }) => item.id === board)).toMatchObject({ name: 'Vendor renewal', missing: true, records: 0, inControl: false })
    // An extension CoOperate no longer knows at all: the item stays listed, by its id.
    workspace.extensions.forget('tracker-fixture')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items.find((item: { id: string }) => item.id === pipeline).extension).toStrictEqual({ id: 'tracker-fixture', name: 'tracker-fixture', version: 0, installed: false })
    refusedWith(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'stage', set: { name: 'Won' } }), 'no-such-extension')
  })

  it('T-U-100 a single kind not yet made in the workspace is made and listed', async () => {
    const workspace = await openWorkspace(allExtensions())
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json').catch(() => '{}'))).toStrictEqual({})
    const items = done(await workspace.items.run(AGENT, 'list', {})).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ name: 'Dashboard Fixture', kind: 'dashboard', savedIn: 'workspace' })
    expect(items[0]).not.toHaveProperty('single')
    expect(ids(await workspace.items.run(AGENT, 'list', {}))).toStrictEqual([items[0].id])
    expect((await workspace.items.listViews('dashboard-fixture')).map(view => view.id)).toStrictEqual([items[0].id])
    // A removed extension's single item isn't made.
    const other = await openWorkspace([knownExtension(DASHBOARD_MANIFEST, { installed: false })])
    expect(done(await other.items.run(AGENT, 'list', {})).items).toStrictEqual([])
  })
})

describe('boards, maps and artifacts in data list (REQ-037.3)', () => {
  const BUILT_INS: BuiltInItem[] = [
    { id: 'brd_19ac03', name: 'Website relaunch', kind: 'board', savedIn: 'workspace', path: '.cooperate/boards/website-relaunch', open: true, archived: false, inControl: true, updated: '2099-01-03T00:00:00.000Z', holds: '12 cards' },
    { id: 'brd_0d51fe', name: 'Old launch', kind: 'board', savedIn: 'folder', path: 'boards/old-launch', open: false, archived: true, inControl: false, updated: '2001-01-01T00:00:00.000Z', holds: '3 cards' },
    { id: 'map_4be210', name: 'Pricing research', kind: 'map', savedIn: 'workspace', open: false, archived: false, inControl: false, updated: '2099-01-02T00:00:00.000Z' },
    { id: 'art_77de10', name: 'Vendor comparison', kind: 'artifact', savedIn: 'workspace', path: '.cooperate/artifacts/vendor-comparison', open: false, archived: false, inControl: true, updated: '2001-01-02T00:00:00.000Z' },
  ]
  const withBuiltIns = async (asked: unknown[] = []) => openWorkspace(allExtensions(), { builtInItems: async caller => { asked.push(caller); return BUILT_INS } })

  it('T-U-101 they are listed beside extension items, with their kind as the extension, no records, newest change first', async () => {
    const asked: unknown[] = []
    const workspace = await withBuiltIns(asked)
    const board = await newBoard(workspace, 'Vendor renewal')
    const result = done(await workspace.items.run(AGENT, 'list', {}))
    const dashboard = result.items.find((item: { kind: string }) => item.kind === 'dashboard').id
    const listed = result.items.map((item: { id: string }) => item.id)
    expect([...listed].sort()).toStrictEqual(['brd_19ac03', 'map_4be210', board, dashboard, 'art_77de10'].sort())
    // The newest changes first, whatever they are: the board and the map before today's items, the old artifact after them.
    expect([listed.slice(0, 2), listed.at(-1)]).toStrictEqual([['brd_19ac03', 'map_4be210'], 'art_77de10'])
    expect(asked).toStrictEqual([AGENT])
    expect(result.items[0]).toStrictEqual({ id: 'brd_19ac03', name: 'Website relaunch', extension: { id: 'board' }, kind: 'board', savedIn: 'workspace', path: '.cooperate/boards/website-relaunch',
      open: true, archived: false, readOnly: null, inControl: true, updated: '2099-01-03T00:00:00.000Z' })
    expect(Object.keys(result.items[0])).toStrictEqual(['id', 'name', 'extension', 'kind', 'savedIn', 'path', 'open', 'archived', 'readOnly', 'inControl', 'updated'])
    for (const row of result.items.filter((item: { extension: { id: string } }) => ['board', 'map', 'artifact'].includes(item.extension.id))) {
      expect(row).not.toHaveProperty('records')
      expect(Object.keys(row.extension)).toStrictEqual(['id'])
    }
    // A private map the caller can find but not read carries no folder.
    expect(result.items[1]).toStrictEqual({ id: 'map_4be210', name: 'Pricing research', extension: { id: 'map' }, kind: 'map', savedIn: 'workspace', open: false, archived: false, readOnly: null, inControl: false, updated: '2099-01-02T00:00:00.000Z' })
    expect(result.items.at(-1)).toMatchObject({ id: 'art_77de10', extension: { id: 'artifact' }, kind: 'artifact' })
    // The extension items beside them are as they were.
    expect(result.items.find((item: { id: string }) => item.id === board)).toMatchObject({ id: board, extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 4, installed: true }, records: 0 })
    expect(Object.keys(result)).toStrictEqual(['items', 'nextCursor'])
  })

  it('T-U-101 --extension board, map and artifact filter to them; --kind and --archived apply to them too', async () => {
    const workspace = await withBuiltIns()
    const board = await newBoard(workspace, 'Vendor renewal')
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'board' }))).toStrictEqual(['brd_19ac03'])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'map' }))).toStrictEqual(['map_4be210'])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'artifact' }))).toStrictEqual(['art_77de10'])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'board', archived: true }))).toStrictEqual(['brd_19ac03', 'brd_0d51fe'])
    expect(done(await workspace.items.run(AGENT, 'list', { extension: 'board', archived: true })).items[1]).toMatchObject({ archived: true, readOnly: 'archived' })
    // An extension's filter leaves them out; a kind names them and extension items of that kind alike.
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'notes-fixture' }))).toStrictEqual([board])
    expect(ids(await workspace.items.run(AGENT, 'list', { kind: 'board' }))).toStrictEqual(['brd_19ac03', board])
    expect(ids(await workspace.items.run(AGENT, 'list', { kind: 'artifact' }))).toStrictEqual(['art_77de10'])
    expect(ids(await workspace.items.run(AGENT, 'list', { extension: 'board', kind: 'map' }))).toStrictEqual([])
    // They page with everything else.
    const first = done(await workspace.items.run(AGENT, 'list', { limit: 2 }))
    expect(first.items.map((item: { id: string }) => item.id)).toStrictEqual(['brd_19ac03', 'map_4be210'])
    expect(ids(await workspace.items.run(AGENT, 'list', { limit: 2, cursor: first.nextCursor }))).toHaveLength(2)
  })

  it('T-U-101 the list a person reads shows them as the reference does, and the JSON carries nothing extra', async () => {
    const workspace = await withBuiltIns()
    const forReading = done(await workspace.items.run(AGENT, 'list', { ...READING, extension: 'board', archived: true }))
    expect(forReading.labels).toStrictEqual({ singles: [], holds: { brd_19ac03: '12 cards', brd_0d51fe: '3 cards' } })
    expect(formatDataHuman('list', forReading, {}).split('\n')).toStrictEqual([
      expect.stringMatching(/^brd_19ac03 {2}Website relaunch {2}board {2}12 cards · open$/),
      expect.stringMatching(/^brd_0d51fe {2}Old launch {8}board {2}3 cards · archived$/),
    ])
    const artifacts = done(await workspace.items.run(AGENT, 'list', { ...READING, extension: 'artifact' }))
    expect(artifacts.labels).toStrictEqual({ singles: [] })
    expect(formatDataHuman('list', artifacts, {})).toMatch(/^art_77de10 {2}Vendor comparison {2}artifact\s*$/)
    // The CLI sends the filter as it is typed.
    const typed = parseCli(['data', 'list', '--extension', 'board', '--json'])
    expect(buildRequest(typed.positionals, typed.flags)).toMatchObject({ method: 'cate.data.list', args: { extension: 'board' } })
  })

  it('T-U-101 an extension\'s panel is given none of them, and a workspace that has none lists as before', async () => {
    const asked: unknown[] = []
    const workspace = await withBuiltIns(asked)
    const board = await newBoard(workspace, 'Vendor renewal', USER)
    expect(ids(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'list', {}))).toStrictEqual([board])
    expect(ids(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'list', { extension: 'board' }))).toStrictEqual([])
    expect(asked).toStrictEqual([])
    // An extension that does not exist is still refused; the three names are never taken for one.
    refusedWith(await workspace.items.run(AGENT, 'list', { extension: 'boards' }), 'no-such-extension')
    const plain = await openWorkspace(allExtensions(), { builtInItems: async () => [] })
    expect(done(await plain.items.run(AGENT, 'list', { extension: 'map' }))).toStrictEqual({ items: [], nextCursor: null })
  })
})

describe('data describe and show (REQ-038)', () => {
  it('T-U-102 describe returns the extension, its kinds of item and record, reads and changes, from the declaration only, with no guide', async () => {
    const workspace = await openWorkspace(allExtensions())
    const result = done(await workspace.items.run(AGENT, 'describe', { target: 'Notes Fixture' }))
    expect(Object.keys(result)).toStrictEqual(['extension', 'itemKinds', 'recordKinds', 'reads', 'changes', 'item'])
    expect(result.extension).toStrictEqual({ id: 'notes-fixture', name: 'Notes Fixture', version: 4, whenToUse: NOTES_MANIFEST.whenToUse })
    expect(result.itemKinds).toStrictEqual([{ kind: 'board', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, recordKinds: ['note', 'group'] }])
    expect(Object.keys(result.recordKinds)).toStrictEqual(['note', 'group'])
    expect(result.recordKinds.note.fields.map((field: { name: string }) => field.name)).toStrictEqual(['id', 'color', 'x', 'y', 'w', 'tags', 'done', 'group', 'picture', 'created', 'updated', 'updatedBy'])
    expect(result.recordKinds.note.fields.slice(0, 2)).toStrictEqual([
      { name: 'id', meaning: 'The note\'s id', type: 'text', required: false, setBy: 'cate', changeable: false },
      { name: 'color', meaning: 'Paper color', type: 'choice', required: false, allowed: ['yellow', 'pink', 'blue', 'green'], changeable: true },
    ])
    expect(result.recordKinds.note.fields.find((field: { name: string }) => field.name === 'w')).toStrictEqual({ name: 'w', meaning: 'Width', type: 'number', required: false, min: 80, max: 600, changeable: true })
    expect(result.recordKinds.note.fields.find((field: { name: string }) => field.name === 'group')).toMatchObject({ type: 'link', to: { kind: 'group', scope: 'same-item' } })
    expect(result.recordKinds.note.body).toStrictEqual({ meaning: 'The note\'s text', type: 'markdown', required: true })
    expect(result.recordKinds.group).toStrictEqual(describeRecordKind(workspace.extensions.get('notes-fixture')!.declaration.data.recordKinds.group!))
    expect(result).toMatchObject({ reads: [], changes: [], item: null })
    // Nothing on disk went into it: no items exist yet.
    await expect(workspace.exists('.cooperate/extensions/notes-fixture')).resolves.toBe(false)
    const dashboard = done(await workspace.items.run(AGENT, 'describe', { target: 'dashboard-fixture' }))
    expect(dashboard).toMatchObject({ itemKinds: [{ kind: 'dashboard', actions: ['open'], single: true, recordKinds: [] }], recordKinds: {},
      reads: [{ extension: 'tracker-fixture', kinds: ['deal'] }, { extension: 'notes-fixture', kinds: ['note'] }], changes: [{ extension: 'tracker-fixture', kinds: ['deal'] }] })
    expect(done(await workspace.items.run(AGENT, 'describe', { target: 'tracker-fixture' })).recordKinds.deal.fields.find((field: { name: string }) => field.name === 'contact').to).toStrictEqual({ kind: 'person', scope: 'other-item', itemKind: 'contact-list' })
  })

  it('T-U-102 asked about an item, describe also says which item and kind; a removed extension is described from the declaration it last had', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Vendor renewal')
    const forExtension = done(await workspace.items.run(AGENT, 'describe', { target: 'notes-fixture' }))
    for (const target of [board, 'Vendor renewal']) {
      expect(done(await workspace.items.run(OTHER_AGENT, 'describe', { target }))).toStrictEqual({ ...forExtension, item: { id: board, name: 'Vendor renewal', kind: 'board' } })
    }
    refusedWith(await workspace.items.run(AGENT, 'describe', { target: 'itm_000000' }), 'no-such-item')
    refusedWith(await workspace.items.run(AGENT, 'describe', {}), 'bad-args')
    workspace.extensions.remove('notes-fixture')
    const removed = done(await workspace.items.run(AGENT, 'describe', { target: board }))
    expect(removed.extension).toStrictEqual({ ...forExtension.extension, installed: false })
    expect(removed.recordKinds).toStrictEqual(forExtension.recordKinds)
    expect(done(await workspace.items.run(AGENT, 'describe', { target: 'notes-fixture' })).extension.installed).toBe(false)
  })

  it('T-U-102 the human output follows the reference: kinds of item, each record kind\'s fields, reads and changes', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Vendor renewal')
    const text = formatDataHuman('describe', done(await workspace.items.run(AGENT, 'describe', { target: 'notes-fixture' })), { target: 'notes-fixture' })
    expect(text.split('\n')).toStrictEqual([
      'Notes Fixture · version 4',
      'When to use it: Loose notes that belong together but aren\'t tasks yet. One',
      'board per topic.',
      '',
      'Kinds of item',
      '  board   New, Open, Rename, Archive, Delete   records: note, group',
      '',
      'note',
      `  id         The note's id                  text          set by ${BRAND.name}`,
      '  color      Paper color                    choice        yellow, pink, blue, green',
      '  x          Position on the board, across  number        required',
      '  y          Position on the board, down    number        required',
      '  w          Width                          number        80 to 600',
      '  tags       Labels                         list of text',
      '  done       Dealt with                     yesno',
      '  group      The group it belongs to        link → group  same item',
      '  picture    A picture on the note          file',
      `  created    When it was made               date          set by ${BRAND.name}`,
      `  updated    When it last changed           date          set by ${BRAND.name}`,
      `  updatedBy  Who last changed it            text          set by ${BRAND.name}`,
      '  (body)     The note\'s text                markdown      required',
      '',
      'group',
      `  id         The group's id        text    set by ${BRAND.name}`,
      '  name       The group\'s name      text    required',
      '  color      Tint                  choice  blue, pink, green, gray',
      `  created    When it was made      date    set by ${BRAND.name}`,
      `  updated    When it last changed  date    set by ${BRAND.name}`,
      `  updatedBy  Who last changed it   text    set by ${BRAND.name}`,
      '',
      'Reads: nothing from other extensions. Changes: nothing in other extensions.',
    ])
    const forItem = formatDataHuman('describe', done(await workspace.items.run(AGENT, 'describe', { target: board })), { target: board }).split('\n')
    expect(forItem.slice(0, 2)).toStrictEqual(['Notes Fixture · version 4', `Item: Vendor renewal (${board}) · board`])
    const dashboard = formatDataHuman('describe', done(await workspace.items.run(AGENT, 'describe', { target: 'dashboard-fixture' })), {})
    expect(dashboard).toContain('  dashboard   Open   single')
    expect(dashboard).toContain('Reads: deal in tracker-fixture; note in notes-fixture. Changes: deal in tracker-fixture.')
    expect(formatDataHuman('describe', done(await workspace.items.run(AGENT, 'describe', { target: 'tracker-fixture' })), {})).toContain('link → person  in a contact-list')
  })

  it('T-U-103 show returns the item\'s settings, counts per kind of record, where it is saved, its state and who controls it', async () => {
    const open = new Set<string>()
    const workspace = await openWorkspace(allExtensions(), { isOpen: id => open.has(id) })
    const board = done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Vendor renewal', description: 'Renewal terms and pricing for Northwind, due March 1.' })).item.id
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).counts).toStrictEqual({ note: 0, group: 0 })
    const group = await addGroup(workspace, board, 'Pricing')
    for (const body of ['One', 'Two', 'Three']) await addNote(workspace, board, body, { group })
    await workspace.items.grantControl(board, OTHER_AGENT.id)
    const last = done(await workspace.items.run(USER, 'edit', { item: board, record: group, set: { color: 'blue' } })).record.fields.updated
    open.add(board)
    const reference = done(await workspace.items.run(OTHER_AGENT, 'show', { item: 'Vendor renewal' }))
    expect(Object.keys(reference)).toStrictEqual(['id', 'name', 'description', 'extension', 'kind', 'settings', 'counts', 'savedIn', 'path', 'formatVersion', 'open', 'archived', 'readOnly', 'inControl', 'controlledBy', 'updated', 'updatedBy'])
    expect(reference).toStrictEqual({
      id: board, name: 'Vendor renewal', description: 'Renewal terms and pricing for Northwind, due March 1.',
      extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 4, installed: true }, kind: 'board', settings: {}, counts: { note: 3, group: 1 },
      savedIn: 'workspace', path: `.cooperate/extensions/notes-fixture/${board}`, formatVersion: 1, open: true, archived: false, readOnly: null,
      inControl: true, controlledBy: [AGENT.id, OTHER_AGENT.id], updated: last, updatedBy: { kind: 'user' },
    })
    // The names the human output uses come only when asked for, beside an otherwise identical result.
    const shown = done(await workspace.items.run(OTHER_AGENT, 'show', { item: 'Vendor renewal', ...READING }))
    expect(shown).toStrictEqual({ ...reference, labels: expect.objectContaining({ extension: 'Notes Fixture', itemKind: { label: 'board', plural: 'boards' }, recordKinds: { note: { label: 'note', plural: 'notes' }, group: { label: 'group', plural: 'groups' } } }) })
    expect(formatDataHuman('show', shown, { item: 'Vendor renewal' }).split('\n')).toStrictEqual([
      `Vendor renewal (${board}) · Notes Fixture · board`,
      'Description: Renewal terms and pricing for Northwind, due March 1.',
      'Records: 3 notes, 1 group',
      'Saved in this workspace\'s own storage · open · you\'re in control',
      `Last change: ${last.slice(0, 16).replace('T', ' ')} by you (the user)`,
    ])
    // State: archived and in a folder, seen by an agent without control.
    open.clear()
    await workspace.items.keepInWorkspace(board, 'boards/vendor')
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    const third = { kind: 'agent', id: 'agent:third', name: 'Third' } as const
    const archived = done(await workspace.items.run(third, 'show', { item: board, ...READING }))
    expect(archived).toMatchObject({ savedIn: 'folder', path: 'boards/vendor', open: false, archived: true, readOnly: 'archived', inControl: false, updatedBy: { kind: 'agent', id: AGENT.id, name: AGENT.name } })
    expect(formatDataHuman('show', archived, {}).split('\n').slice(3)).toStrictEqual(['Saved in boards/vendor · archived · not in your control', `Last change: ${archived.updated.slice(0, 16).replace('T', ' ')} by Vendor renewal prep (agent)`])
    refusedWith(await workspace.items.run(AGENT, 'show', { item: 'itm_000000' }), 'no-such-item')
  })
})

describe('data records and read (REQ-039)', () => {
  async function boards(): Promise<{ workspace: TestWorkspace; board: string; other: string; group: string; notes: string[] }> {
    let clock = Date.parse('2026-11-04T09:00:00.000Z')
    const workspace = await openWorkspace(allExtensions(), { now: () => new Date(clock) })
    const board = await newBoard(workspace, 'Vendor renewal')
    const other = await newBoard(workspace, 'Q1 planning')
    const group = await addGroup(workspace, board, 'Pricing')
    const notes: string[] = []
    const add = async (item: string, body: string, set: Record<string, unknown>) => { clock += 24 * 3600 * 1000; notes.push(await addNote(workspace, item, body, set)) }
    await add(board, 'Northwind proposes a 12% uplift\n\nMore detail below.', { color: 'blue', tags: ['pricing'], group, x: 46, w: 150 })
    await add(board, 'Ask about multi-year pricing', { color: 'blue', tags: ['pricing', 'follow-up'], group, x: 214, done: true })
    await add(other, 'Book the offsite venue', { color: 'yellow', x: 20 })
    await add(board, 'Contoso is $6 a seat under them', { color: 'yellow', tags: ['Pricing'], x: 380 })
    return { workspace, board, other, group, notes }
  }
  const found = async (workspace: TestWorkspace, args: Record<string, unknown>): Promise<string[]> => done(await workspace.items.run(AGENT, 'records', args)).records.map((record: { id: string }) => record.id)

  it('T-U-104 records in an item come in creation order with id, kind, item, fields and a summary, and totals', async () => {
    const { workspace, board, group, notes } = await boards()
    const result = done(await workspace.items.run(OTHER_AGENT, 'records', { item: board }))
    expect(result.records.map((record: { id: string }) => record.id)).toStrictEqual([group, notes[0], notes[1], notes[3]])
    expect(result).toMatchObject({ total: 4, items: 1, nextCursor: null })
    expect(Object.keys(result)).toStrictEqual(['records', 'total', 'items', 'nextCursor'])
    expect(Object.keys(result.records[1])).toStrictEqual(['id', 'kind', 'item', 'fields', 'summary'])
    expect(result.records[1]).toStrictEqual({ id: notes[0], kind: 'note', item: { id: board, name: 'Vendor renewal' }, summary: 'Northwind proposes a 12% uplift',
      fields: { color: 'blue', x: 46, y: 10, w: 150, tags: ['pricing'], group, created: '2026-11-05T09:00:00.000Z', updated: '2026-11-05T09:00:00.000Z', updatedBy: { kind: 'agent', id: AGENT.id, name: AGENT.name } } })
    expect(JSON.stringify(result.records)).not.toContain('More detail below')
    await expect(found(workspace, { item: board, kind: 'note' })).resolves.toStrictEqual([notes[0], notes[1], notes[3]])
    await expect(found(workspace, { item: board, kind: 'group' })).resolves.toStrictEqual([group])
    refusedWith(await workspace.items.run(AGENT, 'records', { item: board, kind: 'deal' }), 'no-such-kind')
    refusedWith(await workspace.items.run(AGENT, 'records', {}), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'records', { extension: 'notes-fixture' }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'records', { kind: 'note' }), 'bad-args')
    const page = done(await workspace.items.run(AGENT, 'records', { item: board, limit: 3 }))
    expect(page).toMatchObject({ total: 4, nextCursor: 'c_3' })
    await expect(found(workspace, { item: board, limit: 3, cursor: page.nextCursor })).resolves.toStrictEqual([notes[3]])
    // The human output: one row per record, then how many.
    const human = formatDataHuman('records', done(await workspace.items.run(AGENT, 'records', { item: board, kind: 'note', where: ['tags~pricing'], ...READING })), { item: board, kind: 'note', where: ['tags~pricing'] })
    expect(human.split('\n')).toStrictEqual([
      `${notes[0]}  Northwind proposes a 12% uplift  blue · pricing · group: ${group}`,
      `${notes[1]}  Ask about multi-year pricing     blue · pricing, follow-up · group: ${group}`,
      `${notes[3]}  Contoso is $6 a seat under them  yellow · Pricing`,
      '3 notes',
    ])
    expect(formatDataHuman('records', page, { item: board, limit: 3 }).split('\n').slice(-2)).toStrictEqual(['4 records', 'More: --cursor c_3'])
  })

  it('T-U-104 records across an extension\'s kind search every item that isn\'t archived, and the footer counts records and items', async () => {
    const { workspace, board, other, notes } = await boards()
    const args = { extension: 'notes-fixture', kind: 'note', where: ['created>=2026-11-05'] }
    const result = done(await workspace.items.run(AGENT, 'records', args))
    expect(result.records.map((record: { id: string; item: { name: string } }) => [record.id, record.item.name])).toStrictEqual([[notes[0], 'Vendor renewal'], [notes[1], 'Vendor renewal'], [notes[3], 'Vendor renewal'], [notes[2], 'Q1 planning']])
    expect(result).toMatchObject({ total: 4, items: 2 })
    expect(Object.keys(result)).toStrictEqual(['records', 'total', 'items', 'nextCursor'])
    const forReading = done(await workspace.items.run(AGENT, 'records', { ...args, ...READING }))
    expect(forReading).toStrictEqual({ ...result, labels: expect.objectContaining({ itemKind: { label: 'board', plural: 'boards' } }) })
    expect(formatDataHuman('records', forReading, args).split('\n')).toStrictEqual([
      `${notes[0]}  Northwind proposes a 12% uplift  Vendor renewal`,
      `${notes[1]}  Ask about multi-year pricing     Vendor renewal`,
      `${notes[3]}  Contoso is $6 a seat under them  Vendor renewal`,
      `${notes[2]}  Book the offsite venue           Q1 planning`,
      '4 notes in 2 boards',
    ])
    await expect(found(workspace, { extension: 'Notes Fixture', kind: 'note', where: ['created>=2026-11-07'] })).resolves.toStrictEqual([notes[3], notes[2]])
    // An empty board holds no match, so it isn't counted; an archived one is left out.
    await newBoard(workspace, 'Empty')
    done(await workspace.items.run(AGENT, 'archive', { item: other }))
    const afterArchive = done(await workspace.items.run(AGENT, 'records', { extension: 'notes-fixture', kind: 'note', ...READING }))
    expect(afterArchive).toMatchObject({ total: 3, items: 1 })
    expect(formatDataHuman('records', afterArchive, { extension: 'notes-fixture', kind: 'note' }).split('\n').at(-1)).toBe('3 notes in 1 board')
    // The archived board can still be read by naming it.
    await expect(found(workspace, { item: other })).resolves.toStrictEqual([notes[2]])
    await expect(found(workspace, { item: board, kind: 'note' })).resolves.toHaveLength(3)
    refusedWith(await workspace.items.run(AGENT, 'records', { extension: 'notes-fixture', kind: 'deal' }), 'no-such-kind')
  })

  it('T-U-105 --where filters with =, !=, <, <=, >, >=, ~ and combines with and', async () => {
    const { workspace, board, group, notes } = await boards()
    const where = (...expressions: string[]) => found(workspace, { item: board, kind: 'note', where: expressions })
    await expect(where('color=blue')).resolves.toStrictEqual([notes[0], notes[1]])
    await expect(where('color!=blue')).resolves.toStrictEqual([notes[3]])
    await expect(where('x>46')).resolves.toStrictEqual([notes[1], notes[3]])
    await expect(where('x>=46', 'x<380')).resolves.toStrictEqual([notes[0], notes[1]])
    await expect(where('x<=46')).resolves.toStrictEqual([notes[0]])
    await expect(where('x<46')).resolves.toStrictEqual([])
    await expect(where('tags~PRIC')).resolves.toStrictEqual([notes[0], notes[1], notes[3]])
    await expect(where('tags=pricing')).resolves.toStrictEqual([notes[0], notes[1]])
    await expect(where('tags!=follow-up')).resolves.toStrictEqual([notes[0], notes[3]])
    await expect(where('tags~pricing', 'color=yellow')).resolves.toStrictEqual([notes[3]])
    await expect(where(`group=${group}`)).resolves.toStrictEqual([notes[0], notes[1]])
    await expect(where(`group!=${group}`)).resolves.toStrictEqual([notes[3]])
    await expect(where('done=true')).resolves.toStrictEqual([notes[1]])
    await expect(where('w=150')).resolves.toStrictEqual([notes[0]])
    await expect(where('created>=2026-11-06')).resolves.toStrictEqual([notes[1], notes[3]])
    await expect(where('created=2026-11-05')).resolves.toStrictEqual([notes[0]])
    await expect(where('created<2026-11-06T00:00:00Z')).resolves.toStrictEqual([notes[0]])
    await expect(where('updated > 2026-11-07')).resolves.toStrictEqual([notes[3]])
    await expect(where(`id=${notes[1]}`)).resolves.toStrictEqual([notes[1]])
    await expect(found(workspace, { item: board, where: 'color=blue' })).resolves.toStrictEqual([notes[0], notes[1]])
    await expect(found(workspace, { item: board, where: ['name~pric'] })).resolves.toStrictEqual([group])
  })

  it('T-U-105 --where on an undeclared field is unknown-field, and a malformed expression is bad-args', async () => {
    const { workspace, board } = await boards()
    const refused = refusedWith(await workspace.items.run(AGENT, 'records', { item: board, kind: 'note', where: ['text~**'] }), 'unknown-field')
    const noteFields = ['id', 'kind', 'created', 'updated', 'color', 'x', 'y', 'w', 'tags', 'done', 'group', 'picture']
    expect(refused).toMatchObject({ field: 'text', filterable: noteFields })
    expect(refused.message).toBe(`note has no field "text" to filter by. Filterable fields are ${noteFields.join(', ')}. To search record text, use workspace_search with mode "literal" and kinds ["extension"].`)
    expect(refusedWith(await workspace.items.run(AGENT, 'records', { item: board, kind: 'group', where: ['tags~pricing'] }), 'unknown-field'))
      .toMatchObject({ filterable: ['id', 'kind', 'created', 'updated', 'name', 'color'] })
    expect(refusedWith(await workspace.items.run(AGENT, 'records', { item: board, where: ['text~**'] }), 'unknown-field'))
      .toMatchObject({ filterable: [...noteFields, 'name'] })
    refusedWith(await workspace.items.run(AGENT, 'records', { extension: 'notes-fixture', kind: 'note', where: ['name=x'] }), 'unknown-field')
    for (const bad of ['color', '=blue', 'color blue', '~', '9lives=1', '']) expect(refusedWith(await workspace.items.run(AGENT, 'records', { item: board, where: [bad] }), 'bad-args').message, bad).toContain('not a filter')
    refusedWith(await workspace.items.run(AGENT, 'records', { item: board, where: [{ field: 'color' }] }), 'bad-args')
  })

  it('T-U-105 read returns the fields, links, text and attachments, and no file paths; an unknown record is no-such-record', async () => {
    const { workspace, board, group, notes } = await boards()
    const sheet = workspace.path('pricing-sheet.png')
    await fsp.writeFile(sheet, 'png')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: notes[0], file: sheet }))
    const read = done(await workspace.items.run(OTHER_AGENT, 'read', { item: 'Vendor renewal', record: notes[0] }))
    expect(Object.keys(read)).toStrictEqual(['id', 'kind', 'item', 'fields', 'links', 'body', 'attachments'])
    expect(read).toStrictEqual({
      id: notes[0], kind: 'note', item: { id: board, name: 'Vendor renewal' },
      fields: { color: 'blue', x: 46, y: 10, w: 150, tags: ['pricing'], group, created: '2026-11-05T09:00:00.000Z', updated: read.fields.updated, updatedBy: { kind: 'agent', id: AGENT.id, name: AGENT.name } },
      links: { group: { id: group, kind: 'group', label: 'Pricing', missing: false } },
      body: 'Northwind proposes a 12% uplift\n\nMore detail below.',
      attachments: [{ name: 'pricing-sheet.png', type: 'image/png', bytes: 3 }],
    })
    const everything = JSON.stringify(read)
    expect(everything).not.toContain(workspace.dir)
    expect(everything).not.toContain('.cooperate')
    expect(everything).not.toMatch(/"path"/)
    expect(formatDataHuman('read', read, { item: 'Vendor renewal', record: notes[0] }).split('\n')).toStrictEqual([
      `${notes[0]} · note in Vendor renewal`,
      'color: blue',
      'x: 46   y: 10   w: 150',
      'tags: pricing',
      `group: ${group} (Pricing)`,
      `created: 2026-11-05 09:00 · updated: ${read.fields.updated.slice(0, 16).replace('T', ' ')} by Vendor renewal prep (agent)`,
      'attachments: pricing-sheet.png',
      '',
      'Northwind proposes a 12% uplift',
      '',
      'More detail below.',
    ])
    expect(formatDataHuman('read', done(await workspace.items.run(AGENT, 'read', { item: board, record: group })), {})).toContain('attachments: (none)')
    refusedWith(await workspace.items.run(AGENT, 'read', { item: board, record: 'note_000000' }), 'no-such-record')
    refusedWith(await workspace.items.run(AGENT, 'read', { item: board, record: '../item' }), 'no-such-record')
    refusedWith(await workspace.items.run(AGENT, 'read', { item: board }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'read', { item: 'itm_000000', record: notes[0] }), 'no-such-item')
  })
})

describe('data new (REQ-042)', () => {
  it('T-U-110 new makes the item, gives the caller control, asks for it to be opened beside the caller, and logs new by the caller', async () => {
    const callers: unknown[] = []
    const workspace = await openWorkspace(allExtensions(), { openItem: async (_id, caller) => { callers.push(caller) } })
    const result = done(await workspace.items.run(AGENT, 'new', { extension: 'Tracker Fixture', name: '  Partner pilots  ', kind: 'pipeline', description: 'Pilots with partners' }))
    const id = result.item.id
    expect(result).toStrictEqual({ item: { id, name: 'Partner pilots', extension: { id: 'tracker-fixture', name: 'Tracker Fixture', version: 2 }, kind: 'pipeline', savedIn: 'workspace', open: true, inControl: true } })
    expect(formatDataHuman('new', result, {})).toBe(`Made Partner pilots (${id}), a pipeline in Tracker Fixture. Open beside this chat; you're in control.`)
    expect(callers).toStrictEqual([AGENT])
    expect(done(await workspace.items.run(AGENT, 'show', { item: id }))).toMatchObject({ description: 'Pilots with partners', inControl: true, controlledBy: [AGENT.id] })
    expect(done(await workspace.items.run(AGENT, 'history', { item: id })).entries).toStrictEqual([{ at: expect.any(String), by: { kind: 'agent', id: AGENT.id, name: AGENT.name }, changes: [{ action: 'new' }] }])
    // Names may repeat; the user's New… has no agent in control.
    const again = done(await workspace.items.run(USER, 'new', { extension: 'tracker-fixture', name: 'Partner pilots', kind: 'pipeline' }))
    expect(again.item.id).not.toBe(id)
    expect(done(await workspace.items.run(USER, 'history', { item: again.item.id })).entries[0].by).toStrictEqual({ kind: 'user' })
    expect(done(await workspace.items.run(USER, 'show', { item: again.item.id })).controlledBy).toStrictEqual([])
    // A failure to open it doesn't undo the item.
    const failing = await openWorkspace(allExtensions(), { openItem: async () => { throw new Error('no window') } })
    const unseen = done(await failing.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Still made' }))
    expect(unseen.item).toMatchObject({ name: 'Still made', open: false, inControl: true })
    expect(formatDataHuman('new', unseen, {})).toBe(`Made Still made (${unseen.item.id}), a board in Notes Fixture. It couldn't be opened here; you're in control.`)
    // The window answered that it showed nothing (it was closing): the same.
    const closing = await openWorkspace(allExtensions(), { openItem: async () => false })
    expect(done(await closing.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Not shown' })).item.open).toBe(false)
    // Nowhere to open it at all.
    const headless = await openWorkspace(allExtensions(), { openItem: undefined })
    expect(done(await headless.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'No windows' })).item.open).toBe(false)
    expect(done(await failing.items.run(AGENT, 'list', { extension: 'notes-fixture' })).items).toHaveLength(1)
  })

  it('T-U-110 several kinds without --kind is bad-args listing them; an unknown kind is no-such-kind; a single kind or one without New is action-not-allowed; a blank name is bad-args', async () => {
    const noNew = knownExtension({ id: 'fixed-fixture', name: 'Fixed Fixture', whenToUse: 'Items that are only opened.', panels: [{ id: 'main', label: 'Fixed' }],
      data: { itemKinds: { ledger: { label: 'ledger', plural: 'ledgers', actions: ['open', 'rename'], records: [] } } } })
    const workspace = await openWorkspace([...allExtensions(), noNew, knownExtension(SERVER_MANIFEST)])
    const several = refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Partner pilots' }), 'bad-args')
    expect(several.kinds).toStrictEqual(['pipeline', 'contact-list'])
    expect(several.message).toContain('pipeline, contact-list')
    expect(refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Partner pilots', kind: 'board' }), 'no-such-kind').kinds).toStrictEqual(['pipeline', 'contact-list'])
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'X', kind: 'pipeline' }), 'no-such-kind')
    expect(refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'dashboard-fixture', name: 'Second dashboard' }), 'action-not-allowed').message).toContain('extension open dashboard-fixture')
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'dashboard-fixture', name: 'Second dashboard', kind: 'dashboard' }), 'action-not-allowed')
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'fixed-fixture', name: 'A ledger' }), 'action-not-allowed')
    for (const name of [undefined, '', '   ', '\n\t', 12]) refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'new', { name: 'No extension' }), 'bad-args')
    expect(done(await workspace.items.run(AGENT, 'list', { extension: 'notes-fixture' })).items).toStrictEqual([])
    expect(workspace.opened).toStrictEqual([])
    // One kind: --kind isn't needed.
    expect(done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Only kind' })).item.kind).toBe('board')
    expect(done(await workspace.items.run(AGENT, 'new', { extension: 'server-fixture', name: 'Local log' })).item.kind).toBe('log')
  })

  it('T-U-110 a server-backed extension can\'t make an item in a remote workspace (not-local); others can', async () => {
    const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST), knownExtension(SERVER_MANIFEST)], { local: false })
    expect(refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'server-fixture', name: 'Remote log' }), 'not-local').message).toContain('Server Fixture')
    expect(done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Remote board' })).item.name).toBe('Remote board')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items).toHaveLength(1)
  })
})

describe('data set, add, edit, remove (REQ-043)', () => {
  it('T-U-112 set changes only what is given and returns the item; a rename reaches the frame, lists and links at once', async () => {
    const workspace = await openWorkspace([knownExtension({ ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, settings: { density: { meaning: 'Spacing', type: 'choice', allowed: ['compact', 'roomy'] } } } })])
    const board = done(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Vendor renewal', description: 'Renewal terms and pricing for Northwind, due March 1.' })).item.id
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    const renamed = done(await workspace.items.run(AGENT, 'set', { item: board, name: 'Northwind renewal', ...READING }))
    expect(renamed).toStrictEqual({ item: { id: board, name: 'Northwind renewal', description: 'Renewal terms and pricing for Northwind, due March 1.', settings: {} }, labels: { changed: ['name'], renamedFrom: 'Vendor renewal' } })
    expect(formatDataHuman('set', renamed, { item: board, name: 'Northwind renewal' })).toBe(`Renamed Vendor renewal to Northwind renewal (${board}).`)
    expect(events).toStrictEqual([`changed:${board}`])
    await expect(workspace.items.view(board)).resolves.toMatchObject({ name: 'Northwind renewal' })
    expect((await workspace.items.listViews())[0]!.name).toBe('Northwind renewal')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items[0].name).toBe('Northwind renewal')
    expect(done(await workspace.items.resolveOpenTarget(AGENT, 'Northwind renewal')).item).toMatchObject({ id: board, name: 'Northwind renewal' })
    await expect(workspace.read(`.cooperate/extensions/notes-fixture/${board}/README.md`)).resolves.toContain('# Northwind renewal')

    // Without the CLI's request for names the result is the reference's, whole: { item } and nothing else.
    const settings = done(await workspace.items.run(AGENT, 'set', { item: board, settings: { density: 'roomy' } }))
    expect(settings).toStrictEqual({ item: { id: board, name: 'Northwind renewal', description: 'Renewal terms and pricing for Northwind, due March 1.', settings: { density: 'roomy' } } })
    expect(formatDataHuman('set', { ...settings, labels: { changed: ['density'] } }, {})).toBe(`Changed Northwind renewal (${board}): density.`)
    expect(done(await workspace.items.run(AGENT, 'set', { item: board, description: '' }))).toStrictEqual({ item: { id: board, name: 'Northwind renewal', description: '', settings: { density: 'roomy' } } })
    expect(done(await workspace.items.run(AGENT, 'set', { item: board, description: '' })).item).toStrictEqual({ id: board, name: 'Northwind renewal', description: '', settings: { density: 'roomy' } })
    for (const args of [{}, { name: '' }, { name: '  ' }, { name: 12 }, { description: 5 }, { settings: 'density=roomy' }]) refusedWith(await workspace.items.run(AGENT, 'set', { item: board, ...args }), 'bad-args')
    expect(done(await workspace.items.run(AGENT, 'show', { item: board }))).toMatchObject({ name: 'Northwind renewal', description: '', settings: { density: 'roomy' } })
  })

  it('T-U-112 add, edit and remove return the record, what changed and how many linked to it, with the reference\'s human lines', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Contract')
    const added = done(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { color: 'pink', x: '604', y: '64', tags: 'legal', group }, body: 'Clause 9.2 renews for 24 months, not 12', fromText: true, ...READING }))
    const note = added.record.id
    expect(added).toStrictEqual({ labels: { item: 'Vendor renewal' }, record: { id: note, kind: 'note', body: 'Clause 9.2 renews for 24 months, not 12',
      fields: { color: 'pink', x: 604, y: 64, tags: ['legal'], group, created: added.record.fields.created, updated: added.record.fields.created, updatedBy: { kind: 'agent', id: AGENT.id, name: AGENT.name } } } })
    expect(formatDataHuman('add', added, { item: board, kind: 'note' })).toBe(`Added ${note} to Vendor renewal.`)

    const edited = done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'blue' }, unset: ['group'] }))
    expect(Object.keys(edited)).toStrictEqual(['record', 'changed'])
    expect(edited.changed).toStrictEqual(['color', 'group'])
    expect(edited.record.fields.group).toBeUndefined()
    expect(formatDataHuman('edit', edited, { item: board, record: note })).toBe(`Edited ${note}: color, group.`)
    done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { group } }))
    // As a tool or a panel calls them, add and remove return the reference's keys and no others.
    const second = done(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 10, y: 10, group }, body: 'Second' }))
    expect(Object.keys(second)).toStrictEqual(['record'])
    const loose = await addGroup(workspace, board, 'Unused')
    expect(done(await workspace.items.run(AGENT, 'remove', { item: board, record: loose }))).toStrictEqual({ removed: { id: loose, kind: 'group' }, linkedFrom: 0 })

    const removed = done(await workspace.items.run(AGENT, 'remove', { item: board, record: group, ...READING }))
    expect(removed).toStrictEqual({ removed: { id: group, kind: 'group' }, linkedFrom: 2, labels: { item: 'Vendor renewal', linkedFrom: '2 notes' } })
    expect(formatDataHuman('remove', removed, { item: board, record: group })).toBe(`Removed ${group} (group) from Vendor renewal. 2 notes linked to it now show no group.`)
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/${board}/records/${group}.md`)).resolves.toBe(false)
    expect(formatDataHuman('remove', done(await workspace.items.run(AGENT, 'remove', { item: board, record: note, ...READING })), { item: board })).toBe(`Removed ${note} (note) from Vendor renewal.`)
    refusedWith(await workspace.items.run(AGENT, 'remove', { item: board }), 'bad-args')
  })

  it('T-U-113 unsetting a required field is field-required, and the record stays as it was', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const note = await addNote(workspace, board, 'Text')
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, unset: ['x'] }), 'field-required')).toMatchObject({ field: 'x' })
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: group, set: { color: 'gray' }, unset: ['name'] }), 'field-required')).toMatchObject({ field: 'name' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: group })).fields).toMatchObject({ name: 'Pricing' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: group })).fields.color).toBeUndefined()
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, unset: ['color', 'tags'] })).changed).toStrictEqual(['color', 'tags'])
  })

  it('T-U-113 every change command on an archived, upgrade-failed or newer-version item is read-only with the reason, most pressing first', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    const file = workspace.path('a.txt')
    await fsp.writeFile(file, 'hello')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file }))
    const changes: Array<[string, Record<string, unknown>]> = [
      ['set', { name: 'Renamed' }], ['add', { kind: 'group', set: { name: 'Pricing' } }], ['edit', { record: note, set: { color: 'pink' } }], ['remove', { record: note }],
      ['attach', { record: note, file }], ['detach', { record: note, attachment: 'a.txt' }], ['apply', { ops: [{ op: 'remove', record: note }] }], ['revert', { backup: 'bk_000000' }],
    ]
    const expectReadOnly = async (reason: string, commands = changes) => {
      const before = await workspace.read(`.cooperate/extensions/notes-fixture/${board}/records/${note}.md`)
      for (const [command, args] of commands) {
        for (const caller of [AGENT, USER, { kind: 'panel', extension: 'notes-fixture' } as const]) {
          const refused = refusedWith(await workspace.items.run(caller, command, { item: board, ...args }), 'read-only')
          expect(refused.reason, `${command} (${reason})`).toBe(reason)
          expect(refused.message).toContain('Vendor renewal')
        }
      }
      await expect(workspace.read(`.cooperate/extensions/notes-fixture/${board}/records/${note}.md`)).resolves.toBe(before)
      expect(done(await workspace.items.run(AGENT, 'show', { item: board })).readOnly).toBe(reason)
      expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Text')
    }

    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    await expectReadOnly('archived')
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } }), 'read-only').message).toContain('data restore')

    // Archived and its upgrade failed: the failure is the reason; restore and archive are refused too.
    workspace.extensions.put(knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: 'export function upgrade() { throw new Error("broken") }' }))
    await workspace.items.upgradeExtension('notes-fixture')
    await expectReadOnly('upgrade-failed', [...changes, ['restore', {}], ['archive', {}]])

    // And written by a newer version than the one installed: that comes first.
    const itemFile = workspace.path(`.cooperate/extensions/notes-fixture/${board}/item.yaml`)
    await fsp.writeFile(itemFile, (await fsp.readFile(itemFile, 'utf8')).replace('formatVersion: 1', 'formatVersion: 9'))
    await expectReadOnly('newer-version', [...changes, ['restore', {}], ['archive', {}]])
  })
})

describe('data archive and restore (REQ-045)', () => {
  it('T-U-116 archive and restore set and clear archivedAt, log the action, and return the item', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Conference follow-ups')
    const note = await addNote(workspace, board, 'Text')
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    const archived = done(await workspace.items.run(AGENT, 'archive', { item: 'Conference follow-ups' }))
    expect(archived).toStrictEqual({ item: { id: board, name: 'Conference follow-ups', archived: true } })
    expect(formatDataHuman('archive', archived, {})).toBe(`Archived Conference follow-ups (${board}). It's listed under Archived in Open…, with Restore.`)
    await expect(workspace.read(`.cooperate/extensions/notes-fixture/${board}/item.yaml`)).resolves.toMatch(/archivedAt: "?\d{4}-/)
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board].archivedAt).toMatch(/^\d{4}-/)
    // An open panel keeps showing it, in the archived state.
    await expect(workspace.items.view(board)).resolves.toMatchObject({ archived: true, readOnly: 'archived', missing: false })
    expect(events).toStrictEqual([`changed:${board}`])
    // Archiving an archived item changes nothing and says archived: true.
    expect(done(await workspace.items.run(AGENT, 'archive', { item: board }))).toStrictEqual(archived)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries.map((entry: { changes: Array<{ action: string }> }) => entry.changes[0]!.action)).toStrictEqual(['archive', 'add', 'new'])
    expect(events).toHaveLength(1)

    const restored = done(await workspace.items.run(AGENT, 'restore', { item: board }))
    expect(restored).toStrictEqual({ item: { id: board, name: 'Conference follow-ups', archived: false } })
    expect(formatDataHuman('restore', restored, {})).toBe(`Restored Conference follow-ups (${board}).`)
    await expect(workspace.read(`.cooperate/extensions/notes-fixture/${board}/item.yaml`)).resolves.toContain('archivedAt: null')
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board].archivedAt).toBeNull()
    expect(done(await workspace.items.run(AGENT, 'restore', { item: board }))).toStrictEqual(restored)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries[0]).toMatchObject({ by: { kind: 'agent', id: AGENT.id }, changes: [{ action: 'restore' }] })
    // Nothing in the item was touched.
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } })).record.fields.color).toBe('pink')
    // The archived state survives a restart.
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    await workspace.reopen()
    await expect(workspace.items.view(board)).resolves.toMatchObject({ archived: true })
  })

  it('T-U-116 a kind that doesn\'t declare Archive refuses it with action-not-allowed', async () => {
    const noArchive = knownExtension({ ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, itemKinds: { board: { ...NOTES_MANIFEST.data.itemKinds.board, actions: ['new', 'open', 'rename', 'delete'] } } } })
    const workspace = await openWorkspace([noArchive, knownExtension(DASHBOARD_MANIFEST)])
    const board = await newBoard(workspace)
    for (const caller of [AGENT, USER]) {
      expect(refusedWith(await workspace.items.run(caller, 'archive', { item: board }), 'action-not-allowed').message).toContain('board')
      refusedWith(await workspace.items.run(caller, 'restore', { item: board }), 'action-not-allowed')
    }
    const dashboard = done(await workspace.items.resolveOpenTarget(USER, 'dashboard-fixture')).item.id
    refusedWith(await workspace.items.run(USER, 'archive', { item: dashboard }), 'action-not-allowed')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ archived: false })
  })

  it('T-U-116 archived items are left out of the list and of records across items unless asked for; there is no data delete', async () => {
    const workspace = await openWorkspace(allExtensions())
    const board = await newBoard(workspace, 'Kept')
    const archived = await newBoard(workspace, 'Put away')
    await addNote(workspace, board, 'In the kept board')
    const hidden = await addNote(workspace, archived, 'In the archived board')
    done(await workspace.items.run(AGENT, 'archive', { item: archived }))
    const names = async (args: Record<string, unknown>) => done(await workspace.items.run(AGENT, 'list', { extension: 'notes-fixture', ...args })).items.map((item: { name: string }) => item.name)
    await expect(names({})).resolves.toStrictEqual(['Kept'])
    await expect(names({ archived: false })).resolves.toStrictEqual(['Kept'])
    await expect(names({ archived: true })).resolves.toStrictEqual(['Put away', 'Kept'])
    expect(done(await workspace.items.run(AGENT, 'records', { extension: 'notes-fixture', kind: 'note' })).records.map((record: { summary: string }) => record.summary)).toStrictEqual(['In the kept board'])
    // What a search over extension data is given: every item with its archived state, so archived ones can be left out or included.
    const views = await workspace.items.listViews('notes-fixture')
    expect(views.map(view => [view.name, view.archived]).sort()).toStrictEqual([['Kept', false], ['Put away', true]])
    // Named directly, an archived item still reads.
    expect(done(await workspace.items.run(AGENT, 'read', { item: archived, record: hidden })).body).toBe('In the archived board')
    expect(done(await workspace.items.run(AGENT, 'show', { item: 'Put away' })).archived).toBe(true)
    // No delete, for anyone, however it is spelled; the archived item is still on disk.
    refusedWith(await workspace.items.run(AGENT, 'delete', { item: archived }), 'human-only')
    expect(DATA_COMMAND_NAMES.some(name => /delete/i.test(name))).toBe(false)
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/${archived}/records/${hidden}.md`)).resolves.toBe(true)
  })

  it('T-U-116 boards and maps keep their own delete commands as they were; the CLI sends a data delete to the host to be refused as human-only', () => {
    const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
    expect(request(['board', 'delete-board', 'Website relaunch'])).toStrictEqual({ method: 'cate.board.deleteBoard', args: { board: 'Website relaunch' } })
    expect(request(['map', 'delete-map', 'map_19ac03'])).toStrictEqual({ method: 'cate.map.deleteMap', args: { map: 'map_19ac03' } })
    // A board's card and a map's node are still deleted by their own commands too.
    expect(request(['board', 'delete', 'card_1']).method).toBe('cate.board.delete')
    expect(request(['map', 'delete', 'node_1', '--map', 'map_19ac03'])).toStrictEqual({ method: 'cate.map.delete', args: { map: 'map_19ac03', id: 'node_1' } })
    // Neither spelling is borrowed for extension items: each goes to the host with nothing but its name, and the host refuses it (above).
    for (const command of ['delete', 'delete-item', 'delete-board', 'delete-map']) expect(request(['data', command, 'itm_7c2e19']), command).toStrictEqual({ method: `cate.data.${command}`, args: {} })
  })
})
