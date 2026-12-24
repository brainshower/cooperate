import { afterEach, describe, expect, it } from 'vitest'
import { englishT } from '../../shared/i18n'
import { NOTES_MANIFEST, NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { AGENT, NOTES_UPGRADE, USER, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith } from './testWorkspace'

afterEach(closeWorkspaces)

const REGISTRY = '.cooperate/extensions/registry.json'
const BROKEN = 'export function upgrade() { throw new Error("no such field: h") }'
const V2 = (source: string, version: number) => knownExtension(NOTES_V2_MANIFEST, { version, upgradeSource: source })

describe('a failed upgrade is remembered (REQ-035.6)', () => {
  it('T-U-154 the failure is recorded as upgradeFailed on the registry entry, with the version, formats, error and when the notice was shown', async () => {
    const workspace = await openWorkspace(undefined, { now: () => new Date('2026-11-12T10:20:00.000Z') })
    const board = await newBoard(workspace)
    const fine = await newBoard(workspace, 'Q1 planning')
    workspace.extensions.put(V2('export function upgrade(v, item) { if (item.name === "Vendor renewal") throw new Error("no such field: h"); return item }', 2))
    await workspace.items.upgradeExtension('notes-fixture')
    const registry = JSON.parse(await workspace.read(REGISTRY))
    expect(registry[board].upgradeFailed).toStrictEqual({ version: 2, fromFormat: 1, toFormat: 2, error: englishT('extensions:upgrades.threw', { reason: 'no such field: h' }), at: expect.stringMatching(/^2026-11-12T10:20:00\.\d{3}Z$/), noticeShownAt: null })
    expect(registry[fine].upgradeFailed).toBeUndefined()
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([{ itemId: board, name: 'Vendor renewal', extension: 'notes-fixture', failure: registry[board].upgradeFailed }])
    await workspace.items.noteUpgradeNoticeShown(board)
    await workspace.items.noteUpgradeNoticeShown(fine)
    await workspace.items.noteUpgradeNoticeShown('itm_000000')
    const shown = JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed.noticeShownAt
    expect(shown).toMatch(/^2026-11-12T10:20:00/)
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([])
    // Marking it shown again doesn't move the time.
    await workspace.items.noteUpgradeNoticeShown(board)
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed.noticeShownAt).toBe(shown)
  })

  it('T-U-154 after a restart the item is still read-only, the upgrade isn\'t tried again and no second notice is due', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    let reads = 0
    const counting = () => ({ ...V2(BROKEN, 2), readUpgradeSource: async () => { reads += 1; return BROKEN } })
    workspace.extensions.put(counting())
    await workspace.items.upgradeExtension('notes-fixture')
    expect(reads).toBe(1)
    await workspace.items.noteUpgradeNoticeShown(board)
    const failure = JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed

    const events: string[] = []
    await workspace.reopen()
    workspace.items.subscribeItems(event => events.push(event.kind))
    expect(reads).toBe(1)
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed).toStrictEqual(failure)
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([])
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: 'upgrade-failed' })
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } }), 'read-only')).toMatchObject({ reason: 'upgrade-failed' })
    expect(refusedWith(await workspace.items.run(USER, 'set', { item: board, name: 'Renamed' }), 'read-only')).toMatchObject({ reason: 'upgrade-failed' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Text')
    expect(events).toStrictEqual([])

    // Retried with the same version (a replace that changed nothing for it): the notice isn't due again.
    await workspace.items.upgradeExtension('notes-fixture')
    expect(reads).toBe(2)
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed.noticeShownAt).toBe(failure.noticeShownAt)
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([])
  })

  it('T-U-154 a replace retries; a new failed version is due a notice again, and a successful retry clears the failure', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    workspace.extensions.put(V2(BROKEN, 2))
    await workspace.items.upgradeExtension('notes-fixture')
    await workspace.items.noteUpgradeNoticeShown(board)

    workspace.extensions.put(V2('export function upgrade() { throw new Error("still wrong") }', 3))
    await workspace.items.upgradeExtension('notes-fixture')
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed).toMatchObject({ version: 3, error: englishT('extensions:upgrades.threw', { reason: 'still wrong' }), noticeShownAt: null })
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toHaveLength(1)

    // Replaced while the workspace was closed: the next open sees a newer version and retries.
    await workspace.items.close()
    workspace.extensions.put(V2(NOTES_UPGRADE, 4))
    await workspace.reopen()
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed).toBeUndefined()
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([])
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: null })
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } })).record.fields).toMatchObject({ color: 'pink', due: '2026-12-01' })
  })
  it('T-U-154 a replace that needs no upgrade (back to the item\'s own format) clears the failure, and the item can be changed again', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    workspace.extensions.put(V2(BROKEN, 2))
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: 'upgrade-failed' })
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))

    // The fix was to go back to format 1, at a new version: nothing needs upgrading.
    workspace.extensions.put(knownExtension(NOTES_MANIFEST, { version: 3 }))
    await workspace.items.upgradeExtension('notes-fixture')
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed).toBeUndefined()
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: null })
    expect(events).toStrictEqual([`changed:${board}`])
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([])
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } })).changed).toStrictEqual(['color'])
    // It stays cleared across a restart, and nothing is announced again.
    events.length = 0
    await workspace.reopen()
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed).toBeUndefined()
    await workspace.items.upgradeExtension('notes-fixture')
    expect(events).toStrictEqual([])
  })

  it('T-U-154 a failure is kept while its upgrade is still needed, and while the extension is removed', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    workspace.extensions.put(V2(BROKEN, 2))
    await workspace.items.upgradeExtension('notes-fixture')
    const failure = JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed
    // Removed: nothing is upgraded, and the record of the failure stays for when it is installed again.
    workspace.extensions.remove('notes-fixture')
    await workspace.items.upgradeExtension('notes-fixture')
    expect(JSON.parse(await workspace.read(REGISTRY))[board].upgradeFailed).toStrictEqual(failure)
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: 'upgrade-failed' })
  })
})
