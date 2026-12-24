// @vitest-environment jsdom
// PPTX Presentations — the agent's rendered slides in the chat (REQ-017 AC3–AC6).
// Test Plan: pptx-presentations §4.5
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ openActivityFile: vi.fn(async () => {}) }))
vi.mock('./activityNavigation', async (importOriginal) => ({ ...(await importOriginal<typeof import('./activityNavigation')>()), openActivityFile: h.openActivityFile }))

import { SlideImagesRow, parseSlideImages } from './SlideImagesRow'
import { ToolActivityRow } from './ToolActivityRow'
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
  }
  URL.createObjectURL = vi.fn(() => 'blob:slide')
  URL.revokeObjectURL = vi.fn()
  h.openActivityFile.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const SCRIPT = 'const s = deck.slides[1]; s.title = "Quarterly"; console.log("LOG-LINE-42")'
const slides = [
  { slide: 1, path: '.cooperate/slides/chat-1/Deck-1.png', width: 1600, height: 900 },
  { slide: 2, path: '/ws/.cooperate/slides/chat-1/Deck-2.png', width: 1600, height: 900 },
  { slide: 3, error: 'There is no slide 3.' },
  { slide: 5, path: '/ws/.cooperate/slides/chat-1/Deck-5.png', width: 1600, height: 900 },
]
const fullPaths = ['/ws/.cooperate/slides/chat-1/Deck-1.png', '/ws/.cooperate/slides/chat-1/Deck-2.png', '/ws/.cooperate/slides/chat-1/Deck-5.png']
const json = JSON.stringify({ deck: '/ws/Deck.pptx', slides, warnings: ['LOG-LINE-42'] })
const message = (extra: Partial<ToolMessage> = {}): ToolMessage => ({
  type: 'tool', id: 'm1', toolCallId: 't1', name: 'pptx_render', args: { path: 'Deck.pptx', slides: [1, 2, 3, 5], script: SCRIPT }, status: 'success',
  result: json, ...extra,
})

async function mount(node: React.ReactElement) {
  await act(async () => {
    root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws">{node}</ActivityNavigationProvider>)
  })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

describe('SlideImagesRow — parseSlideImages (REQ-017)', () => {
  it('T-I-007 reads the slides from a JSON result, or from the JSON part after image placeholders, skipping slides with errors', () => {
    const expected = [{ slide: 1, path: slides[0].path }, { slide: 2, path: slides[1].path }, { slide: 5, path: slides[3].path }]
    expect(parseSlideImages(json)).toStrictEqual(expected)
    expect(parseSlideImages(['[image]', '[image]', '[image]', json].join('\n'))).toStrictEqual(expected)
  })

  it('T-I-007 an unparsable or empty result has no slides', () => {
    expect(parseSlideImages(undefined)).toStrictEqual([])
    expect(parseSlideImages('Rendered.')).toStrictEqual([])
    expect(parseSlideImages('{ not json')).toStrictEqual([])
    expect(parseSlideImages(JSON.stringify({ deck: '/ws/Deck.pptx' }))).toStrictEqual([])
  })
})

describe('SlideImagesRow — the row (REQ-017)', () => {
  it('T-I-007 shows the one-line row and one thumbnail per rendered slide labelled "Slide N"', async () => {
    for (const path of fullPaths) files[path] = new Uint8Array([1, 2, 3])
    await mount(<SlideImagesRow msg={message()} />)
    expect(host.textContent).toContain('Rendered')
    expect(host.textContent).toContain('Deck.pptx')
    expect(host.querySelector('[data-activity-meta]')!.textContent).toBe('3 slides')
    const strip = host.querySelector('[data-slide-strip]') as HTMLElement
    expect(strip.style.marginLeft).toBe('21px')
    const thumbs = [...strip.querySelectorAll('[data-frame-thumbnail]')] as HTMLElement[]
    expect(thumbs.map(thumb => thumb.querySelector('[data-frame-time]')!.textContent)).toStrictEqual(['Slide 1', 'Slide 2', 'Slide 5'])
    expect(window.electronAPI.fsReadBinary).toHaveBeenCalledWith(fullPaths[0], 'ws')
  })

  it('T-I-007 a slide whose image file is gone shows no thumbnail (no broken image)', async () => {
    files[fullPaths[0]] = new Uint8Array([1])
    files[fullPaths[2]] = new Uint8Array([1])
    await mount(<SlideImagesRow msg={message()} />)
    const labels = [...host.querySelectorAll('[data-frame-thumbnail] [data-frame-time]')].map(el => el.textContent)
    expect(labels).toStrictEqual(['Slide 1', 'Slide 5'])
  })

  it('T-I-007 an unparsable result shows the plain row with no strip; a running call shows no strip yet', async () => {
    await mount(<SlideImagesRow msg={message({ result: 'Rendered three slides.' })} />)
    expect(host.querySelector('[data-slide-images-row]')).not.toBeNull()
    expect(host.textContent).toContain('Deck.pptx')
    expect(host.querySelector('[data-slide-strip]')).toBeNull()
    for (const path of fullPaths) files[path] = new Uint8Array([1])
    await mount(<SlideImagesRow msg={message({ status: 'running' })} />)
    expect(host.textContent).toContain('Rendering')
    expect(host.querySelector('[data-slide-strip]')).toBeNull()
  })

  it('T-I-008 clicking a thumbnail opens its PNG by full path; no row text has the script or log lines', async () => {
    for (const path of fullPaths) files[path] = new Uint8Array([1])
    await mount(<SlideImagesRow msg={message()} />)
    const thumbs = [...host.querySelectorAll('[data-frame-thumbnail]')] as HTMLButtonElement[]
    act(() => thumbs[0].click())
    act(() => thumbs[2].click())
    expect(h.openActivityFile.mock.calls.map(call => (call as unknown[])[1])).toStrictEqual([fullPaths[0], fullPaths[2]])
    expect(h.openActivityFile).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', rootPath: '/ws' }), fullPaths[0])
    expect(host.textContent).not.toContain('Quarterly')
    expect(host.textContent).not.toContain('LOG-LINE-42')
    expect(host.textContent).not.toContain('.cooperate/slides')
  })
})

describe('ToolActivityRow — a failed deck call (REQ-017 AC1)', () => {
  it('T-U-074 shows the failed verb and the reason, without the pptx/<code> prefix', async () => {
    const failed = (name: string, error: string): ToolMessage => ({ type: 'tool', id: name, toolCallId: name, name, args: { path: 'Deck.pptx', script: SCRIPT }, status: 'error', error })
    await mount(<ToolActivityRow msg={failed('pptx_run', 'pptx/locked: Deck.pptx is open in PowerPoint. Close it and try again.\nat worker.ts:12')} />)
    expect(host.querySelector('[data-activity-failed]')).not.toBeNull()
    expect(host.textContent).toContain('Edit failed')
    expect(host.querySelector('[data-activity-meta]')!.textContent).toBe('Deck.pptx is open in PowerPoint. Close it and try again.')
    expect(host.textContent).not.toContain('pptx/locked')
    expect(host.textContent).not.toContain('worker.ts')
    expect(host.textContent).not.toContain('Quarterly')

    await mount(<ToolActivityRow msg={failed('pptx_pdf', 'pptx/no-office: Saving as PDF needs PowerPoint or LibreOffice.')} />)
    expect(host.textContent).toContain('Save failed')
    expect(host.querySelector('[data-activity-meta]')!.textContent).toBe('Saving as PDF needs PowerPoint or LibreOffice.')

    // Any other error keeps its text.
    await mount(<ToolActivityRow msg={failed('pptx_outline', 'ENOENT: no such file')} />)
    expect(host.textContent).toContain('Read failed')
    expect(host.querySelector('[data-activity-meta]')!.textContent).toBe('ENOENT: no such file')
  })

  it('T-U-074 a failed render row shows the same reason, with no thumbnails', async () => {
    await mount(<SlideImagesRow msg={message({ status: 'error', result: undefined, error: 'pptx/bad-slide: There is no slide 9.' })} />)
    expect(host.textContent).toContain('Render failed')
    expect(host.textContent).toContain('There is no slide 9.')
    expect(host.textContent).not.toContain('pptx/bad-slide')
    expect(host.querySelector('[data-slide-strip]')).toBeNull()
  })
})
