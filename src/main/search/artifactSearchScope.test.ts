// What the main process hands the search runtime about artifacts, and what it
// lets back out (Artifacts REQ-027).
import { describe, expect, it, vi } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('../logger', () => ({ default: { warn } }))
// A workspace here: a joined one's artifacts come from its server (joinedSearch.ts).
vi.mock('../serve/joinedSearch', () => ({ joinedSearchScope: () => null }))

import { artifactSearchScope, stripArtifactHits } from './artifactSearchScope'
import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'

const stats = { indexed: 1, total: 1, failed: 0, failures: [] }
const record = (label: string, path: string) => ({ label, path, kind: 'jsx' as const, creatorChat: null, createdAt: 'a', updatedAt: 'a', readyHash: null, readyAt: null, size: null })

describe('the artifacts a search is given', () => {
  it('T-I-011 every artifact goes in with its id, label and folder, scratch or kept', async () => {
    const records = { art_1a2b3c: record('Vendor comparison', '.cooperate/artifacts/vendor-comparison'), art_4d5e6f: record('Launch checklist', 'artifacts/launch-checklist') }
    const scope = await artifactSearchScope('ws', async () => ({ ids: () => Object.keys(records), get: (id: string) => records[id as keyof typeof records] }))
    expect(scope).toStrictEqual([
      { id: 'art_1a2b3c', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison' },
      { id: 'art_4d5e6f', label: 'Launch checklist', folder: 'artifacts/launch-checklist' },
    ])
  })

  it('T-I-011 a workspace without artifacts gives none and the search goes on; an unexpected failure is logged', async () => {
    await expect(artifactSearchScope('ws', async () => { throw new Error('Artifacts are available in local workspaces only') })).resolves.toStrictEqual([])
    expect(warn).not.toHaveBeenCalled()
    await expect(artifactSearchScope('ws', async () => { throw new Error('disk on fire') })).resolves.toStrictEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('an artifact hit as callers get it', () => {
  it('T-I-011 carries the id and the label and no path, section or snippet; other hits are untouched', () => {
    const file = { path: '/ws/notes.md', section: 's1', sectionLabel: 'Notes', score: 0.4, snippet: 'vendor list', line: 3 }
    const chat = { path: '/ws/.cooperate/chats/c1', section: 'title', sectionLabel: 'Title', snippet: 'Vendor chat', chat: { id: 'c1', title: 'Vendor chat', part: 'title' as const } }
    const result: WorkspaceSearchResult = { stats, cursor: '20', kindCounts: { file: 1, board: 0, map: 0, chat: 1, artifact: 2 }, hits: [
      { path: '/ws/.cooperate/artifacts/art_1a2b3c', section: 'label', sectionLabel: 'x', score: 1, snippet: 'Vendor comparison', line: 1, artifact: { id: 'art_1a2b3c', label: 'Vendor comparison', folder: 'secret/folder' } as never },
      file, chat,
      { path: '/ws/.cooperate/artifacts/art_4d5e6f', section: '', sectionLabel: '', snippet: '', artifact: { id: 'art_4d5e6f', label: 'Launch checklist' } },
    ] }
    const stripped = stripArtifactHits(result)
    expect(stripped.hits).toStrictEqual([
      { path: '', section: '', sectionLabel: '', score: 1, snippet: '', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } },
      file, chat,
      { path: '', section: '', sectionLabel: '', snippet: '', artifact: { id: 'art_4d5e6f', label: 'Launch checklist' } },
    ])
    expect(JSON.stringify(stripped.hits.filter(hit => hit.artifact))).not.toMatch(/ws|secret|\.cooperate/)
    expect(stripped).toMatchObject({ stats, cursor: '20', kindCounts: result.kindCounts })
  })
})
