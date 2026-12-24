// @vitest-environment jsdom
// Each viewer's changes outside the viewer (Artifacts REQ-030, T-U-061): held
// while the viewer is away, carried to another window with their panel,
// released when the panel leaves, and dropped when the agent replaces the
// version they were made on.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactViewResult } from '../../shared/artifacts'
import { setUnsentViewer, useUnsentChanges } from './unsentChanges'
import {
  changesToTransfer, dropReplacedHeldChanges, holdViewerChanges, receiveViewerChanges, releaseViewerChanges,
  setViewerChanges, updateViewerChanges, useViewerChanges, viewerChanges,
} from './viewerChanges'
import { changesDiscarded } from '../../shared/artifactDelta'

const changed = { baseline: { done: [] as number[] }, current: { done: [1] } }
const unchanged = { baseline: { done: [] as number[] }, current: { done: [] as number[] } }
const unsent = (panelId: string) => ({ panelId, label: `Artifact ${panelId}`, send: async () => null, discard: () => undefined })
const view = (hash: string | null): ArtifactViewResult => ({ ok: true, artifact: {
  id: 'art_1', label: 'Checklist', kind: 'jsx', folder: '.cooperate/artifacts/checklist', filePath: '/ws/.cooperate/artifacts/checklist/artifact.jsx',
  creatorChat: null, kept: false, size: null, ready: hash ? { text: 'x', hash, at: '2026-11-12T10:00:00Z' } : null } })
const artifactView = vi.fn(async (_request: { workspaceId: string; artifactId: string }): Promise<ArtifactViewResult> => view('h1'))
const unsentState = vi.fn()

/** A viewer that went away with unsent changes, as its unmount leaves it. */
function away(panelId: string, artifactId = 'art_1', hash = 'h1', workspaceId = 'ws') {
  setViewerChanges(panelId, { hash, state: changed })
  setUnsentViewer(panelId, unsent(panelId))
  expect(holdViewerChanges(panelId, { workspaceId, id: artifactId })).toBe(true)
}

beforeEach(() => {
  useViewerChanges.setState({ panels: {} })
  useUnsentChanges.setState({ viewers: {}, prompt: null })
  artifactView.mockReset(); artifactView.mockResolvedValue(view('h1')); unsentState.mockClear()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { artifactView, artifactUnsentState: unsentState }
})

describe('T-U-061 holding changes for a viewer that is away', () => {
  it('keeps unsent changes with the artifact they belong to, and forgets a viewer without any', () => {
    away('p1')
    expect(viewerChanges('p1')).toStrictEqual({ hash: 'h1', state: changed, restore: true, artifact: { workspaceId: 'ws', id: 'art_1' } })
    setViewerChanges('p2', { hash: 'h1', state: unchanged })
    expect(holdViewerChanges('p2', { workspaceId: 'ws', id: 'art_1' })).toBe(false)
    expect(viewerChanges('p2')).toBeUndefined()
    expect(holdViewerChanges('never-seen')).toBe(false)
  })

  it('an update to a held entry keeps what it was held with', () => {
    away('p1')
    updateViewerChanges('p1', changesDiscarded)
    expect(viewerChanges('p1')).toMatchObject({ hash: 'h1', restore: true, artifact: { workspaceId: 'ws', id: 'art_1' }, state: unchanged })
  })
})

describe('T-U-061 a panel that leaves the window', () => {
  it('release forgets its changes and stops asking about it, and tells main', () => {
    away('p1'); away('p2')
    unsentState.mockClear()
    releaseViewerChanges('p1')
    expect(viewerChanges('p1')).toBeUndefined()
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['p2'])
    expect(unsentState).toHaveBeenLastCalledWith(['Artifact p2'])
    expect(viewerChanges('p2')).toBeDefined()
  })

  it('release of a panel with nothing held changes nothing and reports nothing', () => {
    away('p2')
    unsentState.mockClear()
    const before = useViewerChanges.getState().panels
    releaseViewerChanges('terminal-1')
    expect(useViewerChanges.getState().panels).toBe(before)
    expect(unsentState).not.toHaveBeenCalled()
  })

  it('changes go with the panel: only real changes of an artifact panel are carried, mounted or away', () => {
    setViewerChanges('mounted', { hash: 'h1', state: changed })
    away('held')
    setViewerChanges('same', { hash: 'h1', state: unchanged })
    setViewerChanges('no-data', { hash: 'h1', state: null })
    expect(changesToTransfer('mounted', 'art_1')).toStrictEqual({ artifactId: 'art_1', hash: 'h1', state: changed })
    expect(changesToTransfer('held', 'art_1')).toStrictEqual({ artifactId: 'art_1', hash: 'h1', state: changed })
    expect(changesToTransfer('same', 'art_1')).toBeUndefined()
    expect(changesToTransfer('no-data', 'art_1')).toBeUndefined()
    expect(changesToTransfer('unknown', 'art_1')).toBeUndefined()
    expect(changesToTransfer('mounted', undefined)).toBeUndefined()
  })

  it('the receiving window holds them as for a viewer that comes back; an empty hand-over is ignored', () => {
    receiveViewerChanges('p1', 'ws-detached', { artifactId: 'art_1', hash: 'h1', state: changed })
    expect(viewerChanges('p1')).toStrictEqual({ hash: 'h1', state: changed, restore: true, artifact: { workspaceId: 'ws-detached', id: 'art_1' } })
    receiveViewerChanges('p2', 'ws-detached', { artifactId: 'art_1', hash: 'h1', state: unchanged })
    expect(viewerChanges('p2')).toBeUndefined()
  })
})

describe('T-U-061 a version replaced while the viewer is away (REQ-030.3)', () => {
  it('drops the held changes and stops asking, without a question', async () => {
    away('p1')
    artifactView.mockResolvedValue(view('h2'))
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    expect(viewerChanges('p1')).toBeUndefined()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(useUnsentChanges.getState().prompt).toBeNull()
    expect(unsentState).toHaveBeenLastCalledWith([])
  })

  it('keeps them when the ready version is still the one they were made on (a rename, a size change)', async () => {
    away('p1')
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    expect(viewerChanges('p1')).toMatchObject({ hash: 'h1', restore: true })
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['p1'])
  })

  it('touches only held entries of that artifact in that workspace', async () => {
    away('p1'); away('other-artifact', 'art_2'); away('other-workspace', 'art_1', 'h1', 'ws-2')
    setViewerChanges('mounted', { hash: 'h1', state: changed })
    artifactView.mockResolvedValue(view('h2'))
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    expect(artifactView).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', artifactId: 'art_1' })
    expect(Object.keys(useViewerChanges.getState().panels).sort()).toStrictEqual(['mounted', 'other-artifact', 'other-workspace'])
  })

  it('an event for the whole workspace checks every held artifact once, and two viewers of one artifact both go', async () => {
    away('p1'); away('p1b'); away('p2', 'art_2', 'k1')
    artifactView.mockImplementation(async ({ artifactId }) => view(artifactId === 'art_1' ? 'h2' : 'k1'))
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: '' })
    expect(artifactView).toHaveBeenCalledTimes(2)
    expect(Object.keys(useViewerChanges.getState().panels)).toStrictEqual(['p2'])
  })

  it('does not ask main at all when nothing is held', async () => {
    setViewerChanges('mounted', { hash: 'h1', state: changed })
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    expect(artifactView).not.toHaveBeenCalled()
  })

  it('keeps them when the artifact has no ready version or the lookup fails', async () => {
    away('p1')
    artifactView.mockResolvedValue(view(null))
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    artifactView.mockRejectedValue(new Error('gone'))
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    expect(viewerChanges('p1')).toMatchObject({ hash: 'h1', restore: true })
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['p1'])
  })

  it('a viewer that came back while main was being asked keeps its entry', async () => {
    away('p1')
    let answer!: (value: ArtifactViewResult) => void
    artifactView.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const dropping = dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1' })
    // The viewer mounted again on the new version and took its own, fresh entry.
    setViewerChanges('p1', { hash: 'h2', state: null })
    answer(view('h2'))
    await dropping
    expect(viewerChanges('p1')).toStrictEqual({ hash: 'h2', state: null })
  })
})

describe('T-U-061 an artifact deleted while the viewer is away', () => {
  const notFound: ArtifactViewResult = { ok: false, code: 'not-found' }

  it('drops the held changes and stops asking, without a question and without asking main', async () => {
    away('p1'); away('p1b')
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1', removed: true })
    expect(useViewerChanges.getState().panels).toStrictEqual({})
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(useUnsentChanges.getState().prompt).toBeNull()
    expect(unsentState).toHaveBeenLastCalledWith([])
    expect(artifactView).not.toHaveBeenCalled()
  })

  it('touches only that artifact in that workspace, and no viewer that is showing', async () => {
    away('p1'); away('other-artifact', 'art_2'); away('other-workspace', 'art_1', 'h1', 'ws-2')
    setViewerChanges('mounted', { hash: 'h1', state: changed })
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1', removed: true })
    expect(Object.keys(useViewerChanges.getState().panels).sort()).toStrictEqual(['mounted', 'other-artifact', 'other-workspace'])
    expect(Object.keys(useUnsentChanges.getState().viewers).sort()).toStrictEqual(['other-artifact', 'other-workspace'])
  })

  it('an artifact found to be gone on a later change is dropped as well, whatever version it was on', async () => {
    away('p1'); away('p2', 'art_2', 'k1')
    artifactView.mockImplementation(async ({ artifactId }) => artifactId === 'art_1' ? notFound : view('k1'))
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: '' })
    expect(Object.keys(useViewerChanges.getState().panels)).toStrictEqual(['p2'])
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['p2'])
  })

  it('a deletion with nothing held changes nothing and reports nothing', async () => {
    setViewerChanges('mounted', { hash: 'h1', state: changed })
    const before = useViewerChanges.getState().panels
    unsentState.mockClear()
    await dropReplacedHeldChanges({ workspaceId: 'ws', id: 'art_1', removed: true })
    expect(useViewerChanges.getState().panels).toBe(before)
    expect(unsentState).not.toHaveBeenCalled()
  })
})
