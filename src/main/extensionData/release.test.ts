// Extensions REQ-055: what the user changed in an item since its controlling
// agent last looked, and the brief Release → Send hands that agent.
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import type { ItemPendingChanges } from '../../shared/extensionData'
import { isReleaseBrief } from '../../shared/releaseBriefMarker'
import { composeItemBrief, releaseRecipient } from './release'
import { AGENT, OTHER_AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace } from './testWorkspace'
import type { ItemAgents } from './types'

afterEach(closeWorkspaces)

/** The board's own panel, acting as the user. */
const PANEL = { kind: 'panel', extension: 'notes-fixture' } as const
const DASHBOARD = { kind: 'panel', extension: 'dashboard-fixture' } as const
const NONE: ItemPendingChanges = { added: [], changed: [], removed: [], item: false }

/** A workspace whose agents can be ended, closed and made to fail, with every brief they were given. */
async function workspaceWithAgents(extensions = [knownExtension(NOTES_MANIFEST)]) {
  const briefs: Array<{ to: string; text: string }> = []
  const state = { ended: new Set<string>(), closed: new Set<string>(), attached: new Map<string, string[]>(), failing: false, onWake: null as null | (() => Promise<void>) }
  const agents: ItemAgents = {
    isActive: id => !state.ended.has(id),
    isReachable: id => !state.closed.has(id),
    attachedControllers: item => state.attached.get(item) ?? [],
    async wake(to, text) {
      if (state.failing) throw new Error('the chat went away')
      briefs.push({ to, text })
      await state.onWake?.()
    },
  }
  const workspace = await openWorkspace(extensions, { agents })
  const pending = async (item: string) => (await workspace.items.view(item))?.pending
  return { workspace, briefs, state, pending }
}

test('sends only genuine user changes to the running attached chat, without a stored controller', async () => {
  const { workspace, state, pending, briefs } = await workspaceWithAgents()
  const board = await newBoard(workspace, 'Attached board', USER)
  const other = await newBoard(workspace, 'Other board', USER)
  state.attached.set(board, [AGENT.id])
  const attached = { ...AGENT, selectedItem: (id: string) => id === board }
  done(await workspace.items.run(attached, 'apply', {
    item: 'Attached board', ops: [{ op: 'add', kind: 'note', set: { x: 0, y: 0 }, body: 'From the attached chat' }],
  }))
  await expect(pending(board)).resolves.toBeUndefined()
  await expect(workspace.items.run(attached, 'apply', {
    item: other, ops: [{ op: 'add', kind: 'note', body: 'Outside the attachment' }],
  })).resolves.toMatchObject({ ok: false, code: 'not-in-control' })
  await expect(workspace.items.hasControl(board, AGENT.id)).resolves.toBe(false)
  const history = done(await workspace.items.run(attached, 'history', { item: board }))
  expect(history.entries[0].by).toMatchObject({ kind: 'agent', id: AGENT.id })
  await addNote(workspace, board, 'From the human', {}, PANEL)
  await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
  await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
  expect(briefs).toStrictEqual([{ to: AGENT.id, text: expect.stringContaining('1 note added') }])
})

test('dismisses the displayed changes across restarts, preserving history and later edits', async () => {
  const { workspace, pending, briefs } = await workspaceWithAgents()
  const board = await newBoard(workspace)
  const kept = await addNote(workspace, board, 'Keep on the board', {}, PANEL)
  const displayed = (await workspace.items.view(board))!.pendingCursor!
  const recent = await addNote(workspace, board, 'Changed after the display', {}, PANEL)
  await expect(workspace.items.dismissPendingChanges(board, 'unrecognized')).resolves.toBe(false)
  await expect(workspace.items.dismissPendingChanges(board, displayed)).resolves.toBe(true)
  expect(briefs).toHaveLength(0)
  await workspace.reopen()
  await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
  const history = done(await workspace.items.run(USER, 'history', { item: board }))
  expect(history.entries.flatMap((entry: { changes: Array<{ record?: string }> }) => entry.changes.map(change => change.record)))
    .toStrictEqual(expect.arrayContaining([kept, recent]))
  expect(done(await workspace.items.run(USER, 'read', { item: board, record: kept })).id).toBe(kept)
  await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
  expect(briefs[0]?.text).toContain(`since: ${JSON.stringify(displayed)}`)
})

test('keeps the reminder after a failed dismissal and lets dismissal win over a later Send', async () => {
  const { workspace, pending, briefs } = await workspaceWithAgents()
  const board = await newBoard(workspace)
  await addNote(workspace, board, 'Pending reminder', {}, PANEL)
  const cursor = (await workspace.items.view(board))!.pendingCursor!
  const write = vi.spyOn(workspace.fs, 'writeText').mockRejectedValueOnce(new Error('registry unavailable'))
  try {
    await expect(workspace.items.dismissPendingChanges(board, cursor)).resolves.toBe(false)
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
  } finally {
    write.mockRestore()
  }

  const dismissed = workspace.items.dismissPendingChanges(board, cursor)
  const released = workspace.items.releaseChanges(board)
  await expect(dismissed).resolves.toBe(true)
  await expect(released).resolves.toMatchObject({ ok: false, code: 'no-changes' })
  await expect(pending(board)).resolves.toBeUndefined()
  expect(briefs).toHaveLength(0)
})

describe('what the pending strip shows (REQ-055.1)', () => {
  it('ignores interaction state in existing history while retaining content changes and history', async () => {
    const manifest = structuredClone(NOTES_MANIFEST) as any
    const extension = knownExtension(manifest)
    const { workspace, pending, briefs } = await workspaceWithAgents([extension])
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Original')
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: note, set: { x: 40 } }))
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: note, set: { x: 0 } }))
    await expect(pending(board)).resolves.toBeDefined()
    extension.declaration.data.recordKinds.note!.fields.x!.interactionState = true
    await expect(pending(board)).resolves.toBeUndefined()
    await expect(workspace.items.releaseChanges(board)).resolves.toMatchObject({ ok: false, code: 'no-changes' })
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: note, set: { x: 50 }, body: 'Changed' }))
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, changed: [{ kind: 'note', count: 1 }] })
    await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
    expect(briefs).toHaveLength(1)
    const history = done(await workspace.items.run(AGENT, 'history', { item: board }))
    expect(history.entries.filter((entry: any) => entry.by.kind === 'user')).toHaveLength(3)
  })

  it('attributes content changes independently of interaction state saved through another extension', async () => {
    const manifest = structuredClone(TRACKER_MANIFEST) as any
    manifest.data.recordKinds.deal.fields.value.interactionState = true
    const { workspace, pending } = await workspaceWithAgents([knownExtension(manifest), knownExtension(DASHBOARD_MANIFEST)])
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Renewals', kind: 'pipeline' })).item.id as string
    const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind', value: 1000 } })).record.id as string
    done(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { value: 2000 } }))
    await expect(pending(pipeline)).resolves.toBeUndefined()
    done(await workspace.items.run(USER, 'edit', { item: pipeline, record: deal, set: { name: 'Northwind renewal' } }))
    await expect(pending(pipeline)).resolves.toStrictEqual({ ...NONE, changed: [{ kind: 'deal', count: 1 }] })
  })
  it('T-U-139 the user’s changes since the controlling agent last read the history, counted by record kind', async () => {
    const { workspace, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'The agent’s own note')
    await expect(pending(board)).resolves.toBeUndefined()
    await addNote(workspace, board, 'Twelve percent uplift', {}, PANEL)
    await addNote(workspace, board, 'March 1 notice deadline', {}, PANEL)
    await addGroup(workspace, board, 'Pricing', PANEL)
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 2 }, { kind: 'group', count: 1 }] })
    // The agent reads the history: nothing is pending any more, and later changes are.
    done(await workspace.items.run(AGENT, 'history', { item: board }))
    await expect(pending(board)).resolves.toBeUndefined()
    await addNote(workspace, board, 'Ask about multi-year pricing', {}, USER)
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
  })

  it('T-U-139 each record counts once: added then changed is added, added then removed is nothing, changed then removed is removed', async () => {
    const { workspace, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    const old = await addNote(workspace, board, 'Old note')
    const kept = await addNote(workspace, board, 'Kept note')
    const added = await addNote(workspace, board, 'New note', {}, PANEL)
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: added, set: { color: 'pink' } }))
    const gone = await addNote(workspace, board, 'A slip', {}, PANEL)
    done(await workspace.items.run(PANEL, 'remove', { item: board, record: gone }))
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: old, set: { color: 'blue' } }))
    done(await workspace.items.run(PANEL, 'remove', { item: board, record: old }))
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: kept, set: { x: 40, y: 80 } }))
    done(await workspace.items.run(PANEL, 'edit', { item: board, record: kept, set: { x: 60 } }))
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }], changed: [{ kind: 'note', count: 1 }], removed: [{ kind: 'note', count: 1 }] })
  })

  it('T-U-139 a rename is a change to the item; making, archiving and keeping it in a folder are not', async () => {
    const { workspace, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    done(await workspace.items.run(USER, 'set', { item: board, name: 'Vendor renewal 2027' }))
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, item: true })
    done(await workspace.items.run(AGENT, 'history', { item: board }))
    expect(done(await workspace.items.keepInWorkspace(board, 'docs/renewal'))).toMatchObject({ ok: true })
    await expect(pending(board)).resolves.toBeUndefined()
    // An item the user made and then gave an agent control of: making it is not a change to hand back.
    const mine = await newBoard(workspace, 'Mine', USER)
    await workspace.items.grantControl(mine, AGENT.id)
    await expect(pending(mine)).resolves.toBeUndefined()
    // An archived item shows no strip, whatever is pending in it.
    await addNote(workspace, board, 'One more', {}, PANEL)
    done(await workspace.items.run(USER, 'archive', { item: board }))
    await expect(pending(board)).resolves.toBeUndefined()
    done(await workspace.items.run(USER, 'restore', { item: board }))
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
  })

  it('T-U-139 a change made through another extension names it, and one record put in another stage reads as moved', async () => {
    const { workspace, pending } = await workspaceWithAgents([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)])
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' })).item.id as string
    const proposal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'stage', set: { name: 'Proposal' } })).record.id as string
    const won = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'stage', set: { name: 'Closed won' } })).record.id as string
    const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind renewal', value: 1000, stage: proposal } })).record.id as string
    done(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { stage: won } }))
    await expect(pending(pipeline)).resolves.toStrictEqual({ ...NONE, changed: [{ kind: 'deal', count: 1 }], moved: { record: 'Northwind renewal', to: 'Closed won' }, through: 'dashboard-fixture' })
    // A second field of the same record: it was changed, not moved.
    done(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { value: 2000 } }))
    await expect(pending(pipeline)).resolves.toStrictEqual({ ...NONE, changed: [{ kind: 'deal', count: 1 }], through: 'dashboard-fixture' })
    // One change of the user's own beside them: no one extension they were all made through.
    done(await workspace.items.run({ kind: 'panel', extension: 'tracker-fixture' }, 'add', { item: pipeline, kind: 'stage', set: { name: 'Lost' } }))
    await expect(pending(pipeline)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'stage', count: 1 }], changed: [{ kind: 'deal', count: 1 }] })
  })

  it('T-U-138 none when no agent controls the item, when its agent’s chat has ended, for an agent’s or a file’s changes, and with no agents at all', async () => {
    const { workspace, state, pending } = await workspaceWithAgents()
    const mine = await newBoard(workspace, 'Mine', USER)
    await addNote(workspace, mine, 'Nobody is watching', {}, PANEL)
    await expect(pending(mine)).resolves.toBeUndefined()
    // Allow is not a logged change; the notes from before it are what the agent has not seen.
    await workspace.items.grantControl(mine, AGENT.id)
    await expect(pending(mine)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
    state.ended.add(AGENT.id)
    await expect(pending(mine)).resolves.toBeUndefined()
    state.ended.clear()
    // Another agent's changes, and reading by an agent that does not control it, change nothing.
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'From the agent')
    await expect(pending(board)).resolves.toBeUndefined()
    await addNote(workspace, board, 'From the user', {}, PANEL)
    done(await workspace.items.run(OTHER_AGENT, 'history', { item: board }))
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
    // A later page, or one record's history, shows the agent nothing new.
    done(await workspace.items.run(AGENT, 'history', { item: board, record: 'note_000000' }))
    done(await workspace.items.run(AGENT, 'history', { item: board, cursor: 'h_1' }))
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })

    const plain = await openWorkspace()
    const other = await newBoard(plain)
    await addNote(plain, other, 'No agents here', {}, PANEL)
    expect((await plain.items.view(other))?.pending).toBeUndefined()
  })

  it('T-U-138 a single kind with no records never has pending changes (REQ-055.4)', async () => {
    const { workspace, pending } = await workspaceWithAgents([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)])
    const dashboard = (await workspace.items.listViews('dashboard-fixture'))[0]!.id
    await workspace.items.grantControl(dashboard, AGENT.id)
    done(await workspace.items.run(USER, 'set', { item: dashboard, description: 'The numbers I watch' }))
    await expect(pending(dashboard)).resolves.toBeUndefined()
    await expect(workspace.items.releaseChanges(dashboard)).resolves.toMatchObject({ ok: false, code: 'no-changes' })
  })

  it('T-U-139 the strip is told to read again when the user changes the item, and when the agent looks', async () => {
    const { workspace } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    const events: string[] = []
    workspace.items.subscribeItems(event => { if (event.itemId === board) events.push(event.kind) })
    await addNote(workspace, board, 'From the agent')
    expect(events).toStrictEqual([])
    await addNote(workspace, board, 'From the user', {}, PANEL)
    expect(events).toStrictEqual(['pending'])
    done(await workspace.items.run(AGENT, 'history', { item: board }))
    expect(events).toStrictEqual(['pending', 'pending'])
    // Reading again shows nothing new.
    done(await workspace.items.run(AGENT, 'history', { item: board }))
    expect(events).toStrictEqual(['pending', 'pending'])
  })
})

describe('Release → Send (REQ-055.2, .3)', () => {
  it('T-U-139 the brief is review-released with the item, the counts by kind, the cursor, the note and next: data_history, hidden from the chat', async () => {
    const { workspace, briefs, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    done(await workspace.items.run(AGENT, 'history', { item: board }))
    const looked = JSON.parse(await workspace.read('.cooperate', 'extensions', 'registry.json'))[board].agentLooked as string
    await addNote(workspace, board, 'Twelve percent uplift', {}, PANEL)
    await addNote(workspace, board, 'March 1 notice deadline', {}, PANEL)
    await addGroup(workspace, board, 'Pricing', PANEL)
    await expect(workspace.items.releaseChanges(board, '  The two new ones came out of\ntoday’s call with Northwind.  ')).resolves.toStrictEqual({ ok: true })
    expect(briefs).toHaveLength(1)
    expect(briefs[0]!.to).toBe(AGENT.id)
    const lines = briefs[0]!.text.split('\n')
    expect(isReleaseBrief(briefs[0]!.text)).toBe(true)
    expect(lines[0]).toBe(`<cate-release-brief kind="item" id="${board}"/>`)
    expect(lines[1]).toBe('review-released')
    expect(lines[2]).toBe(`item:    ${board}  (Vendor renewal)`)
    expect(lines[3]).toBe('by:      the user')
    expect(lines[4]).toMatch(/^at: {6}\d{4}-\d\d-\d\dT[\d:.]+Z$/)
    expect(lines[5]).toBe('changes: 2 note added, 1 group added')
    expect(lines[6]).toBe(`cursor:  ${looked}   (this release's start — you may have read further)`)
    expect(lines[7]).toBe('note:    The two new ones came out of today’s call with Northwind.')
    expect(lines[8]).toBe(`next:    data_history({ item: "${board}", since: "${looked}" })`)
    expect(lines).toHaveLength(9)
    // What `next` names returns exactly the changes that were released.
    const read = done(await workspace.items.run(AGENT, 'history', { item: board, since: looked }))
    expect(read.entries.map((entry: { by: { kind: string } }) => entry.by.kind)).toStrictEqual(['user', 'user', 'user'])
    // Sent: nothing is pending, and a second Send has nothing to send.
    await expect(pending(board)).resolves.toBeUndefined()
    await expect(workspace.items.releaseChanges(board)).resolves.toMatchObject({ ok: false, code: 'no-changes' })
    expect(briefs).toHaveLength(1)
  })

  it('T-U-139 an agent that never looked is pointed at just before the first of the user’s changes; with no note there is no note line', async () => {
    const { workspace, briefs } = await workspaceWithAgents([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)])
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' })).item.id as string
    const deal = done(await workspace.items.run(AGENT, 'add', { item: pipeline, kind: 'deal', set: { name: 'Northwind renewal', value: 1000 } })).record.id as string
    done(await workspace.items.run(DASHBOARD, 'edit', { item: pipeline, record: deal, set: { value: 2000 } }))
    await expect(workspace.items.releaseChanges(pipeline, '   ')).resolves.toStrictEqual({ ok: true })
    const text = briefs[0]!.text
    expect(text).toContain('\nby:      the user, through Dashboard Fixture\n')
    expect(text).toContain('\nchanges: 1 deal changed\n')
    expect(text).not.toContain('\nnote:')
    const since = /since: "([^"]+)" \}\)$/.exec(text)![1]!
    const read = done(await workspace.items.run(AGENT, 'history', { item: pipeline, since }))
    expect(read.entries).toHaveLength(1)
    expect(read.entries[0]).toMatchObject({ by: { kind: 'user', through: 'dashboard-fixture' }, changes: [{ action: 'edit', record: deal, fields: ['value'] }] })
  })

  it('T-U-139 with several agents in control, the brief goes to the one that changed the item last (REQ-055.3)', async () => {
    const { workspace, briefs, state } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    await workspace.items.grantControl(board, OTHER_AGENT.id)
    await addNote(workspace, board, 'From the first agent')
    await addNote(workspace, board, 'From the second agent', {}, OTHER_AGENT)
    await addNote(workspace, board, 'From the user', {}, PANEL)
    await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
    expect(briefs.map(brief => brief.to)).toStrictEqual([OTHER_AGENT.id])
    await addNote(workspace, board, 'From the first agent again')
    await addNote(workspace, board, 'From the user again', {}, PANEL)
    await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
    expect(briefs.map(brief => brief.to)).toStrictEqual([OTHER_AGENT.id, AGENT.id])
    // The one that changed it last has ended: the other controller gets it.
    state.ended.add(AGENT.id)
    await addNote(workspace, board, 'A third from the user', {}, PANEL)
    await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
    expect(briefs.map(brief => brief.to)).toStrictEqual([OTHER_AGENT.id, AGENT.id, OTHER_AGENT.id])
  })

  it('T-U-139 releaseRecipient picks the last to change it, and the last given control when none changed it', () => {
    const entry = (at: string, id: string) => ({ at, by: { kind: 'agent' as const, id, name: id }, changes: [{ action: 'add' as const, record: 'note_000001', kind: 'note' }] })
    expect(releaseRecipient([entry('2026-11-12T10:00:00.000Z', 'a'), entry('2026-11-12T11:00:00.000Z', 'b'), entry('2026-11-12T12:00:00.000Z', 'gone')], ['a', 'b'])).toBe('b')
    expect(releaseRecipient([{ at: '2026-11-12T10:00:00.000Z', by: { kind: 'user' }, changes: [] }], ['a', 'b'])).toBe('b')
    expect(releaseRecipient([], [])).toBeNull()
  })

  it('T-U-139 a brief that does not arrive leaves the changes pending, and says why', async () => {
    const { workspace, briefs, state, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'From the user', {}, PANEL)
    const before = await pending(board)
    state.closed.add(AGENT.id)
    await expect(workspace.items.releaseChanges(board)).resolves.toMatchObject({ ok: false, code: 'no-chat' })
    state.closed.clear(); state.failing = true
    await expect(workspace.items.releaseChanges(board)).resolves.toMatchObject({ ok: false, code: 'delivery-failed', message: 'the chat went away' })
    state.failing = false; state.ended.add(AGENT.id)
    await expect(workspace.items.releaseChanges(board)).resolves.toMatchObject({ ok: false, code: 'no-changes' })
    state.ended.clear()
    expect(briefs).toHaveLength(0)
    await expect(pending(board)).resolves.toStrictEqual(before)
    await expect(workspace.items.releaseChanges('itm_000000')).resolves.toMatchObject({ ok: false, code: 'no-changes' })
    await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
    expect(briefs).toHaveLength(1)
  })

  it('T-U-139 two Sends at once make one brief, and a change made while it is on its way stays pending', async () => {
    const { workspace, briefs, state, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'From the user', {}, PANEL)
    // The agent it wakes starts working at once: the item is not held while the brief is on its way.
    state.onWake = async () => { await addNote(workspace, board, 'Added while sending', {}, PANEL) }
    const [first, second] = await Promise.all([workspace.items.releaseChanges(board), workspace.items.releaseChanges(board)])
    expect([first, second]).toStrictEqual([{ ok: true }, { ok: true }])
    expect(briefs).toHaveLength(1)
    await expect(pending(board)).resolves.toStrictEqual({ ...NONE, added: [{ kind: 'note', count: 1 }] })
  })

  it('T-U-139 the last look survives a restart', async () => {
    const { workspace, pending } = await workspaceWithAgents()
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'From the user', {}, PANEL)
    await expect(workspace.items.releaseChanges(board)).resolves.toStrictEqual({ ok: true })
    await workspace.reopen()
    expect((await workspace.items.view(board))?.pending).toBeUndefined()
    await expect(pending(board)).resolves.toBeUndefined()
  })

  it('T-U-139 composeItemBrief words every kind of change, and keeps a note on one line', () => {
    const brief = composeItemBrief({
      item: { id: 'itm_1a2b3c', name: 'Vendor renewal' }, at: '2026-11-12T15:42:10.000Z', cursor: '2026-11-12T15:00:00.000Z', note: 'first\r\nsecond',
      summary: { added: [{ kind: 'note', count: 2 }], changed: [{ kind: 'note', count: 1 }], removed: [{ kind: 'group', count: 3 }], item: true },
    })
    expect(brief.split('\n')).toStrictEqual([
      'review-released',
      'item:    itm_1a2b3c  (Vendor renewal)',
      'by:      the user',
      'at:      2026-11-12T15:42:10.000Z',
      'changes: 2 note added, 1 note changed, 3 group removed, the item itself changed',
      'cursor:  2026-11-12T15:00:00.000Z   (this release\'s start — you may have read further)',
      'note:    first second',
      'next:    data_history({ item: "itm_1a2b3c", since: "2026-11-12T15:00:00.000Z" })',
    ])
  })
})
