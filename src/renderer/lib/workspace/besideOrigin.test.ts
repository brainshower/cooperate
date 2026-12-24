// @vitest-environment jsdom
// Artifacts REQ-008 / REQ-009 (T-U-020): a panel the agent opens lands beside
// its chat — a split beside a tab, the chat's placement group on a canvas, or
// the background placement when there is no chat.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const location = vi.hoisted(() => ({ value: new Map<string, unknown>() }))
vi.mock('./panelReveal', () => ({ resolvePanelLocation: (_ws: string, id: string) => location.value.get(id) ?? null }))
vi.mock('./canvasAccess', () => ({
  placementBesideTab: vi.fn((_ws: string, id: string, focus: boolean) => ({ target: 'dock', zone: 'center', stackId: `stack-of-${id}`, split: 'right', focus })),
  placementForBackgroundPanel: vi.fn(() => ({ target: 'canvas', focus: false, canvasPanelId: 'canvas-active' })),
}))
vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', panels: { chat: { id: 'chat' }, terminal: { id: 'terminal' }, target: { id: 'target' } } }] }) } }))

import { placementBesideOrigin, resolveOriginPanel } from './besideOrigin'
import { placementForBackgroundPanel } from './canvasAccess'

beforeEach(() => { location.value.clear() })

describe('placement beside the caller', () => {
  it('T-U-020 a chat in a tab gets a split to its right that leaves focus with the chat', () => {
    location.value.set('chat', { kind: 'dock', zone: 'center', stackId: 's1' })
    expect(placementBesideOrigin('ws', 'chat', 'artifact')).toMatchObject({ target: 'dock', stackId: 'stack-of-chat', split: 'right', focus: false })
  })

  it('T-U-020 a chat on a canvas gets its placement group on that canvas at the artifact’s default size', () => {
    location.value.set('chat', { kind: 'canvas', canvasPanelId: 'canvas-1' })
    expect(placementBesideOrigin('ws', 'chat', 'artifact')).toMatchObject({
      target: 'canvas', canvasPanelId: 'canvas-1', placementGroupId: 'chat', size: { width: 720, height: 640 }, focus: false,
    })
  })

  it('T-U-020 a remembered or requested size wins over the default', () => {
    location.value.set('chat', { kind: 'canvas', canvasPanelId: 'canvas-1' })
    expect(placementBesideOrigin('ws', 'chat', 'artifact', { width: 500, height: 400 })).toMatchObject({ size: { width: 500, height: 400 } })
  })

  it('T-U-020 no caller panel falls back to the background placement', () => {
    expect(placementBesideOrigin('ws', undefined, 'artifact')).toMatchObject({ target: 'canvas', canvasPanelId: 'canvas-active', size: { width: 720, height: 640 } })
    location.value.clear()
    expect(placementBesideOrigin('ws', 'closed-chat', 'map')).toMatchObject({ target: 'canvas' })
  })

  it('T-U-020 with no canvas, the background placement (a tab) is used as is', () => {
    vi.mocked(placementForBackgroundPanel).mockReturnValueOnce({ target: 'dock', zone: 'center', focus: false } as never)
    expect(placementBesideOrigin('ws', undefined, 'artifact')).toEqual({ target: 'dock', zone: 'center', focus: false })
  })
})

describe('finding the caller panel', () => {
  it('uses the caller’s own panel when it is placed in this workspace', async () => {
    location.value.set('chat', { kind: 'dock' })
    await expect(resolveOriginPanel('ws', 'chat', 'actor')).resolves.toBe('chat')
  })

  it('falls back to the actor’s current target panel', async () => {
    location.value.set('target', { kind: 'canvas', canvasPanelId: 'c' })
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { actorList: vi.fn(async () => [{ id: 'actor', currentTarget: { id: 'target' } }]) } })
    await expect(resolveOriginPanel('ws', 'not-here', 'actor')).resolves.toBe('target')
  })

  it('returns nothing when neither is placed', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { actorList: vi.fn(async () => { throw new Error('gone') }) } })
    await expect(resolveOriginPanel('ws', 'not-here', 'actor')).resolves.toBeUndefined()
    await expect(resolveOriginPanel('ws')).resolves.toBeUndefined()
  })
})
