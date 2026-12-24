import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { formatDataHuman } from '../../shared/dataFormat'
import { controlRefusal, inControl, withController } from './control'
import { AGENT, OTHER_AGENT, USER, addNote, closeWorkspaces, done, newBoard, openWorkspace, refusedWith } from './testWorkspace'

afterEach(closeWorkspaces)

describe('control of an item (REQ-041)', () => {
  it('T-U-107 an agent without control is refused every change with not-in-control, naming data join, and nothing changes', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text', { color: 'blue' })
    const folder = `.cooperate/extensions/notes-fixture/${board}`
    const before = [await workspace.read(folder, 'item.yaml'), await workspace.read(folder, 'records', `${note}.md`)]
    const heard: unknown[] = []
    workspace.items.subscribe(change => heard.push(change))
    const changes: Array<[string, Record<string, unknown>]> = [
      ['set', { name: 'Mine now' }], ['add', { kind: 'note', set: { x: 1, y: 1 }, body: 'Sneaked in' }], ['edit', { record: note, set: { color: 'pink' } }], ['remove', { record: note }],
      ['attach', { record: note, file: workspace.path(folder, 'item.yaml') }], ['detach', { record: note, attachment: 'x.png' }], ['apply', { ops: [{ op: 'remove', record: note }] }],
      ['archive', {}], ['restore', {}], ['revert', { backup: 'bk_000000' }],
    ]
    for (const [command, args] of changes) {
      const refused = refusedWith(await workspace.items.run(OTHER_AGENT, command, { item: board, ...args }), 'not-in-control')
      expect(refused.message, command).toContain('data join')
      expect(refused.message).toContain(board)
    }
    expect([await workspace.read(folder, 'item.yaml'), await workspace.read(folder, 'records', `${note}.md`)]).toStrictEqual(before)
    expect(heard).toStrictEqual([])
    // Reading needs no control.
    expect(done(await workspace.items.run(OTHER_AGENT, 'read', { item: board, record: note })).body).toBe('Text')
    expect(done(await workspace.items.run(OTHER_AGENT, 'show', { item: board }))).toMatchObject({ inControl: false, controlledBy: [AGENT.id] })
    expect(done(await workspace.items.run(OTHER_AGENT, 'list', {})).items[0].inControl).toBe(false)
  })

  it('T-U-107 the agent that made an item controls it; the user and the panel never need control', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    expect(parse(await workspace.read(`.cooperate/extensions/notes-fixture/${board}/item.yaml`)).controllers).toStrictEqual([AGENT.id])
    await expect(workspace.items.hasControl(board, AGENT.id)).resolves.toBe(true)
    await expect(workspace.items.hasControl(board, OTHER_AGENT.id)).resolves.toBe(false)
    await expect(workspace.items.hasControl('itm_000000', AGENT.id)).resolves.toBe(false)
    const note = await addNote(workspace, board, 'By its maker')
    done(await workspace.items.run(USER, 'edit', { item: board, record: note, set: { color: 'pink' } }))
    done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'edit', { item: board, record: note, set: { color: 'green' } }))
    done(await workspace.items.run(USER, 'set', { item: board, name: 'Renamed by the user' }))
    // An item the user made has no agent in control until the user allows one.
    const users = await newBoard(workspace, 'The user\'s board', USER)
    expect(done(await workspace.items.run(USER, 'show', { item: users }))).toMatchObject({ inControl: true, controlledBy: [] })
    refusedWith(await workspace.items.run(AGENT, 'add', { item: users, kind: 'group', set: { name: 'Pricing' } }), 'not-in-control')
    expect(inControl(USER, { controllers: [] })).toBe(true)
    expect(inControl({ kind: 'panel', extension: 'other' }, { controllers: [] })).toBe(true)
    expect(inControl(AGENT, { controllers: [OTHER_AGENT.id] })).toBe(false)
    expect(controlRefusal(AGENT, { id: 'itm_7c2e19', name: 'Vendor renewal', controllers: [AGENT.id] })).toBeNull()
    expect(withController(['a'], 'a')).toStrictEqual(['a'])
    expect(withController(['a'], 'b')).toStrictEqual(['a', 'b'])
  })

  it('T-U-108 join makes a pending request with the item and the narrative, and the answer gives control', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const narrative = 'The contract has two clauses that affect the renewal date. I\'d like to put them on the board.'
    const result = done(await workspace.items.run(OTHER_AGENT, 'join', { item: 'Vendor renewal', narrative: `  ${narrative}  ` }))
    expect(result).toStrictEqual({ pending: true, item: { id: board, name: 'Vendor renewal' }, requestId: 'int_0' })
    expect(workspace.joins).toStrictEqual([{ item: board, agent: OTHER_AGENT.id, narrative }])
    expect(formatDataHuman('join', result, { item: 'Vendor renewal', narrative })).toBe(`Asked for control of Vendor renewal (${board}). The user will answer under Needs input.`)
    // Pending is not control.
    refusedWith(await workspace.items.run(OTHER_AGENT, 'add', { item: board, kind: 'group', set: { name: 'Legal' } }), 'not-in-control')
    // The user's Allow.
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await workspace.items.grantControl(board, OTHER_AGENT.id)
    await workspace.items.grantControl(board, OTHER_AGENT.id)
    expect(events).toStrictEqual([`changed:${board}`])
    expect(parse(await workspace.read(`.cooperate/extensions/notes-fixture/${board}/item.yaml`)).controllers).toStrictEqual([AGENT.id, OTHER_AGENT.id])
    expect(done(await workspace.items.run(OTHER_AGENT, 'add', { item: board, kind: 'group', set: { name: 'Legal' } })).record.fields.name).toBe('Legal')
    // Control survives a restart, and isn't a change to the data.
    await workspace.reopen()
    await expect(workspace.items.hasControl(board, OTHER_AGENT.id)).resolves.toBe(true)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries.map((entry: { changes: Array<{ action: string }> }) => entry.changes[0]!.action)).toStrictEqual(['add', 'new'])
  })

  it('T-U-108 join by an agent in control is already-in-control; a second join while one is pending returns the same request', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    refusedWith(await workspace.items.run(AGENT, 'join', { item: board, narrative: 'I want it' }), 'already-in-control')
    const [first, second] = await Promise.all([
      workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative: 'To add the clauses' }),
      workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative: 'Asking again' }),
    ])
    expect(done(first).requestId).toBe(done(second).requestId)
    expect(done(await workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative: 'And again' })).requestId).toBe(done(first).requestId)
    expect(workspace.joins).toHaveLength(1)
    // Another agent's request is its own.
    const third = { kind: 'agent', id: 'agent:third', name: 'Third' } as const
    expect(done(await workspace.items.run(third, 'join', { item: board, narrative: 'Me too' })).requestId).not.toBe(done(first).requestId)
    expect(workspace.joins).toHaveLength(2)
  })

  it('T-U-108 join without a narrative, by the user, for an unknown item, or with no way to ask is refused', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    for (const narrative of [undefined, '', '   ', 12]) refusedWith(await workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative }), 'bad-args')
    refusedWith(await workspace.items.run(USER, 'join', { item: board, narrative: 'Why would I' }), 'bad-args')
    refusedWith(await workspace.items.run(OTHER_AGENT, 'join', { item: 'itm_000000', narrative: 'Nothing there' }), 'no-such-item')
    expect(workspace.joins).toStrictEqual([])
    const bare = await openWorkspace(undefined, { requestJoin: undefined })
    const other = await newBoard(bare)
    refusedWith(await bare.items.run(OTHER_AGENT, 'join', { item: other, narrative: 'Please' }), 'host-unavailable')
  })
})
