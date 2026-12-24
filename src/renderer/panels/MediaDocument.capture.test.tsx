// @vitest-environment jsdom
// Video Support — the Capture frame button (REQ-027, Build Spec C-2, C-11).
// The capture pipeline and the player are stubbed; jsdom has no canvas, so the
// draw encodes a tiny fake PNG.
// Test Plan: video-support §4.6.6
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import type { ContextEnvelope } from '../../shared/contextCapture'

const h = vi.hoisted(() => ({
  element: null as HTMLVideoElement | null,
  capture: vi.fn(),
  setActivePanel: vi.fn(),
}))
vi.mock('../media/mediaPlayback', async importOriginal => ({ ...await importOriginal<typeof import('../media/mediaPlayback')>(), getMediaPlayback: () => (h.element ? { element: h.element } : null) }))
vi.mock(import('../context/capture'), () => ({ capture: h.capture }))
vi.mock('../context/liveReads', () => ({ liveReads: () => ({}) }))
vi.mock(import('../context/captureStore'), () => ({ ensureCaptureBroadcastSubscribed: () => {} }))
vi.mock(import('../lib/activePanel'), async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/activePanel')>()), setActivePanel: h.setActivePanel }))

import { MediaDocument, captureVisibleFrame } from './MediaDocument'
import { stubMediaElement } from '../media/mediaElementStub'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'

const envelope: ContextEnvelope = {
  capturedAt: '2026-11-16T10:00:00.000Z',
  path: [
    { kind: 'workspace', id: 'ws', label: 'ws' },
    { kind: 'file', id: '/ws/rec/colors.mp4', label: 'colors.mp4' },
    { kind: 'moment', id: null, label: '0:02', detail: { truncated: false, text: 'Sam: Blue', media: 'video', time: 2.5, timeLabel: '0:02', playing: true, transcript: null, transcriptStatus: 'none' } },
  ],
  rendering: { windowId: 1, panel: { id: 'doc-1', type: 'document' }, location: null },
}

const mediaSaveFrame = vi.fn()
const contextCopyWithImage = vi.fn()

beforeEach(async () => {
  const video = document.createElement('video')
  const media = stubMediaElement(video, { duration: 6 })
  media.loaded()
  video.currentTime = 2.5
  await video.play()
  h.element = video
  h.capture.mockReset().mockResolvedValue({ envelope, seq: 1, source: 'copy', assemblyMs: 1, windowId: 1, readoutFocused: false })
  h.setActivePanel.mockClear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(({ drawImage: () => {} }) as unknown as CanvasRenderingContext2D)
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback) { callback(new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' })) }
  mediaSaveFrame.mockReset().mockResolvedValue({ path: '/ws/rec/colors 0-00-02.png' })
  contextCopyWithImage.mockReset().mockResolvedValue({ ok: true, text: '@context[moment "colors.mp4 at 0:02"]' })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { mediaSaveFrame, contextCopyWithImage }
  useTransientNoticeStore.setState({ notice: null })
})
afterEach(() => { vi.restoreAllMocks() })

describe('Capture frame (REQ-027)', () => {
  it('T-I-025 saves the frame next to the video with the default name and copies it with the moment for the same time', async () => {
    const chatsBefore = useChatsStore.getState()
    await captureVisibleFrame('doc-1', 'ws', '/ws/rec/colors.mp4')
    expect(h.setActivePanel).toHaveBeenCalledWith('doc-1')
    expect(h.capture).toHaveBeenCalledWith('copy', {})
    expect(mediaSaveFrame).toHaveBeenCalledWith('ws', '/ws/rec', 'colors 0-00-02.png', new Uint8Array([0x89, 0x50]))
    expect(contextCopyWithImage).toHaveBeenCalledWith(envelope, new Uint8Array([0x89, 0x50]), '/ws/rec/colors 0-00-02.png')
    expect(useTransientNoticeStore.getState().notice).toEqual(expect.objectContaining({ state: 'success', kind: 'video', what: 'colors.mp4 at 0:02' }))
    // Playback goes on, and no chat was touched (INV-08).
    expect(h.element!.paused).toBe(false)
    expect(useChatsStore.getState()).toBe(chatsBefore)
  })

  it('T-I-025 a frame that cannot be saved is still copied, and the notice says it was not saved', async () => {
    mediaSaveFrame.mockResolvedValue({ error: 'write-failed' })
    await captureVisibleFrame('doc-1', 'ws', '/ws/rec/colors.mp4')
    expect(contextCopyWithImage).toHaveBeenCalledWith(envelope, expect.any(Uint8Array), null)
    expect(useTransientNoticeStore.getState().notice).toEqual(expect.objectContaining({ state: 'warning', text: "Frame copied. It couldn't be saved next to the video." }))
  })

  it('T-I-025 a failed copy shows the copy-failed notice; a panel with no picture does nothing', async () => {
    contextCopyWithImage.mockResolvedValue({ ok: false, error: 'clipboard busy' })
    await captureVisibleFrame('doc-1', 'ws', '/ws/rec/colors.mp4')
    expect(useTransientNoticeStore.getState().notice).toEqual(expect.objectContaining({ state: 'error' }))
    h.element = null
    mediaSaveFrame.mockClear()
    await captureVisibleFrame('doc-1', 'ws', '/ws/rec/colors.mp4')
    expect(mediaSaveFrame).not.toHaveBeenCalled()
  })
})


test('T-I-023 the video picture and title caret share caption and capture actions', async () => {
  const previous = useAppStore.getState()
  const screen = document.createElement('div')
  document.body.append(screen)
  const root = createRoot(screen)
  const record = { id: 'doc-1', type: 'document', title: 'Colours', filePath: '/ws/rec/colors.mp4', documentType: 'video' }
  Object.assign(window.electronAPI, {
    fsReadDir: vi.fn().mockResolvedValue([{ name: 'colors.vtt', isDirectory: false }]),
    fsReadFile: vi.fn().mockResolvedValue([
      'WEBVTT',
      '00:00:00.000 --> 00:00:02.000\nRed',
      '00:00:02.000 --> 00:00:04.000\nBlue',
      '00:00:04.000 --> 00:00:06.000\nGreen',
    ].join('\n\n')),
  })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/ws', panels: { 'doc-1': record } }] } as never)
  try {
    await act(async () => root.render(<MediaDocument workspaceId="ws" panelId="doc-1" kind="video" />))
    const video = screen.querySelector('video')!
    const player = stubMediaElement(video, { duration: 6, videoWidth: 320 })
    await act(async () => player.loaded())
    expect(screen.querySelector('[data-panel-header]')).toBeNull()
    const tools = screen.querySelector('[data-title-controls]')!
    expect(tools.querySelector('[data-media-capture]')?.getAttribute('aria-label')).toBe('Capture frame')
    const captions = tools.querySelector<HTMLButtonElement>('[data-media-captions]')!
    const caret = tools.querySelector<HTMLButtonElement>('[data-media-captions-menu]')!
    const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Captions menu"]')
    const rightClick = () => act(() => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 85, clientY: 120 })
      video.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    })
    act(() => caret.click())
    expect(menu()?.querySelector('[data-captions-toggle]')?.getAttribute('aria-checked')).toBe('true')
    const actions = menu()?.textContent
    expect(actions).toContain('Choose transcript')
    expect(actions).toContain('Capture frame')

    rightClick()
    expect(menu()?.textContent).toBe(actions)
    expect(menu()?.style.left).toBe('85px')
    act(() => menu()?.querySelector<HTMLButtonElement>('[data-captions-toggle]')?.click())
    expect(menu()).toBeNull()
    expect(captions.getAttribute('aria-pressed')).toBe('false')
    act(() => caret.click())
    expect(menu()?.querySelector('[data-captions-toggle]')?.getAttribute('aria-checked')).toBe('false')

    await act(async () => menu()?.querySelector<HTMLButtonElement>('[data-capture-frame]')?.click())
    expect(menu()).toBeNull()
    rightClick()
    await act(async () => menu()?.querySelector<HTMLButtonElement>('[data-capture-frame]')?.click())
    await act(async () => tools.querySelector<HTMLButtonElement>('[data-media-capture]')?.click())
    expect(mediaSaveFrame.mock.calls).toEqual(Array(3).fill(['ws', '/ws/rec', 'colors 0-00-02.png', new Uint8Array([0x89, 0x50])]))
    expect(contextCopyWithImage).toHaveBeenCalledTimes(3)
  } finally {
    act(() => root.unmount())
    screen.remove()
    useAppStore.setState(previous, true)
  }
})
