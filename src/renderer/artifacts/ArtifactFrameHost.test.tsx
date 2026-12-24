// @vitest-environment jsdom
// The frame box's own failures (Artifacts REQ-006.2): the frame page not
// loading, its process dying, or never answering. Each reaches the viewer as a
// `load` error. The <webview> is a plain element here; its events are fired by hand.
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ARTIFACT_FRAME_CHANNEL, type FrameToViewer } from '../../shared/artifacts'
import { ArtifactFrameHost, FRAME_LOAD_TIMEOUT_MS, type FrameHostHandle } from './ArtifactFrameHost'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const theme = { type: 'dark' as const, vars: {} }
const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
let messages: FrameToViewer[]
let sent: Array<{ type: string }>
const handle = createRef<FrameHostHandle>()

function recordFrameMessage(channel: string, message: { type: string }) {
  if (channel === ARTIFACT_FRAME_CHANNEL) sent.push(message)
}

function mount(hash = 'h1') {
  act(() => { root.render(<ArtifactFrameHost ref={handle} kind="jsx" text={`text ${hash}`} hash={hash} theme={theme} onMessage={message => messages.push(message)} />) })
  const webview = host.querySelector('webview') as HTMLElement & { send?: unknown; reload?: unknown }
  webview.send ??= recordFrameMessage
  webview.reload ??= vi.fn()
  return webview
}
function fire(webview: HTMLElement, name: string, detail: Record<string, unknown> = {}) {
  act(() => { webview.dispatchEvent(Object.assign(new Event(name), detail)) })
}
const reply = (webview: HTMLElement, message: FrameToViewer) => fire(webview, 'ipc-message', { channel: ARTIFACT_FRAME_CHANNEL, args: [message] })

beforeEach(() => { vi.useFakeTimers(); messages = []; sent = [] })
afterEach(() => { act(() => root.unmount()); root = createRoot(host); vi.useRealTimers() })

describe('T-U-016: a frame that fails to load or crashes', () => {
  it('reports a failed load of the frame page as a load error', () => {
    const webview = mount()
    fire(webview, 'did-fail-load', { errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', isMainFrame: true })
    expect(messages).toStrictEqual([{ type: 'error', kind: 'load', message: "The artifact's frame failed to load: ERR_FILE_NOT_FOUND" }])
  })

  it('ignores an aborted load (a reload) and a failed sub-resource', () => {
    const webview = mount()
    fire(webview, 'did-fail-load', { errorCode: -3, errorDescription: 'ERR_ABORTED', isMainFrame: true })
    fire(webview, 'did-fail-load', { errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', isMainFrame: false })
    expect(messages).toStrictEqual([])
  })

  it('reports the frame\'s process dying as a load error, but not a clean exit', () => {
    const webview = mount()
    fire(webview, 'render-process-gone', { details: { reason: 'clean-exit' } })
    expect(messages).toStrictEqual([])
    fire(webview, 'render-process-gone', { details: { reason: 'oom' } })
    expect(messages).toStrictEqual([{ type: 'error', kind: 'load', message: "The artifact's frame stopped working (oom)" }])
  })

  it('reports a frame that never answers after it was sent the artifact', () => {
    const webview = mount()
    fire(webview, 'dom-ready')
    expect(sent.map(message => message.type)).toStrictEqual(['theme', 'source'])
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS - 1) })
    expect(messages).toStrictEqual([])
    act(() => { vi.advanceTimersByTime(1) })
    expect(messages).toStrictEqual([{ type: 'error', kind: 'load', message: "The artifact's frame did not answer within 5 seconds" }])
  })

  it('reports a frame page that never gets as far as dom-ready, and a reloaded one the same way', () => {
    mount()
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS - 1) })
    expect(messages).toStrictEqual([])
    act(() => { vi.advanceTimersByTime(1) })
    expect(messages).toStrictEqual([{ type: 'error', kind: 'load', message: "The artifact's frame did not answer within 5 seconds" }])
    messages = []
    act(() => { handle.current!.reload() })
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS) })
    expect(messages).toStrictEqual([{ type: 'error', kind: 'load', message: "The artifact's frame did not answer within 5 seconds" }])
  })

  it('a new version after a failed load or a dead process reloads the page, and the fresh page is sent that version', () => {
    const webview = mount()
    fire(webview, 'dom-ready')
    fire(webview, 'did-fail-load', { errorCode: -2, errorDescription: 'ERR_FAILED', isMainFrame: true })
    sent = []
    mount('h2')
    expect(webview.reload).toHaveBeenCalledTimes(1)
    expect(sent).toStrictEqual([])
    fire(webview, 'dom-ready')
    expect(sent).toStrictEqual([expect.objectContaining({ type: 'theme' }), { type: 'source', kind: 'jsx', text: 'text h2' }])
    reply(webview, { type: 'ready' })
    fire(webview, 'render-process-gone', { details: { reason: 'crashed' } })
    mount('h3')
    expect(webview.reload).toHaveBeenCalledTimes(2)
    // A frame that only timed out is alive: it is sent the new version, not reloaded.
    fire(webview, 'dom-ready')
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS) })
    sent = []
    mount('h4')
    expect(webview.reload).toHaveBeenCalledTimes(2)
    expect(sent).toStrictEqual([{ type: 'source', kind: 'jsx', text: 'text h4' }])
  })

  it('a new version after the page timed out before dom-ready reloads the page, waits again, and the fresh page is sent that version', () => {
    const webview = mount()
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS) })
    expect(messages).toHaveLength(1)
    messages = []
    mount('h2')
    expect(webview.reload).toHaveBeenCalledTimes(1)
    expect(sent).toStrictEqual([])
    // A fresh wait: a page that stalls again is reported again, once.
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS - 1) })
    expect(messages).toStrictEqual([])
    act(() => { vi.advanceTimersByTime(1) })
    expect(messages).toStrictEqual([{ type: 'error', kind: 'load', message: "The artifact's frame did not answer within 5 seconds" }])
    // The next version reloads once more; this time the page comes up and gets it.
    mount('h3')
    expect(webview.reload).toHaveBeenCalledTimes(2)
    fire(webview, 'dom-ready')
    expect(sent).toStrictEqual([expect.objectContaining({ type: 'theme' }), { type: 'source', kind: 'jsx', text: 'text h3' }])
    reply(webview, { type: 'ready' })
    // Now alive: a later version is sent in place.
    mount('h4')
    expect(webview.reload).toHaveBeenCalledTimes(2)
    expect(sent.at(-1)).toStrictEqual({ type: 'source', kind: 'jsx', text: 'text h4' })
  })

  it('the same version again after a page timeout does nothing: only a new version starts a fresh page', () => {
    const webview = mount()
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS) })
    mount('h1')
    expect(webview.reload).not.toHaveBeenCalled()
  })

  it('T-U-061: a page that reloads by itself is sent the source again with the latest unsent changes', () => {
    const show = (restore?: { value: unknown }) => act(() => { root.render(<ArtifactFrameHost ref={handle} kind="jsx" text="text h1" hash="h1" theme={theme} restore={restore} onMessage={message => messages.push(message)} />) })
    show()
    const webview = host.querySelector('webview') as HTMLElement & { send?: unknown }
    webview.send = recordFrameMessage
    fire(webview, 'dom-ready')
    expect(sent.at(-1)).toStrictEqual({ type: 'source', kind: 'jsx', text: 'text h1' })
    reply(webview, { type: 'ready' })
    // The user changes something; nothing is sent into a running frame for it.
    sent = []
    show({ value: { done: [2] } })
    expect(sent).toStrictEqual([])
    // The guest page starts again (its element moved, the guest reloaded itself).
    fire(webview, 'dom-ready')
    expect(sent).toStrictEqual([expect.objectContaining({ type: 'theme' }), { type: 'source', kind: 'jsx', text: 'text h1', data: { done: [2] } }])
    // With nothing unsent it starts from the file's data block.
    sent = []
    show()
    fire(webview, 'dom-ready')
    expect(sent.at(-1)).toStrictEqual({ type: 'source', kind: 'jsx', text: 'text h1' })
  })

  it('T-E-035: unsent changes handed back go in with the source, so the artifact starts from them', () => {
    act(() => { root.render(<ArtifactFrameHost ref={handle} kind="html" text="page" hash="h1" theme={theme} restore={{ value: { done: [1] } }} onMessage={message => messages.push(message)} />) })
    const webview = host.querySelector('webview') as HTMLElement & { send?: unknown }
    webview.send = recordFrameMessage
    fire(webview, 'dom-ready')
    expect(sent.at(-1)).toStrictEqual({ type: 'source', kind: 'html', text: 'page', data: { done: [1] } })
  })

  it('does not time out once the frame answered ready, or answered with its own error', () => {
    const webview = mount()
    fire(webview, 'dom-ready')
    reply(webview, { type: 'ready' })
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS * 2) })
    expect(messages).toStrictEqual([{ type: 'ready' }])

    mount('h2')
    reply(webview, { type: 'error', kind: 'compile', message: 'Unexpected token', line: 3 })
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS * 2) })
    expect(messages).toHaveLength(2)
  })

  it('a new version restarts the wait; a reload waits for the page again; an unmount stops it', () => {
    const webview = mount()
    fire(webview, 'dom-ready')
    reply(webview, { type: 'ready' })
    mount('h2')
    expect(sent.filter(message => message.type === 'source')).toHaveLength(2)
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS) })
    expect(messages.at(-1)).toMatchObject({ type: 'error', kind: 'load' })

    messages = []
    mount('h3')
    act(() => { handle.current!.reload() })
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS - 1) })
    fire(webview, 'dom-ready')
    reply(webview, { type: 'ready' })
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS * 2) })
    expect(messages).toStrictEqual([{ type: 'ready' }])

    messages = []
    fire(webview, 'dom-ready')
    act(() => root.unmount())
    root = createRoot(host)
    act(() => { vi.advanceTimersByTime(FRAME_LOAD_TIMEOUT_MS * 2) })
    expect(messages).toStrictEqual([])
  })
})

describe('T-U-060: ⌘⇧⏎ pressed inside the frame', () => {
  const api = window as unknown as { electronAPI?: { onArtifactSendKey(callback: (payload: { webContentsId: number }) => void): () => void } }
  let report: ((payload: { webContentsId: number }) => void) | null
  const off = vi.fn()
  beforeEach(() => { report = null; off.mockReset(); api.electronAPI = { onArtifactSendKey: callback => { report = callback; return off } } })
  afterEach(() => { delete api.electronAPI })

  it('is replayed on the frame\'s own element, so the viewer around it hears it; another frame\'s key is not', () => {
    const webview = mount() as HTMLElement & { getWebContentsId?: () => number }
    webview.getWebContentsId = () => 42
    const heard: KeyboardEvent[] = []
    const listen = (event: Event) => { heard.push(event as KeyboardEvent) }
    host.addEventListener('keydown', listen, true)
    act(() => { report!({ webContentsId: 7 }) })
    expect(heard).toStrictEqual([])
    act(() => { report!({ webContentsId: 42 }) })
    host.removeEventListener('keydown', listen, true)
    expect(heard).toHaveLength(1)
    expect(heard[0]).toMatchObject({ key: 'Enter', shiftKey: true, metaKey: true })
    expect(heard[0].target).toBe(webview)
  })

  it('does nothing for a frame that is not attached yet, and stops listening when the viewer goes', () => {
    const webview = mount() as HTMLElement & { getWebContentsId?: () => number }
    webview.getWebContentsId = () => { throw new Error('The WebView must be attached to the DOM') }
    const listen = vi.fn()
    host.addEventListener('keydown', listen, true)
    act(() => { report!({ webContentsId: 42 }) })
    host.removeEventListener('keydown', listen, true)
    expect(listen).not.toHaveBeenCalled()
    act(() => root.unmount())
    root = createRoot(host)
    expect(off).toHaveBeenCalledTimes(1)
  })
})
