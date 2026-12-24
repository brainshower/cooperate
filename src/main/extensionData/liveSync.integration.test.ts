import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import type { DataChangeSet } from '../../shared/extensionData'
import { AGENT, addNote, closeWorkspaces, done, newBoard, openWorkspace, until } from './testWorkspace'

afterEach(closeWorkspaces)

describe('live sync with a real folder and watcher (REQ-032)', () => {
  it('T-I-008 an agent\'s change reaches a subscriber within 500 ms', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const heard: Array<{ change: DataChangeSet; at: number }> = []
    workspace.items.subscribe(change => heard.push({ change, at: Date.now() }))
    const started = Date.now()
    const note = await addNote(workspace, board, 'Ask about multi-year pricing')
    expect(heard).toHaveLength(1)
    expect(heard[0]!.at - started).toBeLessThan(500)
    expect(heard[0]!.change).toStrictEqual({ item: board, changes: [{ action: 'add', record: note, kind: 'note' }], by: { kind: 'agent', id: AGENT.id, name: AGENT.name } })
    // The watcher sees the same write and must not report it a second time as a hand edit.
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(heard).toHaveLength(1)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries).toHaveLength(2)
  })

  it('T-I-008 a hand edit of a record file reaches a subscriber within 1 s as by: file, and is logged as an edit', async () => {
    const workspace = await openWorkspace(undefined, { isOpen: () => true })
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Ask about multi-year pricing', { color: 'blue' })
    await new Promise(resolve => setTimeout(resolve, 300))
    const heard: DataChangeSet[] = []
    workspace.items.subscribe(change => heard.push(change))
    const file = workspace.path(`.cooperate/extensions/notes-fixture/${board}/records/${note}.md`)
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace('color: blue', 'color: green'))
    const waited = await until(() => heard.length > 0, 3000)
    expect(waited).toBeLessThan(1000)
    expect(heard).toStrictEqual([{ item: board, changes: [{ action: 'edit', record: note, kind: 'note' }], by: { kind: 'file' } }])
    expect((await workspace.items.sourceRows(board)).find(row => row.id === 'own')?.outsideChange).toBe(true)
    workspace.items.clearSourceNotice(board)
    expect((await workspace.items.sourceRows(board)).find(row => row.id === 'own')?.outsideChange).toBeUndefined()
    const newest = done(await workspace.items.run(AGENT, 'history', { item: board })).entries[0]
    expect(newest).toMatchObject({ by: { kind: 'file' }, changes: [{ action: 'edit', record: note, kind: 'note' }] })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.color).toBe('green')
    expect(done(await workspace.items.run(AGENT, 'show', { item: board }))).toMatchObject({ updated: newest.at, updatedBy: { kind: 'file' } })
    // A later change through the commands is not mistaken for a hand edit.
    done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } }))
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(heard.map(change => change.by.kind)).toStrictEqual(['file', 'agent'])
  })

  it('T-I-008 a record deleted by hand, a hand edit in a folder-kept item, and a hand edit of item.yaml are all picked up', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'To be deleted by hand')
    const kept = await addNote(workspace, board, 'Stays')
    await workspace.items.keepInWorkspace(board, 'boards/vendor')
    await new Promise(resolve => setTimeout(resolve, 300))
    const heard: DataChangeSet[] = []
    const events: string[] = []
    workspace.items.subscribe(change => heard.push(change))
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await fsp.rm(workspace.path(`boards/vendor/records/${note}.md`))
    await until(() => heard.length === 1, 3000)
    expect(heard[0]).toStrictEqual({ item: board, changes: [{ action: 'remove', record: note, kind: 'note' }], by: { kind: 'file' } })
    const file = workspace.path(`boards/vendor/records/${kept}.md`)
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace('Stays', 'Stays, edited'))
    await until(() => heard.length === 2, 3000)
    expect(heard[1]!.changes).toStrictEqual([{ action: 'edit', record: kept, kind: 'note' }])
    const itemFile = workspace.path('boards/vendor/item.yaml')
    await fsp.writeFile(itemFile, stringify({ ...parse(await fsp.readFile(itemFile, 'utf8')), name: 'Renamed by hand' }))
    await until(() => heard.length === 3, 3000)
    expect(heard[2]).toStrictEqual({ item: board, changes: [{ action: 'set' }], by: { kind: 'file' } })
    expect(events).toContain(`changed:${board}`)
    expect(done(await workspace.items.run(AGENT, 'show', { item: 'Renamed by hand' })).id).toBe(board)
  })

  it('T-I-008 with nobody subscribed nothing is delivered, and a reader gets the current values when it looks', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'First')
    done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, body: 'Second' }))
    const heard: DataChangeSet[] = []
    workspace.items.subscribe(change => heard.push(change))
    expect(heard).toStrictEqual([])
    expect(done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'read', { item: board, record: note })).body).toBe('Second')
  })
})
