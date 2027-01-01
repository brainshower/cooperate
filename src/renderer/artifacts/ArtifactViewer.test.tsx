// @vitest-environment jsdom
// Artifacts REQ-006 viewer states (T-U-015 – T-U-018, T-U-065), with a
// stand-in for the webview so the frame's messages can be driven directly.
import React, { act, forwardRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactSendResult, ArtifactViewResult, FrameToViewer } from '../../shared/artifacts'
import type { FrameHostProps } from './ArtifactFrameHost'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
// The creator chat's rules (open, closed, deleted) are creatorChat.test.ts's; here it is a stand-in.
const chat = vi.hoisted(() => ({ deliver: vi.fn(async (_target: unknown, _text: string) => true), exists: true, open: vi.fn(async () => true), ready: vi.fn(async (_target: unknown): Promise<string | null> => 'actor-chat') }))
vi.mock('./creatorChat', () => ({ deliverToCreatorChat: chat.deliver, readyCreatorChat: chat.ready, creatorChatOf: (_ws: string, id: string | null) => (id && chat.exists ? { id: 'c1' } : undefined), openCreatorChat: chat.open }))

import { ArtifactViewer } from './ArtifactViewer'
import { panelMenu, showPanelMenu } from '../panels/panelMenu'
import { usePanelReloads } from '../panels/panelReload'
import { useAppStore } from '../stores/appStore'
import { useMissingArtifactPanels } from './missingPanels'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { UnsentChangesHost } from './UnsentChangesDialog'
import { confirmCloseUnsentArtifacts, useUnsentChanges } from './unsentChanges'
import { applyTheme } from '../lib/themeManager'
import { receiveViewerChanges, useViewerChanges } from './viewerChanges'
import { useFixRequests } from './fixRequests'
import { ArtifactFrameHost } from './ArtifactFrameHost'
import { useActivePanelStore } from '../lib/activePanel'

const frame: { props: FrameHostProps | null; send(message: FrameToViewer): void; fails(message: FrameToViewer): Promise<void>; reloads: number; mounts: number } = {
  props: null, reloads: 0, mounts: 0, send(message) { act(() => { this.props!.onMessage(message) }) },
  /** Fails, and fails again once the viewer has reloaded it by itself (ArtifactViewer.loading.test.tsx). */
  async fails(message) { for (let load = 0; load < 2; load++) await act(async () => { this.props!.onMessage(message) }) },
}
const FakeFrame = forwardRef<{ reload(): void }, FrameHostProps>(function FakeFrame(props, ref) {
  // Only the latest props matter: a restore is what the frame is sent with its source.
  frame.props = props
  React.useEffect(() => { frame.mounts++ }, [])
  React.useImperativeHandle(ref, () => ({ reload() { frame.reloads++ } }))
  return <div data-fake-frame={props.hash} />
})

let view: ArtifactViewResult
let changed: ((payload: { workspaceId: string; id: string }) => void) | null
const changeListeners = new Set<(payload: { workspaceId: string; id: string }) => void>()
let menuChoice: string | null
let shownPanel = 'viewer-1'
/** The ⋯ menu lives on the viewer's tab; the viewer offers it through panelMenu. */
const more = () => showPanelMenu(shownPanel)
const hasMore = () => !!panelMenu(shownPanel)
/** The viewer is named by its label, as its tab is. */
const shownLabel = () => host.querySelector('[data-artifact-viewer]')!.getAttribute('aria-label')
const showContextMenu = vi.fn(async () => menuChoice)
const sendChanges = vi.fn(async (_request: { baseline: unknown; data: unknown; note?: string | null }): Promise<ArtifactSendResult> => ({ ok: true, sentAt: '2026-11-11T14:02:00.000Z' }))
const unsentState = vi.fn()
const ready = (text = 'export default () => <p>A</p>', hash = 'h1') => ({ text, hash, at: '2026-11-11T10:00:00Z' })
const artifact = (overrides: Partial<Extract<ArtifactViewResult, { ok: true }>['artifact']> = {}): ArtifactViewResult => ({ ok: true, artifact: {
  id: 'art_1a2b3c', label: 'Vendor comparison', kind: 'jsx', folder: '.cooperate/artifacts/vendor-comparison', filePath: '/ws/.cooperate/artifacts/vendor-comparison/artifact.jsx',
  creatorChat: 'actor-chat', kept: false, size: null, ready: ready(), ...overrides } })

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
async function render(panelId = 'viewer-1') {
  shownPanel = panelId
  await act(async () => { root.render(<><ArtifactViewer workspaceId="ws" panelId={panelId} artifactId="art_1a2b3c" FrameHost={FakeFrame} /><UnsentChangesHost /></>) })
}
const status = () => host.querySelector('[data-artifact-viewer]')!.getAttribute('data-artifact-status')
const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent === text)

beforeEach(() => {
  view = artifact(); changed = null; changeListeners.clear(); menuChoice = null; frame.props = null; frame.reloads = 0; frame.mounts = 0
  chat.ready.mockClear(); chat.ready.mockResolvedValue('actor-chat'); sendChanges.mockReset(); sendChanges.mockResolvedValue({ ok: true, sentAt: '2026-11-11T14:02:00.000Z' }); unsentState.mockClear()
  useUnsentChanges.setState({ viewers: {}, prompt: null })
  useViewerChanges.setState({ panels: {} })
  useFixRequests.setState({ asked: {}, sending: {} }); window.localStorage.clear()
  useAppStore.setState({ workspaces: [] } as never)
  chat.deliver.mockClear(); chat.deliver.mockResolvedValue(true); chat.exists = true; chat.open.mockClear(); showContextMenu.mockClear()
  useTransientNoticeStore.setState({ notice: null })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    artifactView: vi.fn(async () => view),
    artifactSetSize: vi.fn(async () => undefined),
    // Every listener hears a change, as in the app: each viewer, and the window's unsent-changes host.
    onArtifactChanged: vi.fn((callback: NonNullable<typeof changed>) => {
      changeListeners.add(callback)
      changed = payload => { for (const listener of [...changeListeners]) listener(payload) }
      return () => { changeListeners.delete(callback) }
    }),
    showContextMenu,
    artifactRename: vi.fn(async () => ({ ok: true, label: 'x' })),
    artifactDelete: vi.fn(async () => ({ ok: true })),
    artifactSendChanges: sendChanges,
    artifactUnsentState: unsentState,
  }
})
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })

describe('writing state', () => {
  it('T-U-015: no ready version shows the writing outline with no text', async () => {
    view = artifact({ ready: null })
    await render()
    expect(status()).toBe('writing')
    const body = host.querySelector('[data-artifact-state="writing"]')!
    expect(body.textContent).toBe('')
    expect(body.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Writing')
    expect(host.querySelector('[data-fake-frame]')).toBeNull()
  })

  it('T-U-065: the outline pulses only when motion is allowed and holds at 0.7 otherwise', async () => {
    view = artifact({ ready: null })
    await render()
    const outline = host.querySelector('[data-artifact-outline]')!.className
    expect(outline).toContain('motion-safe:animate-[artifact-pulse_1.6s_ease-in-out_infinite]')
    expect(outline).toContain('motion-reduce:opacity-70')
    expect(outline).not.toMatch(/(^|\s)animate-/)
  })

  it('the first ready version replaces the writing state', async () => {
    view = artifact({ ready: null })
    await render()
    view = artifact()
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(host.querySelector('[data-fake-frame="h1"]')).not.toBeNull()
  })
})

describe('broken state', () => {
  it('T-U-016: a compile error shows the title, Ask the agent to fix, and Show error with message and line', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token', line: 14 })
    expect(status()).toBe('broken')
    expect(host.textContent).toContain("This artifact didn't load")
    expect(button('Ask the agent to fix')).toBeDefined()
    expect(host.querySelector('[data-artifact-error]')).toBeNull()
    act(() => { button('Show error')!.click() })
    expect(host.querySelector('[data-artifact-error]')!.textContent).toBe('Unexpected token\nLine 14')
    expect(button('Hide error')).toBeDefined()
    act(() => { button('Hide error')!.click() })
    expect(host.querySelector('[data-artifact-error]')).toBeNull()
  })

  it('T-U-016: an error without a line shows the message only', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'module', message: 'module not available: d3' })
    act(() => { button('Show error')!.click() })
    expect(host.querySelector('[data-artifact-error]')!.textContent).toBe('module not available: d3')
  })

  it('T-U-016: Ask the agent to fix sends the plain-words message to the creator chat and disables itself until the next version', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token', line: 14 })
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendor comparison', creatorChat: 'actor-chat' },
      "Vendor comparison didn't load: Unexpected token at line 14. Please fix it.")
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    expect(useTransientNoticeStore.getState().notice).toBeNull()
    view = artifact({ ready: ready('fixed', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(status()).toBe('pending')
    await frame.fails({ type: 'error', kind: 'render', message: 'Still broken' })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
  })

  it('T-U-016: when the message could not be sent, one notice says so and the button stays enabled', async () => {
    chat.deliver.mockResolvedValue(false)
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: "Couldn't send the message" })
    // The next press sends again, and only then does the button go quiet.
    chat.deliver.mockResolvedValue(true)
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(2)
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
  })

  it('T-U-016: an artifact with no creator chat still sends: the message goes to a new chat', async () => {
    view = artifact({ creatorChat: null })
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledWith(expect.objectContaining({ creatorChat: null }), expect.any(String))
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
  })

  it('T-U-016: a second press while the first is still sending sends nothing more', async () => {
    let finish: (sent: boolean) => void = () => {}
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click(); button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(1)
    // Disabled, not deaf, while the message is on its way (the creator chat may be reopening).
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { finish(true) })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
  })

  it('T-U-016: a delivery that fails enables the button again after it was disabled in flight', async () => {
    let finish: (sent: boolean) => void = () => {}
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { finish(false) })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ lead: "Couldn't send the message" })
  })

  it('T-U-016: a viewer reopened while the fix message is still on its way shows the button disabled, and a press sends nothing more', async () => {
    let finish: (sent: boolean) => void = () => {}
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    // Closed and opened again while the creator chat is still starting.
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(1)
    // Delivered: still disabled, now for the saved request.
    await act(async () => { finish(true) })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    expect(useFixRequests.getState().sending).toStrictEqual({})
    expect(useFixRequests.getState().asked).toStrictEqual({ 'ws:art_1a2b3c': 'h1' })
  })

  it('T-U-016: an earlier version\'s message finishing leaves a later version\'s message on its way: a reopened viewer stays disabled', async () => {
    const finish: Array<(sent: boolean) => void> = []
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish.push(resolve) }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    // The agent writes a second broken version while the first message is still on its way.
    view = artifact({ ready: ready('still broken', 'h2') })
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(2)
    expect(useFixRequests.getState().sending).toStrictEqual({ 'ws:art_1a2b3c': 'h2' })
    // The first message arrives; the second is still on its way.
    await act(async () => { finish[0](true) })
    expect(useFixRequests.getState().sending).toStrictEqual({ 'ws:art_1a2b3c': 'h2' })
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-3')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(2)
    // The second arrives: nothing is on its way and the button stays off for the saved request.
    await act(async () => { finish[1](true) })
    expect(useFixRequests.getState().sending).toStrictEqual({})
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
  })

  it('T-U-016: messages that arrive in reverse order leave the later version\'s request saved: its viewer stays disabled', async () => {
    const finish: Array<(sent: boolean) => void> = []
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish.push(resolve) }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    view = artifact({ ready: ready('still broken', 'h2') })
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    // h2's message arrives first, then h1's.
    await act(async () => { finish[1](true) })
    await act(async () => { finish[0](true) })
    expect(useFixRequests.getState().asked).toStrictEqual({ 'ws:art_1a2b3c': 'h2' })
    expect(useFixRequests.getState().sending).toStrictEqual({})
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-3')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(2)
  })

  it('T-U-016: an earlier version\'s message failing leaves a later version\'s message on its way too', async () => {
    const finish: Array<(sent: boolean) => void> = []
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish.push(resolve) }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    view = artifact({ ready: ready('still broken', 'h2') })
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    await act(async () => { finish[0](false) })
    expect(useFixRequests.getState().sending).toStrictEqual({ 'ws:art_1a2b3c': 'h2' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    // Its own failure is what brings the button back.
    await act(async () => { finish[1](false) })
    expect(useFixRequests.getState().sending).toStrictEqual({})
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
  })

  it('T-U-016: when that delivery fails, the reopened viewer\'s button comes back', async () => {
    let finish: (sent: boolean) => void = () => {}
    chat.deliver.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve }))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { finish(false) })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
    expect(useFixRequests.getState().sending).toStrictEqual({})
    expect(window.localStorage.getItem('cate.artifacts.fixAskedFor')).toBeNull()
  })

  it('T-U-016: a fix message on its way for an earlier version does not hold the button of the next one', async () => {
    chat.deliver.mockImplementation(() => new Promise<boolean>(() => {}))
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    act(() => root.unmount()); root = createRoot(host)
    view = artifact({ ready: ready('still broken', 'h2') })
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
  })

  it('T-U-016: fix requests saved by another window are kept when this window saves its own, and after a restart both hold', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    // Another window, opened earlier, asks for a fix to artifact Y: it saves the whole map it knows.
    window.localStorage.setItem('cate.artifacts.fixAskedFor', JSON.stringify({ 'ws:art_other': 'k1' }))
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(JSON.parse(window.localStorage.getItem('cate.artifacts.fixAskedFor')!)).toStrictEqual({ 'ws:art_other': 'k1', 'ws:art_1a2b3c': 'h1' })
    expect(useFixRequests.getState().asked).toStrictEqual({ 'ws:art_other': 'k1', 'ws:art_1a2b3c': 'h1' })
    // A clean-up here (the next ready version) leaves the other window's request alone too.
    window.localStorage.setItem('cate.artifacts.fixAskedFor', JSON.stringify({ 'ws:art_other': 'k1', 'ws:art_1a2b3c': 'h1', 'ws:art_third': 'm1' }))
    view = artifact({ ready: ready('still broken', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(JSON.parse(window.localStorage.getItem('cate.artifacts.fixAskedFor')!)).toStrictEqual({ 'ws:art_other': 'k1', 'ws:art_third': 'm1' })
  })

  it('T-U-016: a fix asked for in another window disables the button here as it is saved, and its clean-up enables it', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
    const savedElsewhere = (asked: Record<string, string>, key: string | null = 'cate.artifacts.fixAskedFor') => act(() => {
      window.localStorage.setItem('cate.artifacts.fixAskedFor', JSON.stringify(asked))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    })
    savedElsewhere({ 'ws:art_1a2b3c': 'h1' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).not.toHaveBeenCalled()
    // Another key changing is not ours to follow; storage cleared as a whole is.
    act(() => { window.localStorage.clear(); window.dispatchEvent(new StorageEvent('storage', { key: 'something.else' })) })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })) })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
  })

  it('T-U-016: saved requests that cannot be read (storage refused, or not a map) leave this window\'s own requests working', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    try {
      useFixRequests.setState({ asked: { 'ws:art_other': 'k1' } })
      await render()
      await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
      await act(async () => { button('Ask the agent to fix')!.click() })
      expect(button('Ask the agent to fix')!.disabled).toBe(true)
      expect(useFixRequests.getState().asked).toStrictEqual({ 'ws:art_other': 'k1', 'ws:art_1a2b3c': 'h1' })
    } finally { getItem.mockRestore(); setItem.mockRestore() }
    // A saved value that is not a map counts as nothing saved.
    window.localStorage.setItem('cate.artifacts.fixAskedFor', '["h1"]')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'cate.artifacts.fixAskedFor' })) })
    expect(useFixRequests.getState().asked).toStrictEqual({})
  })

  it('T-U-016: a fix asked for stays asked when the viewer is closed and reopened on the same broken version, until the next ready version', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    // Closed and opened again (a new viewer panel), still on h1 and still broken.
    act(() => root.unmount()); root = createRoot(host)
    await render('viewer-2')
    await frame.fails({ type: 'error', kind: 'compile', message: 'Unexpected token' })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(1)
    // Kept across a restart too: the request is in local storage.
    expect(JSON.parse(window.localStorage.getItem('cate.artifacts.fixAskedFor')!)).toStrictEqual({ 'ws:art_1a2b3c': 'h1' })
    // The next ready version, still broken: the button is back, and the old request is forgotten.
    view = artifact({ ready: ready('still broken', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    await frame.fails({ type: 'error', kind: 'render', message: 'Still broken' })
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
    expect(JSON.parse(window.localStorage.getItem('cate.artifacts.fixAskedFor')!)).toStrictEqual({})
  })

  it('T-U-016: a frame that fails to load shows the broken state with what happened', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'load', message: "The artifact's frame failed to load: ERR_FILE_NOT_FOUND" })
    expect(status()).toBe('broken')
    expect(host.textContent).toContain("This artifact didn't load")
    act(() => { button('Show error')!.click() })
    expect(host.querySelector('[data-artifact-error]')!.textContent).toBe("The artifact's frame failed to load: ERR_FILE_NOT_FOUND")
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver.mock.calls[0][1]).toBe("Vendor comparison didn't load: The artifact's frame failed to load: ERR_FILE_NOT_FOUND. Please fix it.")
  })

  it('T-U-016: a frame that dies after the artifact rendered shows the broken state, and Reload brings the frame back', async () => {
    await render()
    frame.send({ type: 'ready' })
    await frame.fails({ type: 'error', kind: 'load', message: "The artifact's frame stopped working (oom)" })
    expect(status()).toBe('broken')
    menuChoice = 'reload'
    await act(async () => { void more() })
    // Once by itself, once for this Reload.
    expect(frame.reloads).toBe(2)
    expect(status()).toBe('pending')
    frame.send({ type: 'ready' })
    expect(status()).toBe('ready')
    expect(host.querySelector('[data-artifact-state="broken"]')).toBeNull()
  })

  it('T-U-016: Reload on the broken state brings the frame back without asking the agent', async () => {
    await render()
    await frame.fails({ type: 'error', kind: 'load', message: "The artifact's frame stopped working (oom)" })
    expect(status()).toBe('broken')
    await act(async () => { button('Reload')!.click() })
    // Once by itself, once for this Reload.
    expect(frame.reloads).toBe(2)
    expect(status()).toBe('pending')
    frame.send({ type: 'ready' })
    expect(status()).toBe('ready')
    expect(chat.deliver).not.toHaveBeenCalled()
  })

  it('T-U-016: Reload on a lost ready copy looks for it again', async () => {
    view = artifact({ ready: null, readyLost: true })
    await render()
    await act(async () => { button('Reload')!.click() })
    expect(status()).toBe('broken')
    view = artifact()
    await act(async () => { button('Reload')!.click() })
    expect(status()).toBe('pending')
    expect(host.querySelector('[data-fake-frame]')).not.toBeNull()
  })

  it('T-U-016: with the real frame host, a new version after a failed load reloads the dead frame and shows the new version', async () => {
    vi.useFakeTimers()
    try {
      await act(async () => { root.render(<ArtifactViewer workspaceId="ws" panelId="viewer-1" artifactId="art_1a2b3c" FrameHost={ArtifactFrameHost} />) })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      const webview = host.querySelector('webview') as HTMLElement & { send: (channel: string, message: { type: string; text?: string }) => void; reload: () => void }
      const sent: Array<{ type: string; text?: string }> = []
      webview.send = (_channel, message) => { sent.push(message) }
      webview.reload = vi.fn()
      const fire = (name: string, detail: Record<string, unknown> = {}) => act(() => { webview.dispatchEvent(Object.assign(new Event(name), detail)) })
      // The reload by itself fails too.
      for (let load = 0; load < 2; load++) {
        fire('did-fail-load', { errorCode: -6, errorDescription: 'ERR_FAILED', isMainFrame: true })
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      }
      expect(webview.reload).toHaveBeenCalledTimes(1)
      expect(status()).toBe('broken')
      await act(async () => { button('Ask the agent to fix')!.click() })
      // The agent's fix arrives as a new ready version.
      view = artifact({ ready: ready('export default () => <p>Fixed</p>', 'h2') })
      await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
      expect(webview.reload).toHaveBeenCalledTimes(2)
      expect(status()).toBe('pending')
      fire('dom-ready')
      expect(sent.filter(message => message.type === 'source').map(message => message.text)).toStrictEqual(['export default () => <p>Fixed</p>'])
      fire('ipc-message', { channel: 'artifact-frame', args: [{ type: 'ready' }] })
      expect(status()).toBe('ready')
      // A fresh page that never answers is broken again after the wait, not pending for ever.
      view = artifact({ ready: ready('export default () => <p>Again</p>', 'h3') })
      await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
      // Its reload by itself waits too.
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(status()).toBe('pending')
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(status()).toBe('broken')
    } finally { vi.useRealTimers() }
  })

  it('T-U-016: a lost ready copy shows the broken state, not the writing outline', async () => {
    view = artifact({ ready: null, readyLost: true })
    await render()
    expect(status()).toBe('broken')
    expect(host.querySelector('[data-artifact-state="writing"]')).toBeNull()
    expect(host.querySelector('[data-fake-frame]')).toBeNull()
    act(() => { button('Show error')!.click() })
    expect(host.querySelector('[data-artifact-error]')!.textContent).toBe('The ready version of this artifact could not be read')
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver).toHaveBeenCalledTimes(1)
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    expect(hasMore()).toBe(true)
    // The agent shows it again: a ready version replaces the broken state.
    view = artifact({ ready: ready('again', 'h9') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(status()).toBe('pending')
  })

  it('T-U-017: an error after the first render that leaves the artifact on screen does not replace it', async () => {
    await render()
    frame.send({ type: 'ready' })
    frame.send({ type: 'error', kind: 'render', message: 'later' })
    await frame.fails({ type: 'error', kind: 'runtime', message: 'click handler threw' })
    await frame.fails({ type: 'error', kind: 'runtime', message: 'blank but only a runtime error', blank: true })
    expect(status()).toBe('ready')
    expect(host.querySelector('[data-artifact-state="broken"]')).toBeNull()
  })

  it('T-U-017: a render error that leaves nothing on screen shows the broken state with Ask the agent to fix, once per ready version', async () => {
    await render()
    frame.send({ type: 'ready' })
    await frame.fails({ type: 'error', kind: 'render', message: 'rows is undefined', blank: true })
    expect(status()).toBe('broken')
    expect(host.textContent).toContain("This artifact didn't load")
    expect(host.querySelector('[data-fake-frame="h1"]')).not.toBeNull()
    act(() => { button('Show error')!.click() })
    expect(host.querySelector('[data-artifact-error]')!.textContent).toBe('rows is undefined')
    await act(async () => { button('Ask the agent to fix')!.click() })
    expect(chat.deliver.mock.calls[0][1]).toBe("Vendor comparison didn't load: rows is undefined. Please fix it.")
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    // Reload renders the same version again; it blanks again and the button stays quiet for it.
    menuChoice = 'reload'
    await act(async () => { void more() })
    // Once by itself, once for this Reload.
    expect(frame.reloads).toBe(2)
    expect(status()).toBe('pending')
    frame.send({ type: 'ready' })
    expect(status()).toBe('ready')
    await frame.fails({ type: 'error', kind: 'render', message: 'rows is undefined', blank: true })
    expect(button('Ask the agent to fix')!.disabled).toBe(true)
    expect(chat.deliver).toHaveBeenCalledTimes(1)
  })

  it('T-U-017: after a blank render error, the next ready version replaces the broken state and can be fixed again', async () => {
    await render()
    frame.send({ type: 'ready' })
    await frame.fails({ type: 'error', kind: 'render', message: 'effect failed', blank: true })
    await act(async () => { button('Ask the agent to fix')!.click() })
    view = artifact({ ready: ready('fixed', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(status()).toBe('pending')
    frame.send({ type: 'ready' })
    expect(status()).toBe('ready')
    expect(host.querySelector('[data-artifact-state="broken"]')).toBeNull()
    await frame.fails({ type: 'error', kind: 'render', message: 'still failing', blank: true })
    expect(status()).toBe('broken')
    expect(button('Ask the agent to fix')!.disabled).toBe(false)
  })

  it('T-U-017: a runtime error before ready is only recorded', async () => {
    await render()
    frame.send({ type: 'error', kind: 'runtime', message: 'console noise' })
    expect(status()).toBe('pending')
  })
})

describe('not found and the ⋯ menu', () => {
  it('T-U-018: a deleted artifact shows the deleted text, and no ⋯', async () => {
    view = { ok: false, code: 'not-found' }
    await render('viewer-gone')
    expect(status()).toBe('not-found')
    expect(host.textContent).toContain('This artifact was deleted')
    expect(host.textContent).toContain('Ask the agent in its chat to make it again.')
    expect(hasMore()).toBe(false)
    expect(useMissingArtifactPanels.getState().ids['viewer-gone']).toBe(true)
    expect(host.querySelector('[data-artifact-state="not-found"] button')).toBeNull()
  })

  it('T-U-018: a deleted artifact keeps the label its viewer last showed, for screen readers too', async () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', panels: { 'viewer-gone': { id: 'viewer-gone', type: 'artifact', title: 'Vendor comparison' } } }] } as never)
    view = { ok: false, code: 'not-found' }
    await render('viewer-gone')
    expect(shownLabel()).toBe('Vendor comparison')
  })

  it('T-U-018: a deleted artifact whose viewer never had a label falls back to the panel\'s name', async () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', panels: { 'viewer-gone': { id: 'viewer-gone', type: 'artifact', title: '  ' } } }] } as never)
    view = { ok: false, code: 'not-found' }
    await render('viewer-gone')
    expect(shownLabel()).toBe('Artifact')
  })

  it('T-U-018: ⋯ is present in the writing and broken states', async () => {
    view = artifact({ ready: null })
    await render()
    expect(hasMore()).toBe(true)
    view = artifact()
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    frame.send({ type: 'error', kind: 'compile', message: 'x' })
    expect(hasMore()).toBe(true)
  })

  it('T-U-018: a deleted artifact whose creator chat exists keeps a ⋯ holding only Open its chat', async () => {
    view = { ok: false, code: 'not-found', label: 'Vendor comparison', creatorChat: 'actor-chat' }
    menuChoice = 'open-chat'
    await render('viewer-gone')
    expect(shownLabel()).toBe('Vendor comparison')
    await act(async () => { void more() })
    expect(showContextMenu).toHaveBeenCalledWith([{ id: 'open-chat', label: 'Open its chat' }])
    expect(chat.open).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendor comparison', creatorChat: 'actor-chat' })
  })

  it('T-U-018: a deleted artifact whose creator chat was deleted too has no ⋯', async () => {
    chat.exists = false
    view = { ok: false, code: 'not-found', label: 'Vendor comparison', creatorChat: 'actor-chat' }
    await render('viewer-gone')
    expect(hasMore()).toBe(false)
  })

  it('the ⋯ menu lists every action for a ready artifact, and Move… once it is kept', async () => {
    await render()
    frame.send({ type: 'ready' })
    await act(async () => { void more() })
    const labels = () => (showContextMenu.mock.calls.at(-1) as unknown as [Array<{ label?: string; type?: string }>])[0].map(item => item.label ?? '—')
    expect(labels()).toStrictEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    view = artifact({ kept: true, creatorChat: null })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    await act(async () => { void more() })
    expect(labels()).toStrictEqual(['Reload', 'Rename…', '—', 'Open source', 'Move…', 'Export HTML…', '—', 'Delete…'])
  })

  it('Rename… opens the dialog, and Rename renames through the registry', async () => {
    await render()
    frame.send({ type: 'ready' })
    menuChoice = 'rename'
    await act(async () => { void more() })
    const field = document.querySelector<HTMLInputElement>('[data-artifact-rename-field]')!
    expect(field.value).toBe('Vendor comparison')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Vendors, compared')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(window.electronAPI.artifactRename).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendors, compared' })
    expect(document.querySelector('[data-artifact-rename-field]')).toBeNull()
  })

  it('Delete… asks first, and deletes only when confirmed', async () => {
    await render()
    frame.send({ type: 'ready' })
    menuChoice = 'delete'
    await act(async () => { void more() })
    const dialog = () => document.querySelector('[data-confirm-dialog]')
    expect(dialog()!.querySelector('h3')!.textContent).toBe('Delete “Vendor comparison”?')
    await act(async () => { [...dialog()!.querySelectorAll('button')].find(item => item.textContent === 'Cancel')!.click() })
    expect(dialog()).toBeNull()
    expect(window.electronAPI.artifactDelete).not.toHaveBeenCalled()
    await act(async () => { void more() })
    await act(async () => { [...dialog()!.querySelectorAll('button')].find(item => item.textContent === 'Delete')!.click() })
    expect(window.electronAPI.artifactDelete).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
  })

  it('Reload re-renders the ready version', async () => {
    await render()
    frame.send({ type: 'ready' })
    menuChoice = 'reload'
    await act(async () => { void more() })
    expect(frame.reloads).toBe(1)
    expect(status()).toBe('pending')
  })

  it('the panel follows the label', async () => {
    await render()
    expect(shownLabel()).toBe('Vendor comparison')
    view = artifact({ label: 'Renamed' })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(shownLabel()).toBe('Renamed')
  })

  it('a viewer that asked before its workspace had its folder (restored at launch) loads when told the artifacts are there', async () => {
    const shown = view
    view = { ok: false, code: 'not-found' }
    await render()
    expect(status()).toBe('not-found')
    view = shown
    await act(async () => { changed!({ workspaceId: 'ws', id: '' }) })
    expect(status()).not.toBe('not-found')
    expect(shownLabel()).toBe('Vendor comparison')
    const calls = vi.mocked(window.electronAPI.artifactView).mock.calls.length
    await act(async () => { changed!({ workspaceId: 'other', id: '' }) })
    expect(vi.mocked(window.electronAPI.artifactView).mock.calls.length).toBe(calls)
  })

  it('ignores change events for other artifacts', async () => {
    await render()
    const calls = vi.mocked(window.electronAPI.artifactView).mock.calls.length
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_ffffff' }) })
    expect(vi.mocked(window.electronAPI.artifactView).mock.calls.length).toBe(calls)
  })
})

describe('copying out of the frame', () => {
  it('relays a copy from the frame to the clipboard (REQ-002.7)', async () => {
    const artifactCopyText = vi.fn(async () => true)
    ;(window.electronAPI as unknown as { artifactCopyText: typeof artifactCopyText }).artifactCopyText = artifactCopyText
    await render()
    frame.send({ type: 'copy', text: 'Copy this sentence' })
    expect(artifactCopyText).toHaveBeenCalledWith('Copy this sentence')
  })
})

// --- Sending changes back (REQ-028 – REQ-030) ---------------------------------------

const checklist = (done: number[] = [0, 1]) => ({ title: 'Launch checklist', tasks: Array.from({ length: 8 }, (_, index) => ({ id: `t${index + 1}`, done: done.includes(index) })) })
const strip = () => host.querySelector<HTMLElement>('[data-pending-strip]')
const stripButton = (text: string) => [...strip()!.querySelectorAll('button')].find(item => item.textContent === text)!
const unsentDialog = () => document.querySelector<HTMLElement>('[data-artifact-unsent-dialog]')
const dialogButton = (text: string) => [...unsentDialog()!.querySelectorAll('button')].find(item => item.textContent === text)!
/** A version rendered: the frame reports its data block, then ready. */
function rendered(data: unknown = checklist()) { frame.send({ type: 'data', value: data, initial: true }); frame.send({ type: 'ready' }) }
const report = (data: unknown) => frame.send({ type: 'data', value: data })
const openMenu = (choice: string) => act(async () => { menuChoice = choice; void more() })
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('what counts as a change (REQ-028)', () => {
  it('T-U-002: the viewer holds only the frame, with no header of its own (its tab names it), and the strip below it while there are changes', async () => {
    await render()
    rendered()
    const viewer = host.querySelector('[data-artifact-viewer]')!
    expect([...viewer.children].map(child => child.tagName)).toStrictEqual(['DIV'])
    expect(viewer.querySelector('header')).toBeNull()
    expect(viewer.children[0].className).toBe('relative min-h-0 flex-1')
    expect([...viewer.children[0].children].map(child => child.hasAttribute('data-fake-frame'))).toStrictEqual([true])
    report(checklist([0, 1, 4]))
    expect([...viewer.children].map(child => child.tagName)).toStrictEqual(['DIV', 'DIV'])
    // The strip is a sibling below the frame's box, never over it: the box shrinks to make room.
    expect(viewer.children[1]).toBe(strip())
    expect(strip()!.className).toContain('shrink-0')
    expect(strip()!.className).not.toMatch(/absolute|fixed/)
    expect(viewer.className).toContain('flex-col')
    expect(strip()!.textContent).toBe('Changes since the agent last looked' + 'Release')
    expect(stripButton('Release').style.background).toBe('var(--panel-artifact)')
  })

  it('T-U-059: a version that has just rendered has no changes, with or without a data block', async () => {
    await render()
    rendered()
    expect(strip()).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('T-U-059: an artifact with no data block never shows the strip, whatever its frame reports', async () => {
    await render()
    frame.send({ type: 'ready' })
    report({ anything: true }); report(checklist([3]))
    expect(strip()).toBeNull()
  })

  it('T-U-059: switching a tab or hovering inside the artifact reports nothing new, and is no change', async () => {
    await render()
    rendered()
    // What a re-render of the artifact reports: the same data, as a new object, keys in another order.
    report(checklist())
    report({ tasks: checklist().tasks.map(task => ({ done: task.done, id: task.id })), title: 'Launch checklist' })
    expect(strip()).toBeNull()
    frame.send({ type: 'error', kind: 'runtime', message: 'hover handler warned' })
    expect(strip()).toBeNull()
  })

  it('T-U-059: resizing is no change, and neither reloads the frame nor loses unsent changes', async () => {
    await render()
    rendered()
    view = artifact({ size: { width: 900, height: 700 } })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(strip()).toBeNull()
    report(checklist([0, 1, 4]))
    expect(strip()).not.toBeNull()
    view = artifact({ size: { width: 500, height: 400 } })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(strip()).not.toBeNull()
    expect(frame.reloads).toBe(0)
    expect(frame.mounts).toBe(1)
    expect(frame.props!.hash).toBe('h1')
  })

  it('T-U-059: a theme switch re-colours the frame in place and keeps unsent changes', async () => {
    await render()
    rendered()
    report(checklist([0, 1, 4]))
    act(() => applyTheme('cooperate-dark'))
    const before = frame.props!.theme
    act(() => applyTheme('cooperate-light'))
    expect(frame.props!.theme).not.toStrictEqual(before)
    expect(frame.props!.theme.type).toBe('light')
    expect(frame.props!.hash).toBe('h1')
    expect(frame.reloads).toBe(0)
    expect(frame.mounts).toBe(1)
    expect(strip()).not.toBeNull()
    act(() => applyTheme('cooperate-dark'))
    expect(strip()).not.toBeNull()
    report(checklist())
    expect(strip()).toBeNull()
  })

  it('T-U-059: a rename is no change, and the strip stays through it', async () => {
    await render()
    rendered()
    report(checklist([4]))
    view = artifact({ label: 'Renamed' })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(strip()).not.toBeNull()
    expect(useUnsentChanges.getState().viewers['viewer-1'].label).toBe('Renamed')
  })

  it('a tick shows the strip and the untick takes it away again (REQ-028.1, REQ-029.2)', async () => {
    await render()
    rendered()
    report(checklist([0, 1, 4]))
    expect(strip()).not.toBeNull()
    expect(unsentState).toHaveBeenLastCalledWith(['Vendor comparison'])
    report(checklist([0, 1]))
    expect(strip()).toBeNull()
    expect(unsentState).toHaveBeenLastCalledWith([])
  })
})

describe('Send (REQ-029)', () => {
  async function changedBy(done: number[]) { await render(); rendered(); report(checklist(done)) }
  const typeNote = (text: string) => act(() => { const input = strip()!.querySelector('input')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })

  it('Release, a note and Send hand main the baseline, the current data and the note; the strip goes and the baseline moves', async () => {
    await changedBy([0, 1, 4, 6])
    act(() => { stripButton('Release').click() })
    typeNote('Ravi confirmed the review')
    await act(async () => { stripButton('Send').click() })
    expect(chat.ready).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendor comparison', creatorChat: 'actor-chat' })
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', baseline: checklist(), data: checklist([0, 1, 4, 6]), note: 'Ravi confirmed the review' })
    expect(strip()).toBeNull()
    expect(useTransientNoticeStore.getState().notice).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    // What was sent is the baseline now: one more tick sends only that one.
    report(checklist([0, 1, 4, 6, 7]))
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenLastCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', baseline: checklist([0, 1, 4, 6]), data: checklist([0, 1, 4, 6, 7]), note: null })
    // Going back to what was sent is no change; going back to the data block is one.
    report(checklist([0, 1, 4, 6, 7]))
    expect(strip()).toBeNull()
    report(checklist())
    expect(strip()).not.toBeNull()
  })

  it('Send is disabled while it sends, and a second press delivers nothing more', async () => {
    let finish: (result: ArtifactSendResult) => void = () => {}
    sendChanges.mockImplementation(() => new Promise<ArtifactSendResult>(resolve => { finish = resolve }))
    await changedBy([4])
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(stripButton('Send').disabled).toBe(true)
    await act(async () => { stripButton('Send').click(); strip()!.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(sendChanges).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ok: true, sentAt: 't' }) })
    expect(strip()).toBeNull()
  })

  it('what the user changes while a send is on its way stays unsent', async () => {
    let finish: (result: ArtifactSendResult) => void = () => {}
    sendChanges.mockImplementation(() => new Promise<ArtifactSendResult>(resolve => { finish = resolve }))
    await changedBy([0, 1, 4])
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    report(checklist([0, 1, 4, 5]))
    await act(async () => { finish({ ok: true, sentAt: 't' }) })
    expect(strip()).not.toBeNull()
    sendChanges.mockResolvedValue({ ok: true, sentAt: 't2' })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenLastCalledWith(expect.objectContaining({ baseline: checklist([0, 1, 4]), data: checklist([0, 1, 4, 5]) }))
  })

  it('T-U-058: a version that becomes ready while a Send is on its way keeps its own data block as the baseline', async () => {
    let finish: (result: ArtifactSendResult) => void = () => {}
    sendChanges.mockImplementation(() => new Promise<ArtifactSendResult>(resolve => { finish = resolve }))
    await changedBy([0, 1, 4])
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    // The agent shows a new version, with other data, before the Send returns.
    view = artifact({ ready: ready('export const data = …', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    rendered(checklist([2]))
    await act(async () => { finish({ ok: true, sentAt: 't' }) })
    expect(strip()).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    // A change on the new version is measured from its own data block.
    report(checklist([2, 3]))
    sendChanges.mockResolvedValue({ ok: true, sentAt: 't2' })
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenLastCalledWith(expect.objectContaining({ baseline: checklist([2]), data: checklist([2, 3]) }))
  })

  it.each([
    ['write-failed', "The changes couldn't be saved in the artifact's folder."],
    ['no-chat', "The agent's chat couldn't be reached. Try again."],
    ['delivery-failed', "The agent's chat couldn't be reached. Try again."],
  ] as const)('a %s keeps the strip and the note and says why in the strip until the next Send', async (code, reason) => {
    sendChanges.mockResolvedValueOnce({ ok: false, code, message: 'EACCES' })
    await changedBy([4])
    act(() => { stripButton('Release').click() })
    typeNote('keep me')
    await act(async () => { stripButton('Send').click() })
    expect(strip()).not.toBeNull()
    expect(strip()!.querySelector('input')!.value).toBe('keep me')
    expect(stripButton('Send').disabled).toBe(false)
    // In the strip, not a notice that goes away: there is no time limit on reading it.
    const error = strip()!.querySelector('[data-pending-error]')!
    expect(error.textContent).toBe(`Couldn't send your changes. ${reason}`)
    expect(error.getAttribute('role')).toBe('alert')
    expect(useTransientNoticeStore.getState().notice).toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(strip()!.querySelector('[data-pending-error]')).not.toBeNull()
    // The baseline did not move: the next Send carries the same changes.
    let finish!: (value: { ok: true; sentAt: string }) => void
    sendChanges.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => { stripButton('Send').click() })
    // Pressing Send again clears the old reason while the new send is on its way.
    expect(strip()!.querySelector('[data-pending-error]')).toBeNull()
    await act(async () => { finish({ ok: true, sentAt: 't2' }) })
    expect(sendChanges).toHaveBeenLastCalledWith(expect.objectContaining({ baseline: checklist(), data: checklist([4]), note: 'keep me' }))
    expect(strip()).toBeNull()
  })

  it('a send that never reaches main is a failure too, and main is still asked when the chat could not be readied', async () => {
    chat.ready.mockResolvedValueOnce(null)
    sendChanges.mockRejectedValueOnce(new Error('ipc closed'))
    await changedBy([4])
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenCalledTimes(1)
    expect(strip()).not.toBeNull()
    expect(strip()!.querySelector('[data-pending-error]')!.textContent).toContain("Couldn't send your changes")
  })

  it('an artifact with no creator chat still sends: the chat is found or made first (REQ-024)', async () => {
    view = artifact({ creatorChat: null })
    await changedBy([4])
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(chat.ready).toHaveBeenCalledWith(expect.objectContaining({ creatorChat: null }))
    expect(sendChanges).toHaveBeenCalledTimes(1)
    expect(strip()).toBeNull()
  })
})

describe('unsent changes (REQ-030)', () => {
  const closing = () => { let answer: boolean | undefined; void confirmCloseUnsentArtifacts([{ id: 'viewer-1', type: 'artifact' } as never]).then(value => { answer = value }); return () => answer }

  it('keeps the frame in use and applies the newest version only after the user resolves unsent edits', async () => {
    await render(); rendered(); report(checklist([4]))
    const viewer = host.querySelector<HTMLElement>('[data-artifact-viewer]')!
    const visible = vi.spyOn(viewer, 'getClientRects').mockReturnValue([viewer.getBoundingClientRect()] as unknown as DOMRectList)
    useActivePanelStore.getState().setActivePanel('viewer-1')
    viewer.focus()
    try {
      view = artifact({ ready: ready('version 2', 'h2') })
      await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
      expect(document.activeElement).toBe(viewer)
      expect(frame.props?.hash).toBe('h1')
      view = artifact({ ready: ready('version 3', 'h3') })
      await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
      await act(async () => { button('View update')!.click() })
      await act(async () => { dialogButton('Cancel').click() })
      expect(button('View update')).toBeDefined()
      expect(frame.props?.hash).toBe('h1')
      await act(async () => { button('View update')!.click() })
      await act(async () => { dialogButton('Discard').click() })
      expect(frame.props?.hash).toBe('h3')
      expect(button('View update')).toBeUndefined()
    } finally {
      visible.mockRestore()
      useActivePanelStore.getState().setActivePanel(null)
    }
  })

  it('closing a viewer with unsent changes asks; Cancel keeps the viewer as it was', async () => {
    await render(); rendered(); report(checklist([4]))
    const answer = closing()
    await settle()
    expect(unsentDialog()!.textContent).toContain("“Vendor comparison” has changes you haven't sent.")
    expect(document.activeElement).toBe(dialogButton('Cancel'))
    await act(async () => { dialogButton('Cancel').click() }); await settle()
    expect(answer()).toBe(false)
    expect(strip()).not.toBeNull()
    expect(sendChanges).not.toHaveBeenCalled()
  })

  it('Send in the dialog sends as the strip does, then lets the close go on', async () => {
    await render(); rendered(); report(checklist([4]))
    const answer = closing()
    await settle()
    await act(async () => { dialogButton('Send').click() }); await settle()
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', baseline: checklist(), data: checklist([4]), note: null })
    expect(answer()).toBe(true)
    expect(unsentDialog()).toBeNull()
  })

  it('a Send failure in the dialog keeps the dialog, shows the error there, and the close waits', async () => {
    sendChanges.mockResolvedValueOnce({ ok: false, code: 'write-failed', message: 'EACCES' })
    await render(); rendered(); report(checklist([4]))
    const answer = closing()
    await settle()
    await act(async () => { dialogButton('Send').click() }); await settle()
    expect(unsentDialog()!.querySelector('[data-artifact-unsent-error]')!.textContent).toBe("The changes couldn't be saved in the artifact's folder.")
    expect(answer()).toBeUndefined()
    expect(strip()).not.toBeNull()
    await act(async () => { dialogButton('Send').click() }); await settle()
    expect(answer()).toBe(true)
  })

  it('Discard lets the close go on without sending', async () => {
    await render(); rendered(); report(checklist([4]))
    const answer = closing()
    await settle()
    await act(async () => { dialogButton('Discard').click() }); await settle()
    expect(answer()).toBe(true)
    expect(sendChanges).not.toHaveBeenCalled()
    expect(strip()).toBeNull()
  })

  it('a viewer without unsent changes closes without asking', async () => {
    await render(); rendered()
    const answer = closing()
    await settle()
    expect(unsentDialog()).toBeNull()
    expect(answer()).toBe(true)
  })

  it('Reload with unsent changes asks first: Cancel does not reload, Discard reloads without sending, Send sends and reloads', async () => {
    await render(); rendered(); report(checklist([4]))
    await openMenu('reload'); await settle()
    expect(unsentDialog()).not.toBeNull()
    expect(frame.reloads).toBe(0)
    await act(async () => { dialogButton('Cancel').click() }); await settle()
    expect(frame.reloads).toBe(0)
    expect(strip()).not.toBeNull()

    await openMenu('reload'); await settle()
    await act(async () => { dialogButton('Discard').click() }); await settle()
    expect(frame.reloads).toBe(1)
    expect(sendChanges).not.toHaveBeenCalled()
    expect(strip()).toBeNull()
    expect(status()).toBe('pending')

    // The reloaded frame renders the ready version again: its data block is the baseline.
    rendered(); report(checklist([5]))
    await openMenu('reload'); await settle()
    await act(async () => { dialogButton('Send').click() }); await settle()
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: checklist(), data: checklist([5]) }))
    expect(frame.reloads).toBe(2)
    expect(strip()).toBeNull()
  })

  it('Reload from outside the panel asks about unsent changes too', async () => {
    await render(); rendered(); report(checklist([4]))
    const [reload] = Object.values(usePanelReloads.getState().reloads)
    act(() => { void reload!() }); await settle()
    expect(unsentDialog()).not.toBeNull()
    await act(async () => { dialogButton('Cancel').click() }); await settle()
    expect(frame.reloads).toBe(0)
    expect(strip()).not.toBeNull()
  })

  it('Reload without unsent changes reloads at once', async () => {
    await render(); rendered()
    await openMenu('reload')
    expect(unsentDialog()).toBeNull()
    expect(frame.reloads).toBe(1)
  })

  it('a new ready version from the agent drops unsent changes without asking and resets the baseline', async () => {
    await render(); rendered(); report(checklist([4]))
    expect(strip()).not.toBeNull()
    view = artifact({ ready: ready('export const data = …', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) })
    expect(unsentDialog()).toBeNull()
    expect(strip()).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(frame.props!.hash).toBe('h2')
    // A report from the version that was replaced, still on its way, shows nothing.
    report(checklist([4]))
    expect(strip()).toBeNull()
    // The new version's data block is the baseline, even in another shape.
    rendered({ done: ['t1'], open: ['t2'] })
    expect(strip()).toBeNull()
    report({ done: ['t1', 't2'], open: [] })
    expect(strip()).not.toBeNull()
    report({ open: ['t2'], done: ['t1'] })
    expect(strip()).toBeNull()
  })

  /** The viewer goes away without a close (another workspace shown, its canvas tab hidden); the dialog host stays. */
  const unmountViewer = () => act(async () => { root.render(<UnsentChangesHost />) })

  it('T-E-035: a viewer that goes away without a close keeps its unsent changes, still asked about, and they come back with it', async () => {
    await render(); rendered(); report(checklist([4]))
    await unmountViewer()
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-1'])
    expect(unsentState).toHaveBeenLastCalledWith(['Vendor comparison'])
    // Back again: the frame starts from the changed data and the strip is there at once.
    await render()
    expect(frame.props!.restore).toStrictEqual({ value: checklist([4]) })
    expect(strip()).not.toBeNull()
    // The new frame reports the file's data block as it always does; the held changes stand.
    rendered()
    expect(strip()).not.toBeNull()
    report(checklist([4, 5]))
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: checklist(), data: checklist([4, 5]) }))
    expect(strip()).toBeNull()
    // Once sent, the next time it goes away nothing is held.
    await unmountViewer()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(useViewerChanges.getState().panels).toStrictEqual({})
  })

  it('T-U-061: closing or quitting while the viewer is away still asks, and Send and Discard work without it', async () => {
    await render(); rendered(); report(checklist([4]))
    await unmountViewer()
    const answer = closing()
    await settle()
    expect(unsentDialog()!.textContent).toContain("“Vendor comparison” has changes you haven't sent.")
    await act(async () => { dialogButton('Send').click() }); await settle()
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: checklist(), data: checklist([4]) }))
    expect(answer()).toBe(true)
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    // Discard while away: the viewer comes back with the file's data and no strip.
    await render(); rendered(); report(checklist([6]))
    await unmountViewer()
    const second = closing()
    await settle()
    await act(async () => { dialogButton('Discard').click() }); await settle()
    expect(second()).toBe(true)
    await render()
    expect(frame.props!.restore).toBeUndefined()
    rendered()
    expect(strip()).toBeNull()
  })

  it('T-E-035: a viewer that comes back on a newer version drops the held changes without asking (REQ-030.3)', async () => {
    await render(); rendered(); report(checklist([4]))
    await unmountViewer()
    view = artifact({ ready: ready('export const data = …', 'h2') })
    await render()
    expect(frame.props!.restore).toBeUndefined()
    rendered(checklist([2]))
    expect(strip()).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('T-U-061: a frame whose page reloads by itself starts from the unsent changes, which stay asked about', async () => {
    await render(); rendered(); report(checklist([4]))
    // What the frame is sent with its source, whenever its page starts again.
    expect(frame.props!.restore).toStrictEqual({ value: checklist([4]) })
    // The reloaded page reports the file's data block first, as every page does.
    rendered()
    expect(strip()).not.toBeNull()
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-1'])
    expect(unsentDialog()).toBeNull()
    // The baseline is still the version's data block: undoing the change clears the strip.
    report(checklist([4, 5]))
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: checklist(), data: checklist([4, 5]) }))
  })

  it('T-U-061: a frame that reloads with nothing unsent takes its data block as the baseline again', async () => {
    await render(); rendered(); report(checklist([4])); report(checklist())
    expect(strip()).toBeNull()
    expect(frame.props!.restore).toBeUndefined()
    rendered(checklist([2]))
    expect(strip()).toBeNull()
    report(checklist())
    expect(strip()).not.toBeNull()
  })

  it('T-U-061: ⋯ Reload after Discard does not hand the discarded changes back to the frame', async () => {
    await render(); rendered(); report(checklist([4]))
    await openMenu('reload'); await settle()
    await act(async () => { dialogButton('Discard').click() }); await settle()
    expect(frame.reloads).toBe(1)
    expect(frame.props!.restore).toBeUndefined()
    rendered()
    expect(strip()).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('T-U-061: a new version while the viewer is away drops its held changes, and nothing asks about them at close or quit', async () => {
    await render(); rendered(); report(checklist([4]))
    await unmountViewer()
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-1'])
    // The agent's new version becomes ready; only the window's host is there to hear it.
    view = artifact({ ready: ready('export const data = …', 'h2') })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) }); await settle()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(useViewerChanges.getState().panels).toStrictEqual({})
    expect(unsentState).toHaveBeenLastCalledWith([])
    expect(unsentDialog()).toBeNull()
    const answer = closing()
    await settle()
    expect(unsentDialog()).toBeNull()
    expect(answer()).toBe(true)
    expect(sendChanges).not.toHaveBeenCalled()
  })

  it('T-U-061: a change event that leaves the ready version as it is keeps the held changes', async () => {
    await render(); rendered(); report(checklist([4]))
    await unmountViewer()
    view = artifact({ label: 'Renamed' })
    await act(async () => { changed!({ workspaceId: 'ws', id: 'art_1a2b3c' }) }); await settle()
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-1'])
    await render()
    expect(frame.props!.restore).toStrictEqual({ value: checklist([4]) })
  })

  it('T-U-061: a viewer that arrives from another window with unsent changes starts from them, with the strip, and is asked about here', async () => {
    // What the receiving window holds once the transfer snapshot arrived (panelTransfer.ts).
    receiveViewerChanges('viewer-1', 'ws', { artifactId: 'art_1a2b3c', hash: 'h1', state: { baseline: checklist(), current: checklist([4]) } })
    await render()
    expect(frame.props!.restore).toStrictEqual({ value: checklist([4]) })
    expect(strip()).not.toBeNull()
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-1'])
    rendered()
    expect(strip()).not.toBeNull()
    act(() => { stripButton('Release').click() })
    await act(async () => { stripButton('Send').click() })
    expect(sendChanges).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: checklist(), data: checklist([4]) }))
  })

  it('T-U-061: changes that arrive for a version the artifact has moved on from are dropped without asking', async () => {
    receiveViewerChanges('viewer-1', 'ws', { artifactId: 'art_1a2b3c', hash: 'h0', state: { baseline: checklist(), current: checklist([4]) } })
    await render()
    expect(frame.props!.restore).toBeUndefined()
    rendered()
    expect(strip()).toBeNull()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('a viewer without changes that goes away is forgotten', async () => {
    await render(); rendered()
    await unmountViewer()
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(useViewerChanges.getState().panels).toStrictEqual({})
  })
})
