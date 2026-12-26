import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { AGENT, NOTES_UPGRADE, addNote, closeWorkspaces, done, folderSnapshot, knownExtension, newBoard, openWorkspace, refusedWith, until } from './testWorkspace'

afterEach(closeWorkspaces)

const V2 = (source: string = NOTES_UPGRADE) => knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: source })
const formatOf = async (workspace: Awaited<ReturnType<typeof openWorkspace>>, item: string): Promise<number> => done(await workspace.items.run(AGENT, 'show', { item })).formatVersion

describe('when upgrades run (REQ-034.2, .3, .7)', () => {
  it('T-I-009 a replace that raises the format upgrades every item of that extension, in every open workspace, well within 60 s', async () => {
    const first = await openWorkspace()
    const second = await openWorkspace()
    const boards = [await newBoard(first, 'One'), await newBoard(first, 'Two'), await newBoard(first, 'Archived')]
    done(await first.items.run(AGENT, 'archive', { item: boards[2] }))
    const elsewhere = await newBoard(second, 'In another workspace')
    const note = await addNote(first, boards[0]!, 'Text')
    const started = Date.now()
    first.extensions.put(V2())
    second.extensions.put(V2())
    await Promise.all([first.items.upgradeExtension('notes-fixture'), second.items.upgradeExtension('notes-fixture')])
    expect(Date.now() - started).toBeLessThan(60_000)
    for (const board of boards) await expect(formatOf(first, board)).resolves.toBe(2)
    await expect(formatOf(second, elsewhere)).resolves.toBe(2)
    // An agent reading right after the replace sees the new format.
    expect(done(await first.items.run(AGENT, 'read', { item: boards[0], record: note })).fields.due).toBe('2026-12-01')
    expect(done(await first.items.run(AGENT, 'show', { item: boards[2] })).archived).toBe(true)
  })

  it('T-I-009 once the new declaration is live, a command that reaches an item first upgrades it before reading or changing it', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    // The replace made the format-2 declaration live; its own pass over the items has not started yet.
    workspace.extensions.put(V2())
    const edited = done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } }))
    // The edit was checked against format 2 on a format-2 item: the upgrade ran first and its result is kept.
    expect(edited.record.fields).toMatchObject({ color: 'pink', due: '2026-12-01' })
    await expect(formatOf(workspace, board)).resolves.toBe(2)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries.map((entry: { changes: Array<{ action: string }> }) => entry.changes[0]!.action).slice(0, 2)).toStrictEqual(['edit', 'upgrade'])
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups).toHaveLength(1)
    // The replace's own pass then finds nothing left to do.
    await workspace.items.upgradeExtension('notes-fixture')
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups).toHaveLength(1)
  })

  it('T-I-009 a read that reaches a behind item first gets the new format, and the panel\'s view of it too', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    workspace.extensions.put(V2())
    const [read, shown] = await Promise.all([workspace.items.run(AGENT, 'read', { item: board, record: note }), workspace.items.run(AGENT, 'show', { item: board })])
    expect(done(read).fields.due).toBe('2026-12-01')
    expect(done(shown).formatVersion).toBe(2)
    // Two commands arriving together started one upgrade, not two.
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups).toHaveLength(1)
  })

  it('T-I-009 when that upgrade fails, the item is left in its old format, read-only, and a change is refused instead of being written into it', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    const before = await folderSnapshot(workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`))
    workspace.extensions.put(V2('export function upgrade() { throw new Error("no") }'))
    const refused = refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { due: '2027-01-01' } }), 'read-only')
    expect(refused).toMatchObject({ reason: 'upgrade-failed' })
    await expect(folderSnapshot(workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`))).resolves.toStrictEqual(before)
    // It can still be read, as format 1, and the failed upgrade isn't run again by every command.
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).formatVersion).toBe(1)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.due).toBeUndefined()
  })

  it('T-I-009 items in an older format are upgraded when the workspace opens', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    await workspace.items.close()
    workspace.extensions.put(V2())
    await workspace.reopen()
    await expect(formatOf(workspace, board)).resolves.toBe(2)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.due).toBe('2026-12-01')
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups).toHaveLength(1)
  })

  it('T-I-009 an item folder that appears in an older format is registered and upgraded', async () => {
    const source = await openWorkspace()
    const board = await newBoard(source, 'Pulled through git')
    const note = await addNote(source, board, 'Text')
    const workspace = await openWorkspace([V2()])
    const changes: string[] = []
    workspace.items.subscribe(change => changes.push(change.changes[0]!.action))
    await fsp.cp(source.path(`.cooperate/extensions/notes-fixture/${board}`), workspace.path(`.cooperate/extensions/notes-fixture/${board}`), { recursive: true })
    const waited = await until(() => changes.includes('upgrade'))
    expect(waited).toBeLessThan(5000)
    await expect(formatOf(workspace, board)).resolves.toBe(2)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.due).toBe('2026-12-01')
    await expect(formatOf(source, board)).resolves.toBe(1)
  })

  it('T-I-009 a command on an item whose upgrade is running waits for it instead of reading the old format', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    // An upgrade that takes a while (a busy loop: there are no timers inside).
    workspace.extensions.put(V2(`export function upgrade(fromVersion, item) {
      const until = Date.now() + 400
      while (Date.now() < until) {}
      return { ...item, records: item.records.map(record => ({ ...record, fields: { ...record.fields, due: '2026-12-01' } })) }
    }`))
    const upgrading = workspace.items.upgradeExtension('notes-fixture')
    const started = Date.now()
    const [read, shown, edited] = await Promise.all([
      workspace.items.run(AGENT, 'read', { item: board, record: note }),
      workspace.items.run(AGENT, 'show', { item: board }),
      workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } }),
    ])
    expect(Date.now() - started).toBeGreaterThanOrEqual(300)
    expect(done(read).fields.due).toBe('2026-12-01')
    expect(done(shown).formatVersion).toBe(2)
    expect(done(edited).record.fields).toMatchObject({ color: 'pink', due: '2026-12-01' })
    await upgrading
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries.map((entry: { changes: Array<{ action: string }> }) => entry.changes[0]!.action).slice(0, 2)).toStrictEqual(['edit', 'upgrade'])
  })

  it('T-I-009 a command stops waiting at the bound and reads what is there', async () => {
    const workspace = await openWorkspace(undefined, { upgradeWaitMs: 100 })
    const board = await newBoard(workspace)
    workspace.extensions.put(V2(`export function upgrade(fromVersion, item) { const until = Date.now() + 2000; while (Date.now() < until) {} return item }`))
    const upgrading = workspace.items.upgradeExtension('notes-fixture')
    // The upgrade is still busy, so an answer in the old format is one that stopped waiting.
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).formatVersion).toBe(1)
    await upgrading
    await expect(formatOf(workspace, board)).resolves.toBe(2)
  })
})
