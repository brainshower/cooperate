import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { AGENT, USER, addNote, closeWorkspaces, done, newBoard, openWorkspace } from './testWorkspace'

afterEach(closeWorkspaces)

const REGISTRY = '.cooperate/extensions/registry.json'

describe('updatedAt in the item registry (REQ-033.5)', () => {
  it('T-U-153: every applied change set stamps the item\'s updatedAt, and refused ones don\'t', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const updatedAt = async (): Promise<string> => JSON.parse(await workspace.read(REGISTRY))[board].updatedAt
    let last = await updatedAt()
    const steps: Array<() => Promise<unknown>> = [
      () => addNote(workspace, board, 'One'),
      () => workspace.items.run(USER, 'set', { item: board, description: 'Changed' }),
      () => workspace.items.run(AGENT, 'apply', { item: board, ops: [{ op: 'add', kind: 'group', set: { name: 'Pricing' } }] }),
      () => workspace.items.run(AGENT, 'archive', { item: board }),
      () => workspace.items.run(AGENT, 'restore', { item: board }),
    ]
    for (const step of steps) {
      await step()
      const next = await updatedAt()
      expect(next > last).toBe(true)
      last = next
    }
    expect(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { color: 'purple', x: 1, y: 1 }, body: 'No' })).toMatchObject({ code: 'field-invalid' })
    expect(await updatedAt()).toBe(last)
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).updated).toBe(last)
    // The newest change is listed first.
    const other = await newBoard(workspace, 'Q1 planning')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items.map((item: { id: string }) => item.id)).toStrictEqual([other, board])
    await addNote(workspace, board, 'Two')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items.map((item: { id: string }) => item.id)).toStrictEqual([board, other])
  })

  it('T-U-153: an item registered from disk takes updatedAt from its newest log entry, or from created when it has no log', async () => {
    const workspace = await openWorkspace(undefined, { load: false })
    const base = workspace.path('.cooperate/extensions/notes-fixture')
    const item = (id: string, created: string) => stringify({ id, extension: 'notes-fixture', kind: 'board', name: id, description: '', settings: {}, formatVersion: 1, created, archivedAt: null, controllers: [] })
    await fsp.mkdir(`${base}/with-log/.history`, { recursive: true })
    await fsp.writeFile(`${base}/with-log/item.yaml`, item('itm_aaaaaa', '2026-11-01T08:00:00.000Z'))
    await fsp.writeFile(`${base}/with-log/.history/2026-11-10.jsonl`, [
      JSON.stringify({ at: '2026-11-10T09:12:00.000Z', by: { kind: 'user' }, changes: [{ action: 'new' }] }),
      JSON.stringify({ at: '2026-11-10T17:45:00.000Z', by: { kind: 'user' }, changes: [{ action: 'set', fields: ['name'] }] }),
    ].join('\n') + '\n')
    await fsp.writeFile(`${base}/with-log/.history/2026-11-09.jsonl`, `${JSON.stringify({ at: '2026-11-09T10:00:00.000Z', by: { kind: 'user' }, changes: [{ action: 'new' }] })}\n`)
    await fsp.mkdir(`${base}/no-log`, { recursive: true })
    await fsp.writeFile(`${base}/no-log/item.yaml`, item('itm_bbbbbb', '2026-11-02T08:00:00.000Z'))
    await workspace.items.load()
    const registry = JSON.parse(await workspace.read(REGISTRY))
    expect(registry.itm_aaaaaa.updatedAt).toBe('2026-11-10T17:45:00.000Z')
    expect(registry.itm_bbbbbb.updatedAt).toBe('2026-11-02T08:00:00.000Z')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items.map((entry: { id: string }) => entry.id)).toStrictEqual(['itm_aaaaaa', 'itm_bbbbbb'])
  })
})
