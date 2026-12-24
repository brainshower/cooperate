// Artifacts REQ-008.4 / REQ-010.6: an open viewer is focused, not duplicated;
// otherwise one opens beside the caller.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  panels: {} as Record<string, { id: string; type: string; artifactId?: string }>,
  remote: [] as Array<{ panelId: string; workspaceId: string; type: string; artifactId?: string }>,
  createArtifact: vi.fn(() => 'new-viewer'),
  updatePanelTitle: vi.fn(),
  reveal: vi.fn(async () => true),
  active: null as string | null,
}))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', panels: h.panels }], createArtifact: h.createArtifact, updatePanelTitle: h.updatePanelTitle }) } }))
vi.mock('../stores/windowPanelStore', () => ({ useWindowPanelStore: { getState: () => ({ panels: h.remote }) } }))
vi.mock(import('../lib/workspace/panelReveal'), () => ({ revealPanel: h.reveal, resolvePanelLocation: (_ws: string, id: string) => (id.startsWith('orphan') ? null : { kind: 'canvas', canvasPanelId: 'c' }) }))
vi.mock(import('../lib/activePanel'), () => ({ getActivePanelId: () => h.active }))
vi.mock('../lib/workspace/besideOrigin', () => ({
  resolveOriginPanel: vi.fn(async (_ws: string, panelId?: string) => panelId),
  placementBesideOrigin: vi.fn((_ws: string, origin: string | undefined, _type: string, size?: unknown) => ({ beside: origin ?? null, size: size ?? null })),
}))

import { findArtifactPanel, openArtifact, openArtifactPanel } from './openArtifact'
import { useArtifactListStore } from './artifactList'

beforeEach(() => { h.active = null; h.panels = {}; h.remote = []; h.createArtifact.mockClear(); h.updatePanelTitle.mockClear(); useArtifactListStore.setState({ lists: {}, loaded: {}, labels: {} }); h.reveal.mockClear(); h.reveal.mockResolvedValue(true) })
const payload = { workspaceId: 'ws', artifactId: 'art_1a2b3c', size: null }

describe('opening a viewer', () => {
  it('reuses an existing viewer in the background without activating it', async () => {
    h.panels = { v1: { id: 'v1', type: 'artifact', artifactId: 'art_1a2b3c' } }
    await expect(openArtifactPanel(payload, true)).resolves.toBe('v1')
    expect(h.reveal).not.toHaveBeenCalled()
    expect(h.createArtifact).not.toHaveBeenCalled()
  })
  it('focuses an existing viewer instead of opening a second', async () => {
    h.panels = { v1: { id: 'v1', type: 'artifact', artifactId: 'art_1a2b3c' } }
    await expect(openArtifactPanel(payload)).resolves.toBe('v1')
    expect(h.reveal).toHaveBeenCalledWith('ws', 'v1')
    expect(h.createArtifact).not.toHaveBeenCalled()
  })

  it('prefers the viewer that is placed over a record left without a place', async () => {
    h.panels = { orphan: { id: 'orphan', type: 'artifact', artifactId: 'art_1a2b3c' }, placed: { id: 'placed', type: 'artifact', artifactId: 'art_1a2b3c' } }
    await expect(openArtifactPanel(payload)).resolves.toBe('placed')
    expect(h.createArtifact).not.toHaveBeenCalled()
  })

  it('finds a viewer in another window, but not a stale record of this window’s own', () => {
    ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { contextWindowId: () => 1 } }
    h.remote = [{ panelId: 'closed-here', workspaceId: 'ws', type: 'artifact', artifactId: 'art_1a2b3c', ownerWindowId: 1 } as never,
      { panelId: 'remote', workspaceId: 'ws', type: 'artifact', artifactId: 'art_1a2b3c', ownerWindowId: 2 } as never]
    expect(findArtifactPanel('ws', 'art_1a2b3c')).toBe('remote')
  })

  it('opens beside the caller panel with the remembered size', async () => {
    await openArtifactPanel({ ...payload, panelId: 'chat', size: { width: 500, height: 400 } })
    expect(h.createArtifact).toHaveBeenCalledWith('ws', 'art_1a2b3c', undefined, { beside: 'chat', size: { width: 500, height: 400 } })
  })

  it('falls back to the placement group (a terminal) when there is no chat', async () => {
    await openArtifactPanel({ ...payload, placementGroupId: 'terminal' })
    expect(h.createArtifact).toHaveBeenCalledWith('ws', 'art_1a2b3c', undefined, { beside: 'terminal', size: null })
  })

  it('opens a new viewer when a lingering record cannot be revealed', async () => {
    h.remote = [{ panelId: 'closed', workspaceId: 'ws', type: 'artifact', artifactId: 'art_1a2b3c' }]
    h.reveal.mockResolvedValue(false)
    await expect(openArtifactPanel(payload)).resolves.toBe('new-viewer')
  })
})

describe('the user opens an artifact (a card, Resources, the Navigator, search)', () => {
  const artifactView = vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true, artifact: { id: 'art_1a2b3c', size: { width: 900, height: 500 } } }))
  beforeEach(() => {
    artifactView.mockClear()
    artifactView.mockResolvedValue({ ok: true, artifact: { id: 'art_1a2b3c', size: { width: 900, height: 500 } } })
    ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { artifactView, contextWindowId: () => 1 } }
  })

  it('opens beside the chat it was clicked in, at the size the user last gave it, and shows it', async () => {
    h.panels = { chat: { id: 'chat', type: 'cateAgent' } }
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBe('new-viewer')
    expect(artifactView).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    expect(h.createArtifact).toHaveBeenCalledWith('ws', 'art_1a2b3c', undefined, { beside: 'chat', size: { width: 900, height: 500 } })
    expect(h.reveal).toHaveBeenCalledWith('ws', 'new-viewer', { retry: true })
  })

  it('with no origin given, opens beside the chat in use', async () => {
    h.panels = { chat: { id: 'chat', type: 'cateAgent' }, editor: { id: 'editor', type: 'editor' } }
    h.active = 'chat'
    await openArtifact('ws', 'art_1a2b3c')
    expect(h.createArtifact).toHaveBeenLastCalledWith('ws', 'art_1a2b3c', undefined, { beside: 'chat', size: { width: 900, height: 500 } })
  })

  it('when the window in use is not a chat (or there is none, as with no canvas and no chat), uses the usual placement', async () => {
    h.panels = { editor: { id: 'editor', type: 'editor' } }
    h.active = 'editor'
    await openArtifact('ws', 'art_1a2b3c')
    expect(h.createArtifact).toHaveBeenLastCalledWith('ws', 'art_1a2b3c', undefined, { beside: null, size: { width: 900, height: 500 } })
    h.active = null
    await openArtifact('ws', 'art_1a2b3c')
    expect(h.createArtifact).toHaveBeenLastCalledWith('ws', 'art_1a2b3c', undefined, { beside: null, size: { width: 900, height: 500 } })
  })

  it('an artifact with no remembered size opens at the default', async () => {
    artifactView.mockResolvedValue({ ok: true, artifact: { id: 'art_1a2b3c', size: null } })
    await openArtifact('ws', 'art_1a2b3c', 'chat')
    expect(h.createArtifact).toHaveBeenCalledWith('ws', 'art_1a2b3c', undefined, { beside: 'chat', size: null })
  })

  it('focuses the viewer that is already open instead of opening a second', async () => {
    h.panels = { v1: { id: 'v1', type: 'artifact', artifactId: 'art_1a2b3c' } }
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBe('v1')
    expect(h.createArtifact).not.toHaveBeenCalled()
    expect(h.reveal).toHaveBeenCalledWith('ws', 'v1')
  })

  it('a deleted artifact, or one that cannot be read, still opens a viewer (which says it was deleted)', async () => {
    artifactView.mockResolvedValue({ ok: false, code: 'not-found' })
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBe('new-viewer')
    expect(h.createArtifact).toHaveBeenLastCalledWith('ws', 'art_1a2b3c', undefined, { beside: 'chat', size: null })
    artifactView.mockRejectedValue(new Error('ipc'))
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBe('new-viewer')
  })

  it('a deleted artifact\'s new viewer is named by the last label this window saw; an open one keeps its name', async () => {
    artifactView.mockResolvedValue({ ok: false, code: 'not-found' })
    await openArtifact('ws', 'art_1a2b3c', 'chat')
    expect(h.updatePanelTitle).not.toHaveBeenCalled()
    useArtifactListStore.setState({ labels: { ws: { art_1a2b3c: 'Vendor comparison' } } })
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBe('new-viewer')
    expect(h.updatePanelTitle).toHaveBeenCalledWith('ws', 'new-viewer', 'Vendor comparison')
    h.updatePanelTitle.mockClear()
    h.panels = { v1: { id: 'v1', type: 'artifact', artifactId: 'art_1a2b3c' } }
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBe('v1')
    expect(h.updatePanelTitle).not.toHaveBeenCalled()
    // An artifact that is there names its own viewer.
    h.panels = {}
    artifactView.mockResolvedValue({ ok: true, artifact: { size: null } })
    await openArtifact('ws', 'art_1a2b3c', 'chat')
    expect(h.updatePanelTitle).not.toHaveBeenCalled()
  })

  it('a viewer that could not be made is reported as none, and nothing is revealed', async () => {
    h.createArtifact.mockReturnValueOnce('')
    await expect(openArtifact('ws', 'art_1a2b3c', 'chat')).resolves.toBeNull()
    expect(h.reveal).not.toHaveBeenCalled()
  })
})
