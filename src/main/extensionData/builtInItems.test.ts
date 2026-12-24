import { describe, expect, it } from 'vitest'
import type { BoardConfig } from '../../shared/boards'
import type { MapConfig } from '../../shared/maps'
import type { ArtifactSummary } from '../../shared/artifacts'
import { builtInItems, type BuiltInSources } from './builtInItems'
import type { DataCaller } from './types'

const AGENT = { kind: 'agent', id: 'agent:vendor-renewal-prep', name: 'Vendor renewal prep' } as const satisfies DataCaller
const ROOT = '/work/acme'

const board = (overrides: Partial<BoardConfig> = {}): BoardConfig => ({
  id: 'brd_19ac03', name: 'Website relaunch', slug: 'website-relaunch', owner: 'agent:someone-else', created_by: 'agent:someone-else',
  created_at: '2026-11-01T09:00:00.000Z', updated_at: '2026-11-02T09:00:00.000Z', archived_at: null, visibility: 'workspace', participants: [],
  stalled_after_minutes: 5, long_running_after_minutes: 60, columns: [], ...overrides,
})
const map = (overrides: Partial<MapConfig> = {}): MapConfig => ({
  id: 'map_4be210', name: 'Pricing research', slug: 'pricing-research', owner: 'agent:someone-else', created_by: 'agent:someone-else',
  created_at: '2026-11-01T09:00:00.000Z', updated_at: '2026-11-03T09:00:00.000Z', archived_at: null, visibility: 'workspace', participants: [], ...overrides,
})
const artifact = (overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id: 'art_77de10', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', file: '.cooperate/artifacts/vendor-comparison/index.html', kind: 'html',
  creatorChat: AGENT.id, createdAt: '2026-11-04T09:00:00.000Z', updatedAt: '2026-11-05T09:00:00.000Z', ready: true, open: false, kept: false, ...overrides,
} as ArtifactSummary)
const part = (updated_at: string, archived_at: string | null = null) => ({ updated_at, archived_at })

function sources(overrides: Partial<BuiltInSources> = {}): BuiltInSources & { warnings: string[] } {
  const warnings: string[] = []
  return {
    warnings,
    workspaceRoot: () => ROOT,
    boards: async () => [{ folder: `${ROOT}/.cooperate/boards/website-relaunch`, storedIn: 'scratch', board: board(), cards: [part('2026-11-06T09:00:00.000Z'), part('2026-11-02T10:00:00.000Z'), part('2026-11-07T09:00:00.000Z', '2026-11-07T09:00:00.000Z')] }],
    maps: async () => [{ folder: `${ROOT}/research/pricing`, storedIn: 'project-tree', map: map(), nodes: [part('2026-11-03T08:00:00.000Z')] }],
    artifacts: async () => [artifact()],
    isOpen: (kind, id) => kind === 'board' && id === 'brd_19ac03',
    warn: message => { warnings.push(message) },
    ...overrides,
  }
}

describe('boards, maps and artifacts for data list (REQ-037.3)', () => {
  it('T-U-101 each board, map and artifact is one row: where it is saved, whether it is open, and its newest change', async () => {
    await expect(builtInItems(AGENT, sources())).resolves.toStrictEqual([
      { id: 'brd_19ac03', name: 'Website relaunch', kind: 'board', savedIn: 'workspace', path: '.cooperate/boards/website-relaunch', open: true, archived: false, inControl: false,
        updated: '2026-11-07T09:00:00.000Z', holds: '2 cards' },
      { id: 'map_4be210', name: 'Pricing research', kind: 'map', savedIn: 'folder', path: 'research/pricing', open: false, archived: false, inControl: false,
        updated: '2026-11-03T09:00:00.000Z', holds: '1 node' },
      { id: 'art_77de10', name: 'Vendor comparison', kind: 'artifact', savedIn: 'workspace', path: '.cooperate/artifacts/vendor-comparison', open: false, archived: false, inControl: true,
        updated: '2026-11-05T09:00:00.000Z' },
    ])
  })

  it('T-U-101 an agent controls a board or map it owns or takes part in, and any artifact; the user controls all', async () => {
    const given = sources({
      boards: async () => [
        { folder: `${ROOT}/a`, storedIn: 'scratch', board: board({ id: 'brd_000001', owner: AGENT.id }), cards: [] },
        { folder: `${ROOT}/b`, storedIn: 'scratch', board: board({ id: 'brd_000002', participants: [AGENT.id] }), cards: [] },
        { folder: `${ROOT}/c`, storedIn: 'scratch', board: board({ id: 'brd_000003', archived_at: '2026-11-08T09:00:00.000Z' }), cards: [] },
      ],
      artifacts: async () => [artifact({ creatorChat: 'agent:someone-else', kept: true, folder: 'artifacts/vendor-comparison' })],
    })
    const forAgent = await builtInItems(AGENT, given)
    expect(forAgent.map(item => [item.id, item.inControl, item.archived])).toStrictEqual([['brd_000001', true, false], ['brd_000002', true, false], ['brd_000003', false, true], ['map_4be210', false, false], ['art_77de10', true, false]])
    expect(forAgent.at(-1)).toMatchObject({ savedIn: 'folder', path: 'artifacts/vendor-comparison' })
    expect((await builtInItems({ kind: 'user' }, given)).every(item => item.inControl)).toBe(true)
  })

  it('T-U-101 a private board or map the agent cannot read is found by id and name, without its folder, what it holds, or when its contents last changed', async () => {
    const given = sources({
      boards: async () => [{ folder: `${ROOT}/.cooperate/boards/private`, storedIn: 'scratch', board: board({ visibility: 'private' }), cards: [part('2026-11-06T09:00:00.000Z')] }],
      maps: async () => [
        { folder: `${ROOT}/.cooperate/maps/own`, storedIn: 'scratch', map: map({ visibility: 'private', created_by: AGENT.id }), nodes: [] },
        { folder: `${ROOT}/.cooperate/maps/private`, storedIn: 'scratch', map: map({ id: 'map_000002', name: 'Salaries', visibility: 'private' }), nodes: [part('2026-11-09T09:00:00.000Z'), part('2026-11-10T09:00:00.000Z', '2026-11-10T09:00:00.000Z')] },
      ],
      artifacts: async () => [],
    })
    const [privateBoard, ownMap, privateMap] = await builtInItems(AGENT, given)
    // `updated` is the board's own time (2 Nov), not its newest card's (6 Nov).
    expect(privateBoard).toStrictEqual({ id: 'brd_19ac03', name: 'Website relaunch', kind: 'board', savedIn: 'workspace', open: true, archived: false, inControl: false, updated: '2026-11-02T09:00:00.000Z' })
    expect(ownMap).toMatchObject({ id: 'map_4be210', path: '.cooperate/maps/own', holds: '0 nodes' })
    // The same for a map: its own time (3 Nov), not its newest node's (10 Nov).
    expect(privateMap).toStrictEqual({ id: 'map_000002', name: 'Salaries', kind: 'map', savedIn: 'workspace', open: false, archived: false, inControl: false, updated: '2026-11-03T09:00:00.000Z' })
    // The user reads every one, and sees the newest change in each.
    const forUser = await builtInItems({ kind: 'user' }, given)
    expect(forUser[0]).toMatchObject({ path: '.cooperate/boards/private', holds: '1 card', updated: '2026-11-06T09:00:00.000Z' })
    expect(forUser[2]).toMatchObject({ path: '.cooperate/maps/private', holds: '1 node', updated: '2026-11-10T09:00:00.000Z' })
  })

  it('T-U-101 an agent that reads a private board or map (a member, its owner or its maker) sees its newest change', async () => {
    const cards = [part('2026-11-06T09:00:00.000Z')]
    const asRead = async (overrides: Partial<BoardConfig>) => (await builtInItems(AGENT, sources({
      boards: async () => [{ folder: `${ROOT}/.cooperate/boards/private`, storedIn: 'scratch', board: board({ visibility: 'private', ...overrides }), cards }], maps: async () => [], artifacts: async () => [],
    })))[0]
    for (const overrides of [{ participants: [AGENT.id] }, { owner: AGENT.id }, { created_by: AGENT.id }]) {
      await expect(asRead(overrides)).resolves.toMatchObject({ path: '.cooperate/boards/private', holds: '1 card', updated: '2026-11-06T09:00:00.000Z' })
    }
    // Another agent's membership gives this one nothing.
    await expect(asRead({ participants: ['agent:someone-else'] })).resolves.toMatchObject({ updated: '2026-11-02T09:00:00.000Z' })
    await expect(asRead({ participants: ['agent:someone-else'] })).resolves.not.toHaveProperty('path')
  })

  it('T-U-101 a remote workspace has none, and a registry that fails to load leaves the others listed', async () => {
    await expect(builtInItems(AGENT, sources({ workspaceRoot: () => undefined }))).resolves.toStrictEqual([])
    const broken = sources({ boards: async () => { throw new Error('registry unreadable') }, artifacts: async () => { throw new Error('local workspaces only') } })
    expect((await builtInItems(AGENT, broken)).map(item => item.id)).toStrictEqual(['map_4be210'])
    expect(broken.warnings).toHaveLength(2)
  })
})
