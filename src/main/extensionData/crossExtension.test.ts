import { afterEach, describe, expect, it } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import type { DataChangeSet } from '../../shared/extensionData'
import { AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, type TestWorkspace } from './testWorkspace'

afterEach(closeWorkspaces)

const DASHBOARD = { kind: 'panel', extension: 'dashboard-fixture' } as const
const TRACKER = { kind: 'panel', extension: 'tracker-fixture' } as const

async function threeExtensions() {
  const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)])
  const board = await newBoard(workspace)
  const group = await addGroup(workspace, board, 'Pricing')
  const note = await addNote(workspace, board, 'Northwind proposes a 12% uplift', { group })
  const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' })).item.id as string
  const stage = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'stage', set: { name: 'Proposal' } })).record.id as string
  const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind', value: 1000, stage } })).record.id as string
  return { workspace, board, group, note, pipeline, stage, deal }
}
const snapshot = async (workspace: TestWorkspace, item: string) => JSON.stringify([done(await workspace.items.run(USER, 'show', { item })), done(await workspace.items.run(USER, 'records', { item })).records])

describe('one extension working with another\'s data (REQ-047)', () => {
  it('T-U-119 a panel reads another extension\'s records of the kinds it declared reading', async () => {
    const { workspace, board, note, pipeline, deal } = await threeExtensions()
    expect(done(await workspace.items.run(DASHBOARD, 'read', { item: pipeline, record: deal }))).toMatchObject({ id: deal, kind: 'deal', fields: { name: 'Northwind', value: 1000 } })
    expect(done(await workspace.items.run(DASHBOARD, 'read', { item: board, record: note })).body).toBe('Northwind proposes a 12% uplift')
    expect(done(await workspace.items.run(DASHBOARD, 'records', { extension: 'tracker-fixture', kind: 'deal' }))).toMatchObject({ total: 1, items: 1, records: [{ id: deal }] })
    expect(done(await workspace.items.run(DASHBOARD, 'records', { extension: 'notes-fixture', kind: 'note', where: ['created>=2026-01-01'] })).total).toBe(1)
    // Without a kind, only the kinds it declared come back.
    expect(done(await workspace.items.run(DASHBOARD, 'records', { item: pipeline })).records.map((record: { kind: string }) => record.kind)).toStrictEqual(['deal'])
    expect(done(await workspace.items.run(DASHBOARD, 'records', { item: board })).records.map((record: { kind: string }) => record.kind)).toStrictEqual(['note'])
    expect(done(await workspace.items.run(DASHBOARD, 'show', { item: pipeline })).name).toBe('Enterprise renewals')
    expect(done(await workspace.items.run(DASHBOARD, 'describe', { target: 'tracker-fixture' })).extension.id).toBe('tracker-fixture')
    expect(done(await workspace.items.run(DASHBOARD, 'history', { item: pipeline })).entries.length).toBeGreaterThan(0)
    // Its list holds its own item and the items of the extensions it reads.
    const listed = done(await workspace.items.run(DASHBOARD, 'list', {})).items.map((item: { extension: { id: string } }) => item.extension.id).sort()
    expect(listed).toStrictEqual(['dashboard-fixture', 'notes-fixture', 'tracker-fixture'])
    expect(done(await workspace.items.run(TRACKER, 'list', {})).items.map((item: { id: string }) => item.id)).toStrictEqual([pipeline])
  })

  it('T-U-119 an undeclared extension or kind is not-declared, for reads and for changes', async () => {
    const { workspace, board, group, note, pipeline, stage, deal } = await threeExtensions()
    const before = [await snapshot(workspace, board), await snapshot(workspace, pipeline)]
    // The dashboard reads deals and notes: not stages, not groups.
    refusedWith(await workspace.items.run(DASHBOARD, 'read', { item: pipeline, record: stage }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'read', { item: board, record: group }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'records', { item: pipeline, kind: 'stage' }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'records', { extension: 'notes-fixture', kind: 'group' }), 'not-declared')
    // The tracker declared nothing about notes.
    for (const [command, args] of [['read', { item: board, record: note }], ['records', { item: board }], ['show', { item: board }], ['describe', { target: 'notes-fixture' }], ['history', { item: board }], ['backups', { item: board }]] as const) {
      expect(refusedWith(await workspace.items.run(TRACKER, command, args), 'not-declared').message, command).toContain('tracker-fixture')
    }
    // The dashboard changes deals only: not stages, and nothing in notes (which it only reads).
    refusedWith(await workspace.items.run(DASHBOARD, 'add', { item: pipeline, kind: 'stage', set: { name: 'Won' } }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: stage, set: { name: 'Won' } }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'remove', { item: pipeline, record: stage }), 'not-declared')
    expect(refusedWith(await workspace.items.run(DASHBOARD, 'apply', { item: pipeline, ops: [{ op: 'edit', record: deal, set: { value: 5 } }, { op: 'remove', record: stage }] }), 'not-declared')).toMatchObject({ index: 1 })
    refusedWith(await workspace.items.run(DASHBOARD, 'edit', { item: board, record: note, set: { color: 'pink' } }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'add', { item: board, kind: 'note', set: { x: 1, y: 1 }, body: 'No' }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'attach', { item: board, record: note, name: 'a.txt', data: 'aGk=' }), 'not-declared')
    refusedWith(await workspace.items.run(DASHBOARD, 'new', { extension: 'notes-fixture', name: 'From the dashboard' }), 'not-declared')
    refusedWith(await workspace.items.run(TRACKER, 'new', { extension: 'notes-fixture', name: 'From the tracker' }), 'not-declared')
    expect([await snapshot(workspace, board), await snapshot(workspace, pipeline)]).toStrictEqual(before)
  })

  it('T-U-119 declared changes need no control and are logged as the user\'s through the extension', async () => {
    const { workspace, pipeline, deal } = await threeExtensions()
    const heard: DataChangeSet[] = []
    workspace.items.subscribe(change => heard.push(change))
    const through = { kind: 'user', through: 'dashboard-fixture' }
    const edited = done(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { value: 2500 } }))
    expect(edited.record.fields).toMatchObject({ value: 2500, updatedBy: through })
    const added = done(await workspace.items.run(DASHBOARD, 'add', { item: pipeline, kind: 'deal', set: { name: 'Contoso' } })).record.id
    done(await workspace.items.run(DASHBOARD, 'attach', { item: pipeline, record: added, name: 'terms.txt', data: Buffer.from('terms').toString('base64') }))
    done(await workspace.items.run(DASHBOARD, 'detach', { item: pipeline, record: added, attachment: 'terms.txt' }))
    done(await workspace.items.run(DASHBOARD, 'apply', { item: pipeline, ops: [{ op: 'edit', record: added, set: { value: 10 } }] }))
    done(await workspace.items.run(DASHBOARD, 'remove', { item: pipeline, record: added }))
    expect(heard.map(change => change.by)).toStrictEqual([through, through, through, through, through, through])
    expect(heard.map(change => change.changes[0]!.action)).toStrictEqual(['edit', 'add', 'attach', 'detach', 'edit', 'remove'])
    expect(done(await workspace.items.run(AGENT, 'history', { item: pipeline, limit: 6 })).entries.every((entry: { by: unknown }) => JSON.stringify(entry.by) === JSON.stringify(through))).toBe(true)
    // It can make an item of an extension it changes, also as the user through it, with no agent in control.
    const made = done(await workspace.items.run(DASHBOARD, 'new', { extension: 'tracker-fixture', name: 'Partner pilots', kind: 'pipeline' })).item.id
    expect(heard.at(-1)).toStrictEqual({ item: made, changes: [{ action: 'new' }], by: through })
    expect(done(await workspace.items.run(USER, 'show', { item: made })).controlledBy).toStrictEqual([])
    // The same checks apply as for anyone.
    expect(refusedWith(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { value: -5 } }), 'field-invalid')).toMatchObject({ field: 'value', reason: 'range' })
  })

  it('T-U-119 archive, restore, settings and revert of another extension\'s item from a panel are action-not-allowed; delete is human-only', async () => {
    const { workspace, pipeline } = await threeExtensions()
    for (const [command, args] of [['archive', {}], ['restore', {}], ['set', { name: 'Renamed' }], ['revert', { backup: 'bk_000000' }]] as const) {
      refusedWith(await workspace.items.run(DASHBOARD, command, { item: pipeline, ...args }), 'action-not-allowed')
    }
    refusedWith(await workspace.items.run(DASHBOARD, 'delete', { item: pipeline }), 'human-only')
    expect(done(await workspace.items.run(USER, 'show', { item: pipeline }))).toMatchObject({ name: 'Enterprise renewals', archived: false })
    // Its own panel can archive it.
    expect(done(await workspace.items.run(TRACKER, 'archive', { item: pipeline })).item.archived).toBe(true)
    // A read-only target is passed on as read-only.
    const { deal } = { deal: done(await workspace.items.run(USER, 'records', { item: pipeline, kind: 'deal' })).records[0].id }
    expect(refusedWith(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { value: 1 } }), 'read-only')).toMatchObject({ reason: 'archived' })
  })

  it('T-U-119 when the other extension was removed or isn\'t installed, its data is no-such-extension to the panel', async () => {
    const { workspace, pipeline, deal } = await threeExtensions()
    workspace.extensions.remove('tracker-fixture')
    for (const [command, args] of [['read', { item: pipeline, record: deal }], ['records', { item: pipeline }], ['records', { extension: 'tracker-fixture', kind: 'deal' }], ['show', { item: pipeline }], ['describe', { target: 'tracker-fixture' }],
      ['edit', { item: pipeline, record: deal, set: { value: 1 } }], ['new', { extension: 'tracker-fixture', name: 'More', kind: 'pipeline' }]] as const) {
      refusedWith(await workspace.items.run(DASHBOARD, command, args), 'no-such-extension')
    }
    // The user and agents still read the removed extension's item.
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: deal })).fields.name).toBe('Northwind')
    workspace.extensions.forget('tracker-fixture')
    refusedWith(await workspace.items.run(DASHBOARD, 'records', { extension: 'tracker-fixture', kind: 'deal' }), 'no-such-extension')
    refusedWith(await workspace.items.run(DASHBOARD, 'read', { item: pipeline, record: deal }), 'no-such-extension')
  })
})
