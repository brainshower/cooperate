// @vitest-environment jsdom
// Video Support — the agent's frames row in the chat (REQ-025, Build Spec C-15).
// Test Plan: video-support §4.6.4
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ openActivityFile: vi.fn(async () => {}), mediaShowAt: vi.fn(async () => ({ ok: true })) }))
vi.mock('./activityNavigation', async (importOriginal) => ({ ...(await importOriginal<typeof import('./activityNavigation')>()), openActivityFile: h.openActivityFile }))

import { MediaFramesRow, parseFrameResult } from './MediaFramesRow'
import { ActivityNavigationProvider } from './activityNavigation'
import type { ToolMessage } from './codingStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const files: Record<string, Uint8Array> = {}
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  for (const key of Object.keys(files)) delete files[key]
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    fsReadBinary: vi.fn(async (path: string) => { if (path in files) return files[path].buffer; throw new Error('ENOENT') }),
    mediaShowAt: h.mediaShowAt,
  }
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
  h.openActivityFile.mockClear()
  h.mediaShowAt.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const frames = [
  { time: 0.51, timeLabel: '0:00', requested: 0.5, path: '/ws/.cooperate/frames/c1/colors 0-00-00.png', width: 320, height: 180, cue: { index: 0, speaker: 'Sam', text: 'The picture is red', line: 4 } },
  { time: 2.51, timeLabel: '0:02', requested: 2.5, path: '/ws/.cooperate/frames/c1/colors 0-00-02.png', width: 320, height: 180, cue: null },
  { time: 4.51, timeLabel: '0:04', requested: 4.5, path: '/ws/.cooperate/frames/c1/colors 0-00-04.png', width: 320, height: 180, cue: null },
]
const message = (extra: Partial<ToolMessage> = {}): ToolMessage => ({
  type: 'tool', id: 'm1', toolCallId: 't1', name: 'media_frame', args: { path: 'rec/colors.mp4', at: [0.5, 2.5, 4.5] }, status: 'success',
  result: JSON.stringify({ frames, transcriptPath: '/ws/rec/colors.vtt' }), ...extra,
})

async function mount(msg: ToolMessage) {
  await act(async () => {
    root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws"><MediaFramesRow msg={msg} /></ActivityNavigationProvider>)
  })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

describe('frames row (REQ-025)', () => {
  it('T-I-024 a finished call shows the row and one thumbnail per frame with its time, 21px in', async () => {
    for (const frame of frames) files[frame.path] = new Uint8Array([1, 2, 3])
    await mount(message())
    expect(host.textContent).toContain('Captured 3 frames')
    expect(host.textContent).toContain('colors.mp4')
    const strip = host.querySelector('[data-frame-strip]') as HTMLElement
    expect(strip.style.marginLeft).toBe('21px')
    const thumbs = [...strip.querySelectorAll('[data-frame-thumbnail]')] as HTMLElement[]
    expect(thumbs.map(t => t.querySelector('[data-frame-time]')!.textContent)).toStrictEqual(['0:00', '0:02', '0:04'])
    expect(thumbs[0].style.width).toBe('106px')
    expect(thumbs[0].className).toContain('rounded-[8px]')
  })

  it('T-I-024 a thumbnail opens its PNG; the subject opens the media at the first frame\'s time', async () => {
    for (const frame of frames) files[frame.path] = new Uint8Array([1])
    await mount(message())
    act(() => (host.querySelectorAll('[data-frame-thumbnail]')[1] as HTMLButtonElement).click())
    expect(h.openActivityFile).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws' }), frames[1].path)
    act(() => (host.querySelector('.activity-subject') as HTMLElement).click())
    // Through main, so a player open in another window is used there.
    expect(h.mediaShowAt).toHaveBeenCalledWith('ws', 'rec/colors.mp4', 0.51)
  })

  it('T-I-024 a panelId call names the media from the result, with a working link', async () => {
    for (const frame of frames) files[frame.path] = new Uint8Array([1])
    await mount(message({ args: { panelId: 'doc-1', at: [0.5] }, result: JSON.stringify({ path: '/ws/rec/colors.mp4', frames, transcriptPath: null }) }))
    expect(host.querySelector('.activity-subject')!.textContent).toBe('colors.mp4')
    act(() => (host.querySelector('.activity-subject') as HTMLElement).click())
    expect(h.mediaShowAt).toHaveBeenCalledWith('ws', '/ws/rec/colors.mp4', 0.51)
  })

  it('T-I-024 a frame file that is gone is left out, with no broken image; the row text is unchanged', async () => {
    files[frames[0].path] = new Uint8Array([1])
    files[frames[2].path] = new Uint8Array([1])
    await mount(message())
    expect(host.querySelectorAll('[data-frame-thumbnail]')).toHaveLength(2)
    expect(host.textContent).toContain('Captured 3 frames')
  })

  it('T-I-024 the row shows no paths and no transcript text', async () => {
    for (const frame of frames) files[frame.path] = new Uint8Array([1])
    await mount(message())
    expect(host.textContent).not.toContain('/ws/')
    expect(host.textContent).not.toContain('.png')
    expect(host.textContent).not.toContain('The picture is red')
    expect(host.textContent).not.toContain('colors.vtt')
  })

  it('T-I-024 while running it shows the running verb and no strip', async () => {
    await mount(message({ status: 'running', result: undefined }))
    expect(host.textContent).toContain('Capturing')
    expect(host.querySelector('[data-frame-strip]')).toBeNull()
  })

  it('T-I-024 the frames are found in a result that also holds image placeholders', () => {
    expect(parseFrameResult(`[image]\n[image]\n${JSON.stringify({ frames, transcriptPath: null })}`).frames).toHaveLength(3)
    expect(parseFrameResult('not json').frames).toStrictEqual([])
  })
})
