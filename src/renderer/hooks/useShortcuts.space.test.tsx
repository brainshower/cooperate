// =============================================================================
// useShortcuts — bare Space temporarily activates the Hand tool, except where
// a named surface owns Space: the PDF page thumbnails list, and its header toggle
// while it has keyboard focus. PDF Thumbnails Test Plan §4.1 (REQ-001 AC5, REQ-003 AC4);
// the toolbar's Voice button the same way, Toolbar and Sidebar Test Plan §4.1.1 (REQ-001 AC3).
// NO-TRACE: Space hold and release regressions from the approved canvas panning plan.
// =============================================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { StoreApi } from 'zustand'
import { useShortcuts } from './useShortcuts'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel, type CanvasStore } from '../stores/canvasStore'
import { useAppStore } from '../stores/appStore'
import { isHandToolActive, useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { setActivePanel } from '../lib/activePanel'
import { MediaPlayback, registerMediaPlayback } from '../media/mediaPlayback'
import { stubMediaElement } from '../media/mediaElementStub'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CANVAS = 'canvas-1'
let canvas: StoreApi<CanvasStore>
let container: HTMLDivElement
let root: Root
let unregisterPlayback: (() => void) | undefined

function Harness({ store }: { store: StoreApi<CanvasStore> }) {
  useShortcuts(store)
  return null
}

function press(target: EventTarget, key: string, options?: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...options })
  act(() => { target.dispatchEvent(event) })
  return event
}

function space(target: EventTarget): KeyboardEvent {
  return press(target, ' ')
}

function releaseSpace(target: EventTarget): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
  })
}

function attachMedia(kind: 'video' | 'audio' = 'video') {
  const player = document.createElement('div')
  if (kind === 'video') player.dataset.mediaPlayer = 'video-panel'
  const element = document.createElement(kind)
  element.tabIndex = 0
  player.append(element)
  container.append(player)
  const media = stubMediaElement(element, { duration: 45 })
  const playback = new MediaPlayback({ panelId: 'video-panel', workspaceId: 'ws-1', filePath: '/tmp/p/clip', kind, element })
  unregisterPlayback = registerMediaPlayback(playback)
  return { element, media, playback }
}

beforeEach(() => {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: () => {},
    canvasClaimKeyboard: vi.fn(),
    onContextAction: () => () => {},
    canvasSwitcherState: () => {},
  }
  useSettingsStore.setState({ customShortcuts: {} })
  useAppStore.setState({
    workspaces: [{ id: 'ws-1', name: 'Proj', color: '', rootPath: '/tmp/p', panels: { [CANVAS]: { id: CANVAS, type: 'canvas', title: 'Canvas' } } } as never],
    selectedWorkspaceId: 'ws-1',
  })
  canvas = getOrCreateCanvasStoreForPanel(CANVAS) as unknown as StoreApi<CanvasStore>
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness store={canvas} />) })
  useUIStore.getState().setActiveTool('select')
})

afterEach(() => {
  unregisterPlayback?.()
  unregisterPlayback = undefined
  setActivePanel(null)
  act(() => { root.unmount() })
  container.remove()
  releaseCanvasStoreForPanel(CANVAS)
})

describe('video playback shortcuts', () => {
  it('toggles the focused video once per Space press without switching the canvas tool', () => {
    const { element, media } = attachMedia()
    media.loaded()
    element.focus()

    expect(space(element).defaultPrevented).toBe(true)
    expect(element.paused).toBe(false)
    expect(press(element, ' ', { repeat: true }).defaultPrevented).toBe(true)
    expect(element.paused).toBe(false)
    expect(space(element).defaultPrevented).toBe(true)
    expect(element.paused).toBe(true)
    expect(useUIStore.getState().activeTool).toBe('select')
  })

  it('seeks the active video in 10-second steps and clamps at each endpoint', async () => {
    const { element, media, playback } = attachMedia()
    setActivePanel('video-panel')
    expect(press(document.body, 'ArrowRight').defaultPrevented).toBe(true)
    expect(element.currentTime).toBe(0)
    media.loaded()
    expect(press(document.body, 'ArrowRight').defaultPrevented).toBe(true)
    expect(element.currentTime).toBe(10)
    press(document.body, 'ArrowRight', { repeat: true })
    expect(element.currentTime).toBe(10)
    media.advance(4)
    press(document.body, 'ArrowLeft')
    expect(element.currentTime).toBe(0)
    expect(element.paused).toBe(true)

    await playback.playRange(40, 44, true)
    press(document.body, 'ArrowRight')
    expect(element.currentTime).toBe(45)
    expect(playback.currentRange).toBeNull()
  })

  it('gives focused inputs and menus their keys even when a video is active', () => {
    const { element, media } = attachMedia()
    media.loaded()
    setActivePanel('video-panel')
    const input = document.createElement('input')
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    container.append(input)
    input.focus()
    expect(space(input).defaultPrevented).toBe(false)
    expect(press(input, 'ArrowRight').defaultPrevented).toBe(false)
    input.blur()
    container.append(menu)
    expect(press(document.body, 'ArrowRight').defaultPrevented).toBe(false)
    expect(element.paused).toBe(true)
    expect(element.currentTime).toBe(0)
  })

  it('leaves bare Space on the canvas when the active panel is audio', () => {
    const { element, media } = attachMedia('audio')
    media.loaded()
    setActivePanel('video-panel')
    space(document.body)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    expect(element.paused).toBe(true)
  })
})

describe('temporary canvas Hand tool', () => {
  it('restores Select after a Space tap', () => {
    expect(space(document.body).defaultPrevented).toBe(true)
    expect(press(document.body, ' ', { repeat: true }).defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    expect(useUIStore.getState().activeTool).toBe('select')

    releaseSpace(document.body)
    expect(isHandToolActive(useUIStore.getState())).toBe(false)
  })

  it('restores the tool on window blur, even if Space is still repeating when focus returns', () => {
    space(document.body)
    act(() => { window.dispatchEvent(new Event('blur')) })
    press(document.body, ' ', { repeat: true })

    expect(isHandToolActive(useUIStore.getState())).toBe(false)
  })

  it('keeps the persistent Hand tool active across a Space hold and release', () => {
    useUIStore.getState().setActiveTool('hand')
    space(document.body)
    releaseSpace(document.body)

    expect(useUIStore.getState().activeTool).toBe('hand')
  })
})

describe('bare Space and controls that own it', () => {
  // Requirement: Keyboard-focused PDF thumbnail controls keep Space, and a mouse-focused button allows canvas panning.
  it('T-I-032 Space belongs to the thumbnails controls with keyboard focus', () => {
    const plain = document.createElement('div')
    plain.tabIndex = 0
    const otherButton = document.createElement('button')
    const list = document.createElement('div')
    list.setAttribute('data-pdf-thumbnails', 'strip')
    list.tabIndex = 0
    container.append(plain, otherButton, list)

    plain.focus()
    expect(space(plain).defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    releaseSpace(plain)
    // Pi Agent Panel GAP-054: a clicked button keeps focus, and Space still pans.
    otherButton.focus()
    expect(space(otherButton).defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    releaseSpace(otherButton)
    // The header toggle owns Space only when it recorded keyboard focus (e2e T-E-001 checks how it records it).
    const toggle = document.createElement('button')
    toggle.setAttribute('data-pdf-thumbnails-toggle', '')
    container.append(toggle)
    toggle.focus()
    expect(space(toggle).defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    releaseSpace(toggle)
    toggle.setAttribute('data-keyboard-focus', '')
    expect(space(toggle).defaultPrevented).toBe(false)
    expect(isHandToolActive(useUIStore.getState())).toBe(false)
    // The pop-out button beside it, the same way (Gaps GAP-026).
    const popOut = document.createElement('button')
    popOut.setAttribute('data-pdf-pages-popout', '')
    container.append(popOut)
    popOut.focus()
    expect(space(popOut).defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    releaseSpace(popOut)
    popOut.setAttribute('data-keyboard-focus', '')
    expect(space(popOut).defaultPrevented).toBe(false)
    expect(isHandToolActive(useUIStore.getState())).toBe(false)
    list.focus()
    expect(space(list).defaultPrevented).toBe(false)
    expect(isHandToolActive(useUIStore.getState())).toBe(false)

    // Gaps GAP-020 (REQ-003 AC9): the list leaves modified arrows alone, so ⇧+→ still pans the canvas from it.
    const shiftRight = () => new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true })
    const fromList = shiftRight()
    act(() => { list.dispatchEvent(fromList) })
    expect(fromList.defaultPrevented).toBe(true)
    // A list that does mark itself data-keynav (the Search tree) keeps it, which is what the strip must not do.
    const keynav = document.createElement('div')
    keynav.setAttribute('data-keynav', '')
    keynav.tabIndex = 0
    container.append(keynav)
    keynav.focus()
    const fromKeynav = shiftRight()
    act(() => { keynav.dispatchEvent(fromKeynav) })
    expect(fromKeynav.defaultPrevented).toBe(false)
  })

  it('Toolbar and Sidebar T-U-003 the toolbar\'s Voice button owns Space only when it was reached by keyboard', () => {
    const voice = document.createElement('button')
    voice.setAttribute('data-toolbar-voice', '')
    container.append(voice)
    voice.focus()
    // Clicked: Space temporarily activates Hand.
    expect(space(voice).defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    // Reached by keyboard: Space belongs to the button.
    releaseSpace(voice)
    voice.setAttribute('data-keyboard-focus', '')
    expect(space(voice).defaultPrevented).toBe(false)
    expect(isHandToolActive(useUIStore.getState())).toBe(false)
  })
})
