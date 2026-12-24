// @vitest-environment jsdom
// Video Support — the renderer side of cate.media.* (REQ-017 path rules,
// REQ-018 open/control/range, REQ-019 state). Players are real MediaPlayback
// controllers over stubbed media elements; the store, routing and reveal
// modules are mocked so each case sets exactly the panels it needs.
// Test Plan: video-support §4.5.1–§4.5.3
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  panels: {} as Record<string, { id: string; type: string; filePath?: string; documentType?: string; mediaTime?: number }>,
  openFileAsPanel: vi.fn(),
  findFilePanel: vi.fn((): string | null => null),
  initializePanelCreatorActorId: vi.fn(),
  chats: [] as Array<{ id: string; workerIdentity?: { actorId: string } }>,
}))

vi.mock('../stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      workspaces: [{ id: 'ws', rootPath: '/ws', panels: h.panels }],
      initializePanelCreatorActorId: h.initializePanelCreatorActorId,
    }),
  },
}))
vi.mock('../lib/fs/filePanelLookup', () => ({ findFilePanel: h.findFilePanel }))
vi.mock('../stores/chatsStore', () => ({ useChatsStore: { getState: () => ({ getChats: () => h.chats }) } }))
vi.mock(import('../lib/fs/fileRouting'), async () => {
  const actual = await vi.importActual<typeof import('../lib/fs/fileRouting')>('../lib/fs/fileRouting')
  return { ...actual, openFileAsPanel: h.openFileAsPanel }
})
vi.mock(import('../lib/workspace/workspacePath'), () => ({
  resolveWorkspacePath: (_ws: string, p: string) => {
    const abs = p.startsWith('/') ? p : `/ws/${p}`
    return abs.startsWith('/ws/') && !abs.includes('..') ? abs : null
  },
}))
vi.mock(import('../lib/workspace/canvasAccess'), () => ({ placementForBackgroundPanel: () => ({ target: 'canvas' }), resolvePanelLocation: () => null }))
vi.mock(import('../lib/workspace/panelReveal'), () => ({ revealPanel: vi.fn(async () => true) }))

import { handleMediaMethod, type MediaHostDeps } from './mediaHostMethods'
import { MediaPlayback, registerMediaPlayback } from './mediaPlayback'
import { stubMediaElement, type MediaStub } from './mediaElementStub'

const cleanups: Array<() => void> = []
const t = vi.hoisted(() => ({ resolution: null as unknown, chooseResult: null as unknown }))
const transcripts = {
  resolve: vi.fn(async () => t.resolution ?? { ok: false, candidates: [] }),
  choose: vi.fn(async () => t.chooseResult ?? { ok: true, transcript: {} }),
  search: vi.fn(async () => [] as unknown[]),
}
const frames = {
  capture: vi.fn(async (_ws: string, _path: string, times: number[]) => times.map(t => ({ requested: t, time: t + 0.01, width: 320, height: 180, png: new Uint8Array([1]) })) as unknown[]),
  save: vi.fn(async (_ws: string, dir: string, name: string) => ({ path: `${dir}/${name}` }) as { path: string } | { error: string }),
  isDirectory: vi.fn(async () => false),
}
const deps: MediaHostDeps = {
  loadDuration: vi.fn(async () => 6),
  fileExists: vi.fn(async () => true),
  isPlaced: vi.fn(() => true),
  readyTimeoutMs: 50,
  transcripts: transcripts as unknown as MediaHostDeps['transcripts'],
  frames: frames as unknown as MediaHostDeps['frames'],
}

function addPanel(id: string, filePath: string, documentType: 'video' | 'audio' = 'video', options: { duration?: number; deferSeeks?: boolean } = {}): MediaStub {
  h.panels[id] = { id, type: 'document', filePath, documentType }
  const element = document.createElement(documentType)
  const media = stubMediaElement(element, { duration: options.duration ?? 6, deferSeeks: options.deferSeeks })
  media.loaded()
  cleanups.push(registerMediaPlayback(new MediaPlayback({ panelId: id, workspaceId: 'ws', filePath, kind: documentType, element })))
  return media
}

const call = (method: string, args: Record<string, unknown>) => handleMediaMethod('ws', `cate.media.${method}`, args, deps)

beforeEach(() => {
  h.panels = {}
  h.openFileAsPanel.mockReset()
  h.findFilePanel.mockReset().mockReturnValue(null)
  h.initializePanelCreatorActorId.mockClear()
  vi.mocked(deps.loadDuration).mockClear()
  vi.mocked(deps.fileExists).mockClear().mockResolvedValue(true)
  vi.mocked(deps.isPlaced).mockClear().mockReturnValue(true)
  t.resolution = null
  t.chooseResult = null
  transcripts.resolve.mockClear()
  transcripts.choose.mockClear()
  transcripts.search.mockClear()
  frames.capture.mockClear()
  frames.save.mockClear()
  frames.isDirectory.mockClear().mockResolvedValue(false)
  h.chats = []
})

afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

describe('media method targets (REQ-017)', () => {
  it('T-I-019 a path reuses the panel already showing that file', async () => {
    addPanel('doc-1', '/ws/rec/colors.mp4')
    h.findFilePanel.mockReturnValue('doc-1')
    const outcome = await call('open', { path: 'rec/colors.mp4' })
    expect(outcome).toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-1', created: false }) })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-019 open on a path with no panel opens one, recording the creator', async () => {
    h.openFileAsPanel.mockImplementation(() => {
      addPanel('doc-new', '/ws/rec/colors.mp4')
      return 'doc-new'
    })
    const outcome = await call('open', { path: 'rec/colors.mp4', creatorActorId: 'agent:pi:1' })
    expect(outcome).toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-new', created: true }) })
    expect(h.openFileAsPanel).toHaveBeenCalledWith('ws', '/ws/rec/colors.mp4', undefined, { target: 'canvas' })
    expect(h.initializePanelCreatorActorId).toHaveBeenCalledWith('ws', 'doc-new', 'agent:pi:1')
  })

  it.each([
    ['control', { action: 'pause' }],
    ['playRange', { from: 1, to: 2 }],
  ] as const)('T-I-019 %s on a path with no panel opens one and reports it as created, with its creator', async (method, extra) => {
    h.openFileAsPanel.mockImplementation(() => {
      addPanel('doc-new', '/ws/rec/colors.mp4')
      return 'doc-new'
    })
    const outcome = await call(method, { path: 'rec/colors.mp4', creatorActorId: 'agent:pi:1', ...extra })
    expect(outcome).toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-new', created: true }) })
    expect(h.initializePanelCreatorActorId).toHaveBeenCalledWith('ws', 'doc-new', 'agent:pi:1')
  })

  it.each([
    ['control', { action: 'pause' }],
    ['playRange', { from: 1, to: 2 }],
  ] as const)('T-I-019 %s on a path already open reports that panel, not created', async (method, extra) => {
    addPanel('doc-1', '/ws/rec/colors.mp4')
    h.findFilePanel.mockReturnValue('doc-1')
    await expect(call(method, { path: 'rec/colors.mp4', ...extra })).resolves.toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-1', created: false }) })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-019 a record for the file that is placed nowhere is not reused; a fresh panel opens', async () => {
    addPanel('doc-ghost', '/ws/rec/colors.mp4')
    h.findFilePanel.mockReturnValue('doc-ghost')
    vi.mocked(deps.isPlaced).mockReturnValue(false)
    h.openFileAsPanel.mockImplementation(() => {
      addPanel('doc-new', '/ws/rec/colors.mp4')
      return 'doc-new'
    })
    await expect(call('open', { path: 'rec/colors.mp4' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-new', created: true }) })
  })

  it('T-I-019 state for a path with no panel never opens one', async () => {
    const outcome = await call('state', { path: 'rec/colors.mp4' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(outcome).toEqual({ ok: true, result: { path: '/ws/rec/colors.mp4', media: 'video', open: false, duration: 6, durationLabel: '0:06', transcript: null } })
  })

  it('T-I-019 frame and transcript never open a panel', async () => {
    await call('frame', { path: 'rec/colors.mp4', at: 1 })
    await call('transcript', { path: 'rec/colors.mp4' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-019 rejects paths outside the workspace, non-media files, missing files and non-media panels', async () => {
    await expect(call('open', { path: '../etc/a.mp4' })).resolves.toEqual({ ok: false, error: 'outside-workspace' })
    await expect(call('open', { path: '/elsewhere/a.mp4' })).resolves.toEqual({ ok: false, error: 'outside-workspace' })
    await expect(call('open', { path: 'notes.txt' })).resolves.toEqual({ ok: false, error: 'not-media' })
    await expect(call('state', { path: 'notes.txt' })).resolves.toEqual({ ok: false, error: 'not-media' })
    await expect(call('open', {})).resolves.toEqual({ ok: false, error: 'path-required' })
    vi.mocked(deps.fileExists).mockResolvedValue(false)
    await expect(call('open', { path: 'rec/missing.mp4' })).resolves.toEqual({ ok: false, error: 'file-not-found' })
    h.panels['pdf-1'] = { id: 'pdf-1', type: 'document', filePath: '/ws/a.pdf', documentType: 'pdf' }
    h.panels['ed-1'] = { id: 'ed-1', type: 'editor', filePath: '/ws/a.ts' }
    await expect(call('state', { panelId: 'pdf-1' })).resolves.toEqual({ ok: false, error: 'not-media-panel' })
    await expect(call('control', { panelId: 'ed-1', action: 'play' })).resolves.toEqual({ ok: false, error: 'not-media-panel' })
    await expect(call('control', { panelId: 'ghost', action: 'play' })).resolves.toEqual({ ok: false, error: 'not-media-panel' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-019 a placed panel in this window wins over a just-closed panel the cross-window list still reports', async () => {
    addPanel('doc-here', '/ws/rec/colors.mp4')
    h.findFilePanel.mockReturnValue('doc-closed')
    await expect(call('state', { path: 'rec/colors.mp4' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-here', open: true }) })
  })

  it('T-I-019 when main says the reported panel is gone (noRedirect), the call opens the file here', async () => {
    h.findFilePanel.mockReturnValue('doc-closed')
    h.openFileAsPanel.mockImplementation(() => {
      addPanel('doc-new', '/ws/rec/colors.mp4')
      return 'doc-new'
    })
    await expect(call('open', { path: 'rec/colors.mp4', noRedirect: true })).resolves.toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-new', created: true }) })
  })

  it('T-I-019 a path open in another window comes back as a redirect', async () => {
    h.findFilePanel.mockReturnValue('doc-elsewhere')
    await expect(call('control', { path: 'rec/colors.mp4', action: 'play' })).resolves.toEqual({ ok: true, result: { redirectPanelId: 'doc-elsewhere' } })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })
})

describe('open and control (REQ-018)', () => {
  it('T-I-020 open with at seeks without playing', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    h.findFilePanel.mockReturnValue('doc-1')
    const play = vi.spyOn(media.element, 'play')
    const outcome = await call('open', { path: 'rec/colors.mp4', at: '0:04' })
    expect(media.element.currentTime).toBe(4)
    expect(play).not.toHaveBeenCalled()
    expect(outcome).toEqual({ ok: true, result: expect.objectContaining({ state: expect.objectContaining({ time: 4, playing: false }) }) })
  })

  it('T-I-020 open and seek past the end clamp and report it; bad times fail', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    h.findFilePanel.mockReturnValue('doc-1')
    await expect(call('open', { path: 'rec/colors.mp4', at: 99 })).resolves.toEqual({ ok: true, result: expect.objectContaining({ clamped: true }) })
    expect(media.element.currentTime).toBe(6)
    await expect(call('open', { path: 'rec/colors.mp4', at: 'soon' })).resolves.toEqual({ ok: false, error: 'bad-time' })
    await expect(call('control', { panelId: 'doc-1', action: 'seek', value: -3 })).resolves.toEqual({ ok: false, error: 'bad-time' })
    await expect(call('control', { panelId: 'doc-1', action: 'seek', value: '1:30' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ clamped: true }) })
  })

  it('T-I-020 control handles each action', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    const el = media.element
    await call('control', { panelId: 'doc-1', action: 'play' })
    expect(el.paused).toBe(false)
    await call('control', { panelId: 'doc-1', action: 'pause' })
    expect(el.paused).toBe(true)
    await call('control', { panelId: 'doc-1', action: 'seek', value: '4.5' })
    expect(el.currentTime).toBe(4.5)
    await call('control', { panelId: 'doc-1', action: 'speed', value: 2 })
    expect(el.playbackRate).toBe(2)
    await call('control', { panelId: 'doc-1', action: 'volume', value: 0.3 })
    expect(el.volume).toBe(0.3)
    await call('control', { panelId: 'doc-1', action: 'mute', value: true })
    expect(el.muted).toBe(true)
    const outcome = await call('control', { panelId: 'doc-1', action: 'mute', value: false })
    expect(el.muted).toBe(false)
    expect(outcome).toEqual({ ok: true, result: { panelId: 'doc-1', created: false, state: expect.objectContaining({ time: 4.5, speed: 2, volume: 0.3, muted: false }) } })
  })

  it('T-I-020 speed outside 0.25–4 gives bad-speed; volume is clamped to 0–1; unknown actions fail', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    for (const value of [5, 0.1, 'fast', undefined]) {
      await expect(call('control', { panelId: 'doc-1', action: 'speed', value })).resolves.toEqual({ ok: false, error: 'bad-speed' })
    }
    expect(media.element.playbackRate).toBe(1)
    await call('control', { panelId: 'doc-1', action: 'volume', value: 3 })
    expect(media.element.volume).toBe(1)
    await call('control', { panelId: 'doc-1', action: 'volume', value: -1 })
    expect(media.element.volume).toBe(0)
    await expect(call('control', { panelId: 'doc-1', action: 'rewind' })).resolves.toEqual({ ok: false, error: 'bad-action' })
  })
})

describe('range playback (REQ-018 AC4–6)', () => {
  it('T-I-021 plays from `from` and pauses at `to`', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    const outcome = await call('playRange', { panelId: 'doc-1', from: 1, to: 2 })
    expect(outcome).toEqual({ ok: true, result: expect.objectContaining({ rangeId: expect.any(String), state: expect.objectContaining({ playing: true, range: { from: 1, to: 2, loop: false } }) }) })
    expect(media.element.currentTime).toBe(1)
    media.advance(1.5)
    expect(media.element.paused).toBe(false)
    media.advance(2.04)
    expect(media.element.paused).toBe(true)
    expect(media.element.currentTime).toBe(2)
    expect((await call('state', { panelId: 'doc-1' }) as { result: { range: unknown } }).result.range).toBeNull()
  })

  it('T-I-021 with loop it seeks back to `from` and keeps playing', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2, loop: true })
    media.advance(2.1)
    expect(media.element.currentTime).toBe(1)
    expect(media.element.paused).toBe(false)
    expect((await call('state', { panelId: 'doc-1' }) as { result: { range: unknown } }).result.range).toEqual({ from: 1, to: 2, loop: true })
  })

  it('T-I-021 to <= from gives bad-range; bad times give bad-time', async () => {
    addPanel('doc-1', '/ws/rec/colors.mp4')
    await expect(call('playRange', { panelId: 'doc-1', from: 2, to: 2 })).resolves.toEqual({ ok: false, error: 'bad-range' })
    await expect(call('playRange', { panelId: 'doc-1', from: 3, to: 1 })).resolves.toEqual({ ok: false, error: 'bad-range' })
    await expect(call('playRange', { panelId: 'doc-1', from: 'x', to: 1 })).resolves.toEqual({ ok: false, error: 'bad-time' })
    // Both ends past the duration clamp to the same point: nothing to play.
    await expect(call('playRange', { panelId: 'doc-1', from: 10, to: 20 })).resolves.toEqual({ ok: false, error: 'bad-range' })
  })

  it.each([
    ['seeks', (el: HTMLMediaElement) => { el.currentTime = 4 }],
    ['pauses', (el: HTMLMediaElement) => el.pause()],
  ])('T-I-021 the user %s through the native controls: the range ends at once', async (_label, act) => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2, loop: true })
    act(media.element)
    const position = media.element.currentTime
    media.advance(Math.max(position, 2.5))
    const state = (await call('state', { panelId: 'doc-1' }) as { result: { range: unknown; time: number } }).result
    expect(state.range).toBeNull()
    expect(state.time).toBe(Math.max(position, 2.5))
  })

  it('T-I-021 two of our seeks that overlap settle as one seeked; the user\'s next scrub still ends the range', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4', 'video', { deferSeeks: true })
    // open's seek is still in flight when playRange seeks again: one seeked for both.
    await call('open', { panelId: 'doc-1', at: 3 })
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2, loop: true })
    media.settleSeeks()
    expect((await call('state', { panelId: 'doc-1' }) as { result: { range: unknown } }).result.range).toEqual({ from: 1, to: 2, loop: true })
    media.element.currentTime = 4.5
    media.settleSeeks()
    media.advance(4.6)
    const state = (await call('state', { panelId: 'doc-1' }) as { result: { range: unknown; playing: boolean } }).result
    expect(state.range).toBeNull()
    expect(state.playing).toBe(true)
  })

  it('T-I-021 a user scrub that lands while our seek is in flight ends the range', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4', 'video', { deferSeeks: true })
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2 })
    media.element.currentTime = 5
    media.settleSeeks()
    expect((await call('state', { panelId: 'doc-1' }) as { result: { range: unknown } }).result.range).toBeNull()
  })

  it('T-I-021 the user pressing play after a range ended at `to` does not resume the range', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2 })
    media.advance(2.1)
    void media.element.play()
    media.advance(3)
    expect(media.element.paused).toBe(false)
  })

  it('T-I-021 a new playRange or control call replaces the range', async () => {
    const media = addPanel('doc-1', '/ws/rec/colors.mp4')
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2 })
    await call('playRange', { panelId: 'doc-1', from: 3, to: 5 })
    media.advance(2.5)
    expect(media.element.paused).toBe(false)
    media.advance(5)
    expect(media.element.paused).toBe(true)
    await call('playRange', { panelId: 'doc-1', from: 1, to: 2 })
    await call('control', { panelId: 'doc-1', action: 'speed', value: 1.5 })
    media.advance(2.5)
    expect(media.element.paused).toBe(false)
    expect((await call('state', { panelId: 'doc-1' }) as { result: { range: unknown } }).result.range).toBeNull()
  })
})

describe('player state (REQ-019)', () => {
  it('T-I-022 an open panel reports every field', async () => {
    const media = addPanel('doc-1', '/ws/rec/call.mp4', 'video', { duration: 6570 })
    media.element.currentTime = 872.4
    const outcome = await call('state', { panelId: 'doc-1' })
    expect(outcome).toEqual({
      ok: true,
      result: {
        panelId: 'doc-1', path: '/ws/rec/call.mp4', media: 'video', open: true,
        time: 872.4, timeLabel: '0:14:32', duration: 6570, durationLabel: '1:49:30',
        playing: false, speed: 1, volume: 1, muted: false,
        size: { width: 320, height: 180 }, range: null, transcript: null,
      },
    })
  })

  it('T-I-022 audio has no size; a closed path reads its duration from a hidden load', async () => {
    addPanel('aud-1', '/ws/rec/tone.m4a', 'audio', { duration: 4 })
    await expect(call('state', { panelId: 'aud-1' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ media: 'audio', size: null, durationLabel: '0:04' }) })
    vi.mocked(deps.loadDuration).mockResolvedValueOnce(null)
    await expect(call('state', { path: 'rec/other.mp3' })).resolves.toEqual({ ok: true, result: { path: '/ws/rec/other.mp3', media: 'audio', open: false, duration: null, durationLabel: null, transcript: null } })
    expect(deps.loadDuration).toHaveBeenCalledWith('ws', '/ws/rec/other.mp3')
  })

  it('T-I-022 a panel whose player is not mounted answers from its saved position, paused, without revealing it', async () => {
    const { revealPanel } = await import('../lib/workspace/panelReveal')
    vi.mocked(revealPanel).mockClear()
    vi.mocked(deps.loadDuration).mockResolvedValueOnce(6570)
    h.panels['doc-cold'] = { id: 'doc-cold', type: 'document', filePath: '/ws/rec/cold.mp4', documentType: 'video', mediaTime: 3600 }
    await expect(call('state', { panelId: 'doc-cold' })).resolves.toEqual({
      ok: true,
      result: {
        panelId: 'doc-cold', path: '/ws/rec/cold.mp4', media: 'video', open: true,
        time: 3600, timeLabel: '1:00:00', duration: 6570, durationLabel: '1:49:30',
        playing: false, speed: 1, volume: 1, muted: false, size: null, range: null, transcript: null,
      },
    })
    // A path that finds the same panel answers the same way.
    h.findFilePanel.mockReturnValue('doc-cold')
    await expect(call('state', { path: 'rec/cold.mp4' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ panelId: 'doc-cold', open: true, time: 0 }) })
    expect(revealPanel).not.toHaveBeenCalled()
  })

  it('T-I-022 a saved position past the end reads as 0; a duration that cannot load gives media-not-ready', async () => {
    vi.mocked(deps.loadDuration).mockResolvedValueOnce(6)
    h.panels['doc-cold'] = { id: 'doc-cold', type: 'document', filePath: '/ws/rec/cold.mp4', documentType: 'video', mediaTime: 99 }
    await expect(call('state', { panelId: 'doc-cold' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ time: 0, timeLabel: '0:00' }) })
    vi.mocked(deps.loadDuration).mockResolvedValueOnce(null)
    await expect(call('state', { panelId: 'doc-cold' })).resolves.toEqual({ ok: false, error: 'media-not-ready' })
  })

  it('T-I-022 control on a panel whose player never mounts still reveals it, then reports media-not-ready', async () => {
    const { revealPanel } = await import('../lib/workspace/panelReveal')
    vi.mocked(revealPanel).mockClear()
    h.panels['doc-cold'] = { id: 'doc-cold', type: 'document', filePath: '/ws/rec/cold.mp4', documentType: 'video' }
    await expect(call('control', { panelId: 'doc-cold', action: 'play' })).resolves.toEqual({ ok: false, error: 'media-not-ready' })
    expect(revealPanel).toHaveBeenCalledWith('ws', 'doc-cold', { retry: true })
  })
})

// Video Support Test Plan §4.3.4–§4.3.5 (REQ-015 AC5, AC8; REQ-016 AC1, AC3, AC7).
describe('transcripts through the app methods', () => {
  const cues = Array.from({ length: 450 }, (_, index) => ({ index, start: index * 2, end: index * 2 + 1.5, speaker: index % 3 ? 'Sam' : 'Dana', text: `cue ${index}`, line: 4 + index * 4 }))
  const resolved = (extra: object = {}) => ({ ok: true, transcript: { path: '/ws/rec/colors.vtt', format: 'vtt', cues, sparse: false, chosen: false, ...extra }, signature: { mtimeMs: 7, size: 99 } })

  it('T-U-038 reading returns pages of 200 with a cursor, and the cue output shape', async () => {
    t.resolution = resolved()
    const first = await call('transcript', { path: 'rec/colors.mp4' }) as { ok: true; result: { transcriptPath: string; format: string; totalCues: number; cues: unknown[]; nextCursor?: string } }
    expect(first.result).toEqual(expect.objectContaining({ transcriptPath: '/ws/rec/colors.vtt', format: 'vtt', totalCues: 450, nextCursor: '200' }))
    expect(first.result.cues).toHaveLength(200)
    expect(first.result.cues[1]).toEqual({ index: 1, start: 2, startLabel: '0:02', end: 3.5, speaker: 'Sam', text: 'cue 1', line: 8 })
    const last = await call('transcript', { path: 'rec/colors.mp4', cursor: '400' }) as { ok: true; result: { cues: Array<{ index: number }>; nextCursor?: string } }
    expect(last.result.cues.map(c => c.index)).toEqual(Array.from({ length: 50 }, (_, i) => 400 + i))
    expect(last.result.nextCursor).toBeUndefined()
    await expect(call('transcript', { path: 'rec/colors.mp4', cursor: 'x' })).resolves.toEqual({ ok: false, error: 'bad-cursor' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-U-038 from/to keeps cues starting inside the window; speaker narrows it; bad times fail', async () => {
    t.resolution = resolved()
    const window = await call('transcript', { path: 'rec/colors.mp4', from: '0:10', to: 16 }) as { ok: true; result: { cues: Array<{ start: number }> } }
    expect(window.result.cues.map(c => c.start)).toEqual([10, 12, 14, 16])
    const dana = await call('transcript', { path: 'rec/colors.mp4', from: 0, to: 12, speaker: 'dana' }) as { ok: true; result: { cues: Array<{ index: number }> } }
    expect(dana.result.cues.map(c => c.index)).toEqual([0, 3, 6])
    await expect(call('transcript', { path: 'rec/colors.mp4', from: 'soon' })).resolves.toEqual({ ok: false, error: 'bad-time' })
  })

  it('T-U-038 a query goes to the search with the cues, signature and duration', async () => {
    t.resolution = resolved()
    transcripts.search.mockResolvedValueOnce([{ start: 6, startLabel: '0:06' }])
    const outcome = await call('transcript', { path: 'rec/colors.mp4', query: 'export', speaker: 'Sam', limit: 3 })
    expect(transcripts.search).toHaveBeenCalledWith({ path: '/ws/rec/colors.vtt', mtimeMs: 7, size: 99, cues, query: 'export', speaker: 'Sam', limit: 3, duration: 6 })
    expect(outcome).toEqual({ ok: true, result: { transcriptPath: '/ws/rec/colors.vtt', format: 'vtt', totalCues: 450, query: 'export', hits: [{ start: 6, startLabel: '0:06' }] } })
  })

  it('T-U-038 no transcript gives the candidates, without throwing', async () => {
    t.resolution = { ok: false, candidates: [{ path: '/ws/rec/notes.md', reason: 'failed-coverage' }] }
    await expect(call('transcript', { path: 'rec/colors.mp4' })).resolves.toEqual({ ok: true, result: { transcriptPath: null, candidates: [{ path: '/ws/rec/notes.md', reason: 'failed-coverage' }] } })
    await expect(call('transcript', { path: 'notes.txt' })).resolves.toEqual({ ok: false, error: 'not-media' })
  })

  it('T-U-033 transcriptPath is chosen before the call runs; an unusable file and an outside path are refused', async () => {
    addPanel('doc-1', '/ws/rec/colors.mp4')
    await call('state', { panelId: 'doc-1', transcriptPath: 'rec/colors.vtt' })
    expect(transcripts.choose).toHaveBeenCalledWith('ws', '/ws/rec/colors.mp4', 'rec/colors.vtt')
    t.chooseResult = { ok: false, reason: 'not-transcript' }
    await expect(call('control', { panelId: 'doc-1', action: 'play', transcriptPath: 'notes.md' })).resolves.toEqual({ ok: true, result: { error: 'transcript-unusable', reason: 'not-transcript' } })
    t.chooseResult = { ok: false, reason: 'outside-workspace' }
    await expect(call('playRange', { path: 'rec/colors.mp4', from: 1, to: 2, transcriptPath: '/etc/x.vtt' })).resolves.toEqual({ ok: false, error: 'outside-workspace' })
    // A refusal stops the call before it opens anything.
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-022 state reports the transcript in use, and a chosen one that no longer parses as unusable', async () => {
    addPanel('doc-1', '/ws/rec/colors.mp4')
    t.resolution = resolved({ chosen: true, sparse: true })
    await expect(call('state', { panelId: 'doc-1' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ transcript: { path: '/ws/rec/colors.vtt', chosen: true, usable: true, sparse: true } }) })
    expect(transcripts.resolve).toHaveBeenCalledWith('ws', '/ws/rec/colors.mp4', 6)
    t.resolution = { ok: false, candidates: [], chosen: { path: '/ws/rec/broken.vtt', reason: 'not-transcript' } }
    await expect(call('state', { path: 'rec/other.mp4' })).resolves.toEqual({ ok: true, result: expect.objectContaining({ open: false, transcript: { path: '/ws/rec/broken.vtt', chosen: true, usable: false, sparse: false } }) })
  })
})

// Video Support Test Plan §4.6.1–§4.6.3 (REQ-022 AC1, AC5; REQ-023 AC2, AC4; REQ-024 AC1–2).
describe('frames through the app methods', () => {
  const cues = [{ index: 0, start: 0, text: 'red', speaker: 'Sam', line: 4 }, { index: 1, start: 2, text: 'blue', line: 8 }]

  it('T-U-050 captures in time order, saves each to the chat\'s frames folder, and gives each its cue', async () => {
    h.chats = [{ id: 'chat-7' }]
    t.resolution = { ok: true, transcript: { path: '/ws/rec/colors.vtt', format: 'vtt', cues, sparse: false, chosen: false }, signature: { mtimeMs: 1, size: 1 } }
    const outcome = await call('frame', { path: 'rec/colors.mp4', at: [2.5, '0:00.5'], callerActorId: 'cate-agent:ws:cate-direct:chat-7' })
    expect(frames.capture).toHaveBeenCalledWith('ws', '/ws/rec/colors.mp4', [0.5, 2.5])
    expect(outcome).toEqual({ ok: true, result: {
      path: '/ws/rec/colors.mp4',
      transcriptPath: '/ws/rec/colors.vtt',
      frames: [
        { time: 0.51, timeLabel: '0:00', requested: 0.5, path: '/ws/.cooperate/frames/chat-7/colors 0-00-00.png', width: 320, height: 180, cue: { index: 0, speaker: 'Sam', text: 'red', line: 4 } },
        { time: 2.51, timeLabel: '0:02', requested: 2.5, path: '/ws/.cooperate/frames/chat-7/colors 0-00-02.png', width: 320, height: 180, cue: { index: 1, speaker: null, text: 'blue', line: 8 } },
      ],
    } })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-U-049 a call from no chat (the CLI) saves under cli; savePath inside the workspace is honoured, outside refused', async () => {
    await call('frame', { path: 'rec/colors.mp4', at: 1 })
    expect(frames.save).toHaveBeenLastCalledWith('ws', '/ws/.cooperate/frames/cli', 'colors 0-00-01.png', expect.anything())
    await call('frame', { path: 'rec/colors.mp4', at: 1, savePath: 'shots/bug.png' })
    expect(frames.save).toHaveBeenLastCalledWith('ws', '/ws/shots', 'bug.png', expect.anything())
    frames.save.mockClear()
    await expect(call('frame', { path: 'rec/colors.mp4', at: 1, savePath: '../elsewhere/' })).resolves.toEqual({ ok: false, error: 'outside-workspace' })
    expect(frames.capture).toHaveBeenCalledTimes(2)
    expect(frames.save).not.toHaveBeenCalled()
  })

  it('T-I-023 zero or more than ten times give bad-times; a bad time gives bad-time; audio gives no-picture', async () => {
    await expect(call('frame', { path: 'rec/colors.mp4' })).resolves.toEqual({ ok: false, error: 'bad-times' })
    await expect(call('frame', { path: 'rec/colors.mp4', at: [] })).resolves.toEqual({ ok: false, error: 'bad-times' })
    await expect(call('frame', { path: 'rec/colors.mp4', at: Array.from({ length: 11 }, (_, i) => i) })).resolves.toEqual({ ok: false, error: 'bad-times' })
    await expect(call('frame', { path: 'rec/colors.mp4', at: ['soon'] })).resolves.toEqual({ ok: false, error: 'bad-time' })
    await expect(call('frame', { path: 'rec/tone.m4a', at: 1 })).resolves.toEqual({ ok: false, error: 'no-picture' })
    frames.capture.mockRejectedValueOnce(new Error('no-picture'))
    await expect(call('frame', { path: 'rec/broken.mp4', at: 1 })).resolves.toEqual({ ok: false, error: 'no-picture' })
    expect(frames.save).not.toHaveBeenCalled()
  })

  it('T-U-050 a frame that fails is reported beside the ones that worked', async () => {
    frames.capture.mockResolvedValueOnce([{ requested: 1, time: 1, width: 320, height: 180, png: new Uint8Array([1]) }, { requested: 9, error: 'seeked-timeout' }])
    frames.save.mockResolvedValueOnce({ path: '/ws/.cooperate/frames/cli/colors 0-00-01.png' })
    const outcome = await call('frame', { path: 'rec/colors.mp4', at: [1, 9] }) as { ok: true; result: { frames: unknown[]; failed: unknown[] } }
    expect(outcome.result.frames).toHaveLength(1)
    expect(outcome.result.failed).toEqual([{ requested: 9, error: 'seeked-timeout' }])
  })
})
