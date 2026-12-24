// Test Plan: context-service §4.1.4, context-service §4.1.11
import { describe, expect, it, vi } from 'vitest'

// The store graph these contributors read reaches the terminal registry, whose
// xterm WebGL addon needs a browser global; the contributor logic under test
// never touches it.
vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { getEntry: () => undefined } }))
import type { MapNodeView, MapSnapshot } from '../../../shared/maps'
import { contributeMap } from './map'

function node(id: string, title: string, parent: string | null, extra: Partial<MapNodeView> = {}): MapNodeView {
  return {
    id, title, parent, order: id, created_at: '', updated_at: '', archived_at: null, links: [], description: `${title} body`,
    comments: [], filename: `${id}.md`, related: [], ...extra,
  } as MapNodeView
}

const snapshot: MapSnapshot = {
  map: { id: 'm-1', name: 'Roadmap' } as MapSnapshot['map'],
  nodes: [
    node('n-root', 'Root', null),
    node('n-mid', 'Middle', 'n-root'),
    node('n-leaf', 'Leaf', 'n-mid', {
      description: 'Leaf body text',
      related: [{ id: 'n-other', title: 'Other', path: 'Root › Other', note: 'because' }, { id: 'n-plain', title: 'Plain', path: 'Root › Plain' }],
    }),
    node('n-other', 'Other', 'n-root'),
    node('n-plain', 'Plain', 'n-root'),
  ],
  actorCount: 1,
  history: [],
}

describe('map contributor', () => {
  it('T-U-011 relations.related is built from MapNodeView.related with title labels and note or null', () => {
    const contribution = contributeMap(snapshot, 'm-1', 'Roadmap', 'n-leaf')
    expect(contribution.levels.at(-1)!.relations).toEqual({
      related: [{ id: 'n-other', label: 'Other', note: 'because' }, { id: 'n-plain', label: 'Plain', note: null }],
    })
  })

  it('T-U-024 ancestor chain root-first with titles only; leaf body from description; no selection → map', () => {
    const selected = contributeMap(snapshot, 'm-1', 'Roadmap', 'n-leaf')
    expect(selected.levels).toEqual([
      { kind: 'map', id: 'm-1', label: 'Roadmap' },
      { kind: 'node', id: 'n-root', label: 'Root' },
      { kind: 'node', id: 'n-mid', label: 'Middle' },
      {
        kind: 'node', id: 'n-leaf', label: 'Leaf', detail: { truncated: false, body: 'Leaf body text' },
        relations: { related: [{ id: 'n-other', label: 'Other', note: 'because' }, { id: 'n-plain', label: 'Plain', note: null }] },
      },
    ])
    for (const ancestor of selected.levels.slice(0, -1)) expect('detail' in ancestor).toBe(false)
    expect(contributeMap(snapshot, 'm-1', 'Roadmap', null).levels).toEqual([{ kind: 'map', id: 'm-1', label: 'Roadmap', detail: { truncated: false } }])
    expect(contributeMap(snapshot, 'm-1', 'Roadmap', 'n-gone').levels.map((level) => level.kind)).toEqual(['map'])
    expect(contributeMap(undefined, 'm-2', 'Loading', 'n-leaf').levels).toEqual([{ kind: 'map', id: 'm-2', label: 'Loading', detail: { truncated: false } }])
  })

  it('Smart Agent Replies: selected text is kept on the node', () => {
    const leaf = contributeMap(snapshot, 'm-1', 'Roadmap', 'n-leaf', 'Leaf body').levels.at(-1)!
    expect(leaf.detail).toEqual({ truncated: false, body: 'Leaf body text', text: 'Leaf body' })
  })
})
