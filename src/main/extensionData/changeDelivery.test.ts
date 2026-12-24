import fsp from 'fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, NOTES_V2_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import type { DataChangeSet } from '../../shared/extensionData'
import { byFor, Listeners } from './changeDelivery'
import { AGENT, NOTES_UPGRADE, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, until } from './testWorkspace'

afterEach(closeWorkspaces)

describe('who made each change (REQ-032)', () => {
  it('T-U-087 by is the agent, the user, the user through another extension, or the upgrade', () => {
    expect(byFor(AGENT, 'notes-fixture')).toStrictEqual({ kind: 'agent', id: AGENT.id, name: AGENT.name })
    expect(byFor(USER, 'notes-fixture')).toStrictEqual({ kind: 'user' })
    expect(byFor({ kind: 'panel', extension: 'notes-fixture' }, 'notes-fixture')).toStrictEqual({ kind: 'user' })
    expect(byFor({ kind: 'panel', extension: 'dashboard-fixture' }, 'notes-fixture')).toStrictEqual({ kind: 'user', through: 'dashboard-fixture' })
    expect(byFor({ kind: 'cate', reason: 'upgrade' }, 'notes-fixture')).toStrictEqual({ kind: 'cate', reason: 'upgrade' })
  })

  it('T-U-087 a listener that throws doesn\'t stop the change or the other listeners', () => {
    const failures: unknown[] = []
    const listeners = new Listeners<number>(error => failures.push(error))
    const heard: number[] = []
    listeners.add(() => { throw new Error('broken panel') })
    const stop = listeners.add(value => heard.push(value))
    listeners.emit(1)
    stop()
    listeners.emit(2)
    expect(heard).toStrictEqual([1])
    expect(failures).toHaveLength(2)
  })

  it('T-U-087 subscribers get one change set per applied change, with by for each kind of caller', async () => {
    const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)])
    const heard: DataChangeSet[] = []
    const stop = workspace.items.subscribe(change => heard.push(change))
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Renewals', kind: 'pipeline' })).item.id
    const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind' } })).record.id
    done(await workspace.items.run(USER, 'edit', { item: pipeline, record: deal, set: { value: 10 } }))
    done(await workspace.items.run({ kind: 'panel', extension: 'tracker-fixture' }, 'edit', { item: pipeline, record: deal, set: { value: 20 } }))
    done(await workspace.items.run({ kind: 'panel', extension: 'dashboard-fixture' }, 'edit', { item: pipeline, record: deal, set: { value: 30 } }))
    expect(heard).toStrictEqual([
      { item: pipeline, changes: [{ action: 'new' }], by: { kind: 'agent', id: AGENT.id, name: AGENT.name } },
      { item: pipeline, changes: [{ action: 'add', record: deal, kind: 'deal' }], by: { kind: 'agent', id: AGENT.id, name: AGENT.name } },
      { item: pipeline, changes: [{ action: 'edit', record: deal, kind: 'deal', fields: ['value'] }], by: { kind: 'user' } },
      { item: pipeline, changes: [{ action: 'edit', record: deal, kind: 'deal', fields: ['value'] }], by: { kind: 'user' } },
      { item: pipeline, changes: [{ action: 'edit', record: deal, kind: 'deal', fields: ['value'] }], by: { kind: 'user', through: 'dashboard-fixture' } },
    ])
    // A refused change tells nobody; after unsubscribing, nothing more arrives.
    refusedWith(await workspace.items.run(USER, 'edit', { item: pipeline, record: deal, set: { value: -1 } }), 'field-invalid')
    expect(heard).toHaveLength(5)
    stop()
    done(await workspace.items.run(USER, 'edit', { item: pipeline, record: deal, set: { value: 40 } }))
    expect(heard).toHaveLength(5)
  })

  it('T-U-087 an apply reaches subscribers as one change set', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'One')
    const gone = await addNote(workspace, board, 'Two')
    const heard = vi.fn()
    workspace.items.subscribe(heard)
    const result = done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [
      { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Legal', color: 'pink' } },
      { op: 'edit', record: note, set: { group: '$g1', x: 436 } },
      { op: 'remove', record: gone },
    ] }))
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard.mock.calls[0]![0]).toStrictEqual({ item: board, by: { kind: 'agent', id: AGENT.id, name: AGENT.name }, changes: [
      { action: 'add', record: result.added[0].id, kind: 'group' },
      { action: 'edit', record: note, kind: 'note', fields: ['group', 'x'] },
      { action: 'remove', record: gone, kind: 'note' },
    ] })
  })

  it('T-U-087 an upgrade is delivered as { kind: "cate", reason: "upgrade" }, and a hand edit as { kind: "file" }', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const heard: DataChangeSet[] = []
    workspace.items.subscribe(change => heard.push(change))
    workspace.extensions.put(knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE }))
    await workspace.items.upgradeExtension('notes-fixture')
    expect(heard).toStrictEqual([{ item: board, changes: [{ action: 'upgrade' }], by: { kind: 'cate', reason: 'upgrade' } }])
    const file = workspace.path(`.cooperate/extensions/notes-fixture/${board}/records/${group}.md`)
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace('name: Pricing', 'name: Costs'))
    await until(() => heard.length === 2)
    expect(heard[1]).toStrictEqual({ item: board, changes: [{ action: 'edit', record: group, kind: 'group' }], by: { kind: 'file' } })
  })
})
