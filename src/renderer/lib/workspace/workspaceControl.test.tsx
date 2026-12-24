// T-U-23.2.19 (screen side) — a screen not in control watches only (Always-On Server
// REQ-020 AC2, AC3, AC5; Build Spec C-16): input aimed at the workspace changes
// nothing and the strip nudges for 2.5 s; its own view (right-button pan, copy) and
// anything outside the workspace keep working; the strip shows Watching, Lost and
// Nudge, and nothing on the screen in control. Step 17b: switching tabs is view-only
// navigation (the click goes through, REQ-022), its close button and a drag are not
// (a drag started on a tab or a window's title nudges once it moves, DGAP-014);
// an action that starts outside the workspace but changes it (New chat, a file from
// the tree, a new panel from the menu or a shortcut) does nothing and nudges.

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useAppStore } from '../../stores/appStore'
import ControlStrip from '../../shells/ControlStrip'
import { installWorkspaceControl, NUDGE_MS, refuseWhileWatching, refusedInput, resetWorkspaceControlForTests, useControlStore } from './workspaceControl'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { focusedNodeId } from '../../stores/canvas/selectionModel'
import { getActivePanelId, setActivePanel } from '../activePanel'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from './dockRegistry'
import { mayAutofocusPanel, scheduleEditorFocus } from '../editor/editorFocus'

const ROOT = '/tmp/control-ws'

let roots: Root[] = []
function render(node: React.ReactNode): { container: HTMLElement } {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => { root.render(node) })
  return { container }
}
const text = (words: string) => [...document.querySelectorAll('*')].some(el => el.children.length === 0 && el.textContent === words)
const button = (words: string) => [...document.querySelectorAll('button')].find(el => el.textContent === words)!
const fire = (target: EventTarget, event: Event) => { target.dispatchEvent(event) }
const api = () => window.electronAPI as unknown as Record<string, unknown>

function seedWorkspace() {
  useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'w', rootPath: ROOT, panels: {} } as never], selectedWorkspaceId: 'ws-1' })
}

function workspaceArea(): HTMLElement {
  const root = document.createElement('div')
  root.className = 'main-window-shell-root'
  const target = document.createElement('button')
  target.textContent = 'panel'
  root.appendChild(target)
  document.body.appendChild(root)
  return target
}

describe('T-U-23.2.19 a screen not in control (renderer)', () => {
  beforeEach(() => { resetWorkspaceControlForTests(); seedWorkspace() })
  afterEach(() => { act(() => { for (const root of roots) root.unmount() }); roots = []; document.body.innerHTML = ''; vi.useRealTimers() })

  it('in control (or the only screen): nothing is refused and no strip shows (AC5)', () => {
    useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
    const target = workspaceArea()
    expect(refusedInput(new MouseEvent('pointerdown', { bubbles: true }), 'ws-1')).toBeNull()
    void target
    const { container } = render(<ControlStrip workspaceId="ws-1" />)
    expect(container.querySelector('[data-control-strip]')).toBeNull()
  })

  it('watching: a click in the workspace never reaches it and the strip nudges for 2.5 s (AC2)', () => {
    vi.useFakeTimers()
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    const stop = installWorkspaceControl(() => 'ws-1')
    const target = workspaceArea()
    const clicked = vi.fn()
    target.addEventListener('click', clicked)
    const typed = vi.fn()
    target.addEventListener('keydown', typed)
    render(<ControlStrip workspaceId="ws-1" />)
    expect(text('Controlled from Work Laptop')).toBe(true)
    expect(text('You can watch here. Take control to work here.')).toBe(true)
    act(() => {
      fire(target, new MouseEvent('pointerdown', { bubbles: true }))
      fire(target, new MouseEvent('click', { bubbles: true }))
      fire(target, new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    })
    expect(clicked).not.toHaveBeenCalled()
    expect(typed).not.toHaveBeenCalled()
    expect(document.querySelector('[data-control-strip]')?.hasAttribute('data-nudge')).toBe(true)
    expect(text("This screen isn't in control, so nothing changed.")).toBe(true)
    act(() => { vi.advanceTimersByTime(NUDGE_MS + 100) })
    expect(document.querySelector('[data-control-strip]')?.hasAttribute('data-nudge')).toBe(false)
    expect(text('You can watch here. Take control to work here.')).toBe(true)
    stop()
  })

  it('watching: the strip, the window controls, right-button pan, copying and anything outside the workspace still work', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    const inside = workspaceArea()
    expect(refusedInput(new MouseEvent('pointerdown', { button: 2 }), 'ws-1')).toBeNull()
    const copy = new KeyboardEvent('keydown', { key: 'c', metaKey: true })
    Object.defineProperty(copy, 'target', { value: inside })
    expect(refusedInput(copy, 'ws-1')).toBeNull()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    const click = new MouseEvent('pointerdown')
    Object.defineProperty(click, 'target', { value: outside })
    expect(refusedInput(click, 'ws-1')).toBeNull()
    const strip = document.createElement('div')
    strip.setAttribute('data-control-strip', '')
    inside.parentElement!.appendChild(strip)
    const onStrip = new MouseEvent('pointerdown')
    Object.defineProperty(onStrip, 'target', { value: strip })
    expect(refusedInput(onStrip, 'ws-1')).toBeNull()
    const controls = document.createElement('div')
    controls.setAttribute('data-window-controls', '')
    inside.parentElement!.appendChild(controls)
    const onControls = new MouseEvent('pointerdown')
    Object.defineProperty(onControls, 'target', { value: controls })
    expect(refusedInput(onControls, 'ws-1')).toBeNull()
    const onPanel = new MouseEvent('pointerdown')
    Object.defineProperty(onPanel, 'target', { value: inside })
    expect(refusedInput(onPanel, 'ws-1')).toBe(ROOT)
  })

  it('lost: "{{screen}} took control" with Take control back; taking it hides the strip at once, nobody asked (AC3)', async () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'home-mac', lost: true })
    const controlTake = vi.fn(async () => ({ inControl: true, holderName: null, lost: false }))
    api().controlTake = controlTake
    render(<ControlStrip workspaceId="ws-1" />)
    expect(text('home-mac took control')).toBe(true)
    expect(text('You can watch here until you take it back.')).toBe(true)
    await act(async () => { button('Take control back').click() })
    expect(controlTake).toHaveBeenCalledWith(ROOT)
    expect(document.querySelector('[data-control-strip]')).toBeNull()
  })

  it('a change of control from main updates what the strip shows', () => {
    let push: ((event: unknown) => void) | null = null
    api().onControlChanged = (cb: (event: unknown) => void) => { push = cb; return () => {} }
    api().controlGet = vi.fn(async () => ({ inControl: true, holderName: null, lost: false }))
    const stop = installWorkspaceControl(() => 'ws-1')
    render(<ControlStrip workspaceId="ws-1" />)
    act(() => { push?.({ rootPath: ROOT, view: { inControl: false, holderName: 'Work Laptop', lost: false } }) })
    expect(text('Controlled from Work Laptop')).toBe(true)
    act(() => { push?.({ rootPath: ROOT, view: { inControl: true, holderName: null, lost: false } }) })
    expect(document.querySelector('[data-control-strip]')).toBeNull()
    stop()
  })

  it('REQ-030 AC9 a change from an extension panel refused by the server nudges that workspace\'s strip', () => {
    let push: ((event: unknown) => void) | null = null
    api().onControlNudge = (cb: (event: unknown) => void) => { push = cb; return () => {} }
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    const stop = installWorkspaceControl(() => 'ws-1')
    act(() => { push?.({ workspaceId: 'ws-unknown' }) })
    expect(useControlStore.getState().nudge).toBeNull()
    act(() => { push?.({ workspaceId: 'ws-1' }) })
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
    stop()
    delete api().onControlNudge
  })

  it('watching, tabs only: clicking a tab goes through (each screen\'s front tab); its press starts no drag and nudges nothing; its close button nudges (REQ-022)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    const stop = installWorkspaceControl(() => 'ws-1')
    const area = workspaceArea().parentElement!
    const tab = document.createElement('div')
    tab.setAttribute('data-tab-panel-id', 'p2')
    const close = document.createElement('span')
    close.setAttribute('data-tab-close', '')
    tab.appendChild(close)
    area.appendChild(tab)
    const clicked = vi.fn()
    const pressed = vi.fn()
    tab.addEventListener('click', clicked)
    tab.addEventListener('mousedown', pressed)
    act(() => {
      fire(tab, new MouseEvent('pointerdown', { bubbles: true }))
      fire(tab, new MouseEvent('mousedown', { bubbles: true }))
      fire(tab, new MouseEvent('click', { bubbles: true }))
    })
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(pressed).not.toHaveBeenCalled()
    expect(useControlStore.getState().nudge).toBeNull()
    act(() => { fire(close, new MouseEvent('pointerdown', { bubbles: true })); fire(close, new MouseEvent('click', { bubbles: true })) })
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
    stop()
  })

  it('watching: a drag started on a tab or a window\'s title is refused and nudges once it moves as a drag; a press that doesn\'t move nudges nothing (DGAP-014)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    const stop = installWorkspaceControl(() => 'ws-1')
    const area = workspaceArea().parentElement!
    const title = document.createElement('div')
    title.setAttribute('data-window-title', 'p1')
    const words = document.createElement('span')
    words.textContent = 'Terminal 1'
    title.appendChild(words)
    area.appendChild(title)
    const pressed = vi.fn()
    title.addEventListener('mousedown', pressed)
    const press = (x: number, y: number) => fire(words, new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, buttons: 1 }))
    const move = (x: number, y: number, buttons = 1) => fire(words, new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y, buttons }))
    const release = () => fire(words, new MouseEvent('pointerup', { bubbles: true }))
    // A press that barely moves (a click's jitter) is still a tab click: no nudge.
    act(() => { press(60, 10); fire(words, new MouseEvent('mousedown', { bubbles: true })); move(62, 11); release() })
    expect(pressed).not.toHaveBeenCalled()
    expect(useControlStore.getState().nudge).toBeNull()
    // A move after the button went up isn't a drag either.
    act(() => { move(200, 120, 0) })
    expect(useControlStore.getState().nudge).toBeNull()
    // Pressed and moved as a drag: refused aloud.
    act(() => { press(60, 10); move(70, 14) })
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
    expect(pressed).not.toHaveBeenCalled()
    stop()
  })

  it('watching: a tab press refused as a drag and let go on that tab doesn\'t also switch to it; a plain click after it still switches, with no nudge (DGAP-024)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    const stop = installWorkspaceControl(() => 'ws-1')
    const area = workspaceArea().parentElement!
    const tab = document.createElement('div')
    tab.setAttribute('data-tab-panel-id', 'p2')
    area.appendChild(tab)
    const clicked = vi.fn()
    tab.addEventListener('click', clicked)
    const press = (x: number) => fire(tab, new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: 10, buttons: 1 }))
    const move = (x: number) => fire(tab, new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 10, buttons: 1 }))
    const releaseAndClick = () => { fire(tab, new MouseEvent('pointerup', { bubbles: true })); fire(tab, new MouseEvent('click', { bubbles: true })) }
    // Pressed, moved 10 px (a drag, refused aloud), let go on the same tab.
    act(() => { press(60); move(70); releaseAndClick() })
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
    expect(clicked).not.toHaveBeenCalled()
    // The next plain click on it is a tab switch again, and nudges nothing new.
    act(() => { useControlStore.setState({ nudge: null }) })
    act(() => { press(60); releaseAndClick() })
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(useControlStore.getState().nudge).toBeNull()
    stop()
  })

  it('an action from outside the workspace (New chat, a file from the tree, the menu) is refused while watching and nudges; in control it goes', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
    expect(refuseWhileWatching('ws-1')).toBe(true)
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
    useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
    expect(refuseWhileWatching('ws-1')).toBe(false)
    expect(refuseWhileWatching(undefined)).toBe(false)
  })
})

// =============================================================================
// Always-On Server Fixes (sub-phase 3) Phase B — Test Plan §4.6.
// T-I-23.3.13 (REQ-011): losing control clears the selection and keyboard focus.
// T-I-23.3.14 (REQ-012): one gate for every panel kind, on the canvas, in a dock
// window and tabs-only; one flash per gesture; the refusing panel unchanged.
// T-I-23.3.18 (REQ-015, the part jsdom can read): no panel holds focus while
// watching, and nothing is added inside a panel. The roots' `data-watching` is in
// MainWindowShell.test.tsx and DockWindowShell.panelHost.test.tsx; the cursor is
// T-E-23.3.25 (jsdom applies no style sheet).
// T-I-23.3.19 (REQ-016): the strip's flash, its restart and its Reduce Motion form.
// =============================================================================

describe('T-I-23.3.13 losing control clears this screen\'s selection (REQ-011)', () => {
  let push: ((event: unknown) => void) | null = null
  let stop: () => void = () => {}
  const watchingView = { inControl: false, holderName: 'Server Copy', lost: true }

  function arrange() {
    useAppStore.setState({
      workspaces: [{ id: 'ws-1', name: 'w', rootPath: ROOT, panels: {
        'canvas-1': { id: 'canvas-1', type: 'canvas', title: 'Canvas' },
        'editor-1': { id: 'editor-1', type: 'editor', title: 'notes.md' },
      } } as never],
      selectedWorkspaceId: 'ws-1',
    })
    const canvas = getOrCreateCanvasStoreForPanel('canvas-1')
    const node = canvas.getState().addNode('editor-1', 'editor', { x: 0, y: 0 })
    canvas.getState().focusNode(node)
    setActivePanel('editor-1')
    // A dock zone with two tabs, the second in front: this screen's own view.
    const dock = getOrCreateWorkspaceDockStore('ws-1')
    dock.getState().dockPanel('tab-a', 'center')
    dock.getState().dockPanel('tab-b', 'center')
    // The editor's field has the caret and a draft typed in it.
    const area = document.createElement('div')
    area.className = 'main-window-shell-root'
    const field = document.createElement('textarea')
    field.value = 'a draft, not saved'
    area.appendChild(field)
    document.body.appendChild(area)
    field.focus()
    api().onControlChanged = (cb: (event: unknown) => void) => { push = cb; return () => {} }
    return { canvas, node, dock, field }
  }

  beforeEach(() => { resetWorkspaceControlForTests() })
  afterEach(() => {
    stop()
    setActivePanel(null)
    releaseCanvasStoreForPanel('canvas-1')
    releaseWorkspaceDockStore('ws-1')
    delete api().onControlChanged
    delete api().controlGet
    document.body.innerHTML = ''
  })

  it('another screen takes control: no node selected or focused, no active panel, no focus in the workspace; the front tab and the draft stay (AC1, AC4)', () => {
    const { canvas, node, dock, field } = arrange()
    const frontTabs = JSON.stringify(dock.getState().zones)
    stop = installWorkspaceControl(() => 'ws-1')
    expect(canvas.getState().selection).toStrictEqual([node])
    expect(document.activeElement).toBe(field)

    act(() => { push?.({ rootPath: ROOT, view: watchingView }) })

    expect(canvas.getState().selection).toStrictEqual([])
    expect(focusedNodeId(canvas.getState())).toBeNull()
    expect(getActivePanelId()).toBeNull()
    expect(document.activeElement).toBe(document.body)
    expect(JSON.stringify(dock.getState().zones)).toBe(frontTabs)
    expect(field.value).toBe('a draft, not saved')
    // Clearing is not a refusal: the strip doesn't flash.
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('learnt from the first answer (a window reloaded while watching), the selection is cleared the same way (AC1)', async () => {
    const { canvas } = arrange()
    api().controlGet = vi.fn(async () => watchingView)
    stop = installWorkspaceControl(() => 'ws-1')
    await act(async () => { await Promise.resolve() })
    expect(canvas.getState().selection).toStrictEqual([])
    expect(getActivePanelId()).toBeNull()
  })

  it('nothing comes back while watching, and nothing is selected on taking control (AC2, AC3)', () => {
    const { canvas, node } = arrange()
    stop = installWorkspaceControl(() => 'ws-1')
    act(() => { push?.({ rootPath: ROOT, view: watchingView }) })
    act(() => { push?.({ rootPath: ROOT, view: { ...watchingView } }) })
    expect(canvas.getState().selection).toStrictEqual([])
    act(() => { push?.({ rootPath: ROOT, view: { inControl: true, holderName: null, lost: false } }) })
    expect(canvas.getState().selection).toStrictEqual([])
    expect(getActivePanelId()).toBeNull()
    void node
  })

  // Matt's ruling, 2026-12-11 (GAP-021 option B): the focus and navigate keys and the
  // palette's go-to-panel move the ring; no panel takes keyboard focus while watching.
  it('watching, the ring moves (as ⌃Tab and go-to-panel move it) but no panel, on the canvas or docked, takes keyboard focus; in control again it may (AC2, AC3)', async () => {
    const { canvas, node, field } = arrange()
    stop = installWorkspaceControl(() => 'ws-1')
    act(() => { push?.({ rootPath: ROOT, view: watchingView }) })
    expect(document.activeElement).toBe(document.body)
    // The keys' commit: the ring on the node, the panel active.
    act(() => { canvas.getState().focusNode(node); setActivePanel('editor-1') })
    expect(focusedNodeId(canvas.getState())).toBe(node)
    // Every panel's own focus-on-activation asks first: a canvas panel and a docked one (no store).
    expect(mayAutofocusPanel(canvas)).toBe(false)
    expect(mayAutofocusPanel(null)).toBe(false)
    const editor = { focus: vi.fn(() => field.focus()) }
    const cancel = scheduleEditorFocus(canvas, () => editor)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
    cancel()
    expect(editor.focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
    // Taking control: the ring stays where the keys left it, and its panel may take focus.
    act(() => { push?.({ rootPath: ROOT, view: { inControl: true, holderName: null, lost: false } }) })
    expect(focusedNodeId(canvas.getState())).toBe(node)
    expect(mayAutofocusPanel(canvas)).toBe(true)
    expect(mayAutofocusPanel(null)).toBe(true)
    const again = scheduleEditorFocus(canvas, () => editor)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
    again()
    expect(editor.focus).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(field)
  })

  it('a dock window watching its own workspace blocks the same; with the gate gone, nothing is blocked', () => {
    arrange()
    useAppStore.setState({ selectedWorkspaceId: 'another' })
    stop = installWorkspaceControl(() => 'ws-1')
    act(() => { push?.({ rootPath: ROOT, view: watchingView }) })
    expect(mayAutofocusPanel(null)).toBe(false)
    stop(); stop = () => {}
    expect(mayAutofocusPanel(null)).toBe(true)
  })

  it('in control (or another workspace losing control), nothing is cleared', () => {
    const { canvas, node, field } = arrange()
    stop = installWorkspaceControl(() => 'ws-1')
    act(() => { push?.({ rootPath: '/tmp/another-folder', view: watchingView }) })
    act(() => { push?.({ rootPath: ROOT, view: { inControl: true, holderName: null, lost: false } }) })
    expect(canvas.getState().selection).toStrictEqual([node])
    expect(getActivePanelId()).toBe('editor-1')
    expect(document.activeElement).toBe(field)
  })
})

/** Where each panel kind takes input, as the shipped components mark it. */
const PANEL_KINDS: Array<{ kind: string; html: string; target: string }> = [
  { kind: 'editor', html: '<div class="monaco-editor"><textarea class="inputarea"></textarea></div>', target: 'textarea' },
  { kind: 'terminal', html: '<div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div>', target: 'textarea' },
  { kind: 'chat', html: '<textarea data-chat-composer-input></textarea><button>Send</button>', target: 'textarea' },
  { kind: 'document', html: '<div data-pdf-viewer tabindex="0"><canvas></canvas></div>', target: '[data-pdf-viewer]' },
  { kind: 'board', html: '<div data-board-card draggable="true">Card</div>', target: '[data-board-card]' },
  { kind: 'map', html: '<div data-map-node contenteditable="true">Idea</div>', target: '[data-map-node]' },
  { kind: 'artifact', html: '<div data-artifact-viewer><button>Run</button></div>', target: 'button' },
  { kind: 'browser picture', html: '<div data-browser-picture-box tabindex="0"><img alt=""></div>', target: '[data-browser-picture-box]' },
]
const PLACES: Array<{ place: string; root: string; wrap: (inner: string) => string }> = [
  { place: 'on the canvas', root: 'main-window-shell-root', wrap: inner => `<div data-node-id="n1"><div data-panel-content>${inner}</div><div data-resize-handle></div></div>` },
  { place: 'in a dock window', root: 'dock-window-root', wrap: inner => `<div data-dock-zone="center"><div data-panel-host>${inner}</div></div>` },
  { place: 'tabs only', root: 'main-window-shell-root', wrap: inner => `<div data-dock-zone="center"><div data-panel-host>${inner}</div></div>` },
]

describe('T-I-23.3.14 nothing inside a panel responds on a watching screen (REQ-012)', () => {
  let stop: () => void = () => {}
  beforeEach(() => { resetWorkspaceControlForTests(); seedWorkspace(); useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false }) })
  afterEach(() => { stop(); document.body.innerHTML = '' })

  for (const { place, root, wrap } of PLACES) {
    for (const { kind, html, target: selector } of PANEL_KINDS) {
      it(`${kind} ${place}: a click, key, drag, resize and drop never reach it, each flashes the strip once, and the panel is unchanged (AC1, AC2)`, () => {
        stop = installWorkspaceControl(() => 'ws-1')
        const area = document.createElement('div')
        area.className = root
        area.innerHTML = wrap(html)
        document.body.appendChild(area)
        const target = area.querySelector<HTMLElement>(selector)!
        const before = target.outerHTML
        const reached = vi.fn()
        for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput', 'dragstart', 'drop', 'paste']) target.addEventListener(type, reached)
        const count = () => useControlStore.getState().nudge?.count ?? 0

        act(() => { fire(target, new MouseEvent('pointerdown', { bubbles: true })); fire(target, new MouseEvent('mousedown', { bubbles: true })); fire(target, new MouseEvent('click', { bubbles: true })) })
        expect(count()).toBe(1)
        act(() => { fire(target, new KeyboardEvent('keydown', { key: 'x', bubbles: true })); fire(target, new InputEvent('beforeinput', { bubbles: true })) })
        expect(count()).toBe(2)
        // A held key's repeats are the same gesture.
        act(() => { fire(target, new KeyboardEvent('keydown', { key: 'x', repeat: true, bubbles: true })) })
        expect(count()).toBe(2)
        act(() => { fire(target, new MouseEvent('pointerdown', { bubbles: true })); fire(target, new Event('dragstart', { bubbles: true })) })
        expect(count()).toBe(3)
        const handle = area.querySelector('[data-resize-handle]')
        if (handle) act(() => { fire(handle, new MouseEvent('pointerdown', { bubbles: true })) })
        act(() => { fire(target, new Event('drop', { bubbles: true })) })
        expect(count()).toBe(handle ? 5 : 4)
        act(() => { fire(target, new Event('paste', { bubbles: true })) })
        expect(count()).toBe(handle ? 6 : 5)

        expect(reached).not.toHaveBeenCalled()
        // Only the strip signals: no attribute, class or style lands on the panel.
        expect(target.outerHTML).toBe(before)
      })
    }
  }

  it('a tab click, ⌘C / Ctrl+C and right-button pan pass with no flash; the strip, the window controls and the Show sidebar toggles are not gated (AC5, AC6)', () => {
    stop = installWorkspaceControl(() => 'ws-1')
    const area = document.createElement('div')
    area.className = 'main-window-shell-root'
    area.innerHTML = '<div data-tab-panel-id="p1">notes.md</div><div data-panel-host><textarea></textarea></div><div data-control-strip><button>Take control</button></div><div data-window-controls><button>Close</button></div><div data-window-chrome><button aria-label="Show sidebar">s</button></div>'
    document.body.appendChild(area)
    const tab = area.querySelector('[data-tab-panel-id]')!
    const field = area.querySelector('textarea')!
    const clicks = vi.fn()
    tab.addEventListener('click', clicks)
    const keys = vi.fn()
    field.addEventListener('keydown', keys)
    const take = vi.fn()
    area.querySelector('[data-control-strip] button')!.addEventListener('click', take)
    const close = vi.fn()
    area.querySelector('[data-window-controls] button')!.addEventListener('click', close)
    // The floating Show sidebar toggle is window chrome (MainWindowShell's mark): a press reaches it (GAP-019).
    const toggle = area.querySelector('[data-window-chrome] button')!
    const shown = vi.fn()
    for (const type of ['pointerdown', 'mousedown', 'click']) toggle.addEventListener(type, shown)
    act(() => {
      fire(toggle, new MouseEvent('pointerdown', { bubbles: true })); fire(toggle, new MouseEvent('mousedown', { bubbles: true })); fire(toggle, new MouseEvent('click', { bubbles: true }))
    })
    expect(shown).toHaveBeenCalledTimes(3)
    act(() => {
      fire(tab, new MouseEvent('pointerdown', { bubbles: true })); fire(tab, new MouseEvent('click', { bubbles: true }))
      fire(field, new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }))
      fire(field, new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }))
      fire(field, new MouseEvent('pointerdown', { button: 2, bubbles: true }))
      fire(area.querySelector('[data-control-strip] button')!, new MouseEvent('click', { bubbles: true }))
      fire(area.querySelector('[data-window-controls] button')!, new MouseEvent('click', { bubbles: true }))
    })
    expect(clicks).toHaveBeenCalledTimes(1)
    expect(keys).toHaveBeenCalledTimes(2)
    expect(take).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(useControlStore.getState().nudge).toBeNull()
  })
})

describe('T-I-23.3.18 nothing looks editable while watching: no focus in a panel, nothing added (REQ-015)', () => {
  let push: ((event: unknown) => void) | null = null
  let stop: () => void = () => {}
  beforeEach(() => { resetWorkspaceControlForTests(); seedWorkspace(); api().onControlChanged = (cb: (event: unknown) => void) => { push = cb; return () => {} } })
  afterEach(() => { stop(); delete api().onControlChanged; document.body.innerHTML = '' })

  for (const view of [{ name: 'Watching', lost: false }, { name: 'Lost', lost: true }]) {
    it(`${view.name}: no field, editor or composer holds the caret, and no banner, label or overlay is added inside a panel (AC1, AC2, AC4)`, () => {
      const area = document.createElement('div')
      area.className = 'main-window-shell-root'
      area.innerHTML = '<div data-panel-host="p1"><div class="monaco-editor"><textarea class="inputarea"></textarea></div></div><div data-panel-host="p2"><textarea data-chat-composer-input></textarea></div>'
      document.body.appendChild(area)
      const panels = () => [...area.querySelectorAll('[data-panel-host]')].map(panel => panel.outerHTML)
      const before = panels()
      area.querySelector<HTMLTextAreaElement>('.inputarea')!.focus()
      stop = installWorkspaceControl(() => 'ws-1')
      act(() => { push?.({ rootPath: ROOT, view: { inControl: false, holderName: 'Server Copy', lost: view.lost } }) })
      expect(area.contains(document.activeElement)).toBe(false)
      expect(panels()).toStrictEqual(before)
    })
  }
})

describe('T-I-23.3.19 the strip flashes on a refused action (REQ-016)', () => {
  let stop: () => void = () => {}
  const strip = () => document.querySelector('[data-control-strip]')!
  const body = () => strip().querySelector('[data-control-body]')!.textContent
  const reducedMotion = (reduce: boolean) => {
    window.matchMedia = vi.fn((query: string) => ({ matches: reduce && query === '(prefers-reduced-motion: reduce)', media: query, addEventListener() {}, removeEventListener() {} })) as never
  }
  beforeEach(() => { resetWorkspaceControlForTests(); seedWorkspace(); vi.useFakeTimers(); reducedMotion(false) })
  afterEach(() => { stop(); vi.useRealTimers(); delete (window as { matchMedia?: unknown }).matchMedia; delete api().controlTake })

  it('a refusal shows the flash and the nudge text at once, still at 2.4 s, gone at 2.6 s with the resting text back (AC1, AC7) [Build Spec OQ-1: ruled as built by Matt, 2026-12-12]', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    render(<ControlStrip workspaceId="ws-1" />)
    expect(strip().hasAttribute('data-flash')).toBe(false)
    act(() => { refuseWhileWatching('ws-1') })
    expect(strip().getAttribute('data-flash')).toBe('pulse')
    expect(strip().hasAttribute('data-nudge')).toBe(true)
    expect(body()).toBe("This screen isn't in control, so nothing changed.")
    act(() => { vi.advanceTimersByTime(2400) })
    expect(strip().getAttribute('data-flash')).toBe('pulse')
    act(() => { vi.advanceTimersByTime(200) })
    expect(strip().hasAttribute('data-flash')).toBe(false)
    expect(strip().hasAttribute('data-nudge')).toBe(false)
    expect(body()).toBe('You can watch here. Take control to work here.')
  })

  it('a second refusal at 1.0 s starts the pulse again and keeps it lit to 3.4 s; gone by 3.6 s (AC2)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    render(<ControlStrip workspaceId="ws-1" />)
    act(() => { refuseWhileWatching('ws-1') })
    const first = strip().getAttribute('data-flash-parity')
    act(() => { vi.advanceTimersByTime(1000); refuseWhileWatching('ws-1') })
    // The other of the two keyframes: the pulse runs again from its start.
    expect(strip().getAttribute('data-flash-parity')).not.toBe(first)
    act(() => { vi.advanceTimersByTime(2400) })
    expect(strip().getAttribute('data-flash')).toBe('pulse')
    act(() => { vi.advanceTimersByTime(200) })
    expect(strip().hasAttribute('data-flash')).toBe(false)
  })

  it('under Reduce Motion, read at the refusal, the strip is steady for the same time (AC3)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    render(<ControlStrip workspaceId="ws-1" />)
    reducedMotion(true)
    act(() => { refuseWhileWatching('ws-1') })
    expect(strip().getAttribute('data-flash')).toBe('steady')
    expect(strip().hasAttribute('data-nudge')).toBe(true)
    act(() => { vi.advanceTimersByTime(2400) })
    expect(strip().getAttribute('data-flash')).toBe('steady')
    act(() => { vi.advanceTimersByTime(200) })
    expect(strip().hasAttribute('data-flash')).toBe(false)
    // Turned off again before the next refusal: that one pulses.
    reducedMotion(false)
    act(() => { refuseWhileWatching('ws-1') })
    expect(strip().getAttribute('data-flash')).toBe('pulse')
  })

  it('the same flash in the Lost state, its body back to the Lost text after (AC6)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: true })
    render(<ControlStrip workspaceId="ws-1" />)
    act(() => { refuseWhileWatching('ws-1') })
    expect(strip().getAttribute('data-flash')).toBe('pulse')
    expect(body()).toBe("This screen isn't in control, so nothing changed.")
    act(() => { vi.advanceTimersByTime(2600) })
    expect(body()).toBe('You can watch here until you take it back.')
  })

  it('Take control during a flash removes the strip (AC4)', async () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    api().controlTake = vi.fn(async () => ({ inControl: true, holderName: null, lost: false }))
    render(<ControlStrip workspaceId="ws-1" />)
    act(() => { refuseWhileWatching('ws-1') })
    await act(async () => { button('Take control').click() })
    expect(document.querySelector('[data-control-strip]')).toBeNull()
  })

  it('a refusal by the server (onControlNudge) flashes it too (AC1)', () => {
    let push: ((event: unknown) => void) | null = null
    api().onControlNudge = (cb: (event: unknown) => void) => { push = cb; return () => {} }
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    stop = installWorkspaceControl(() => 'ws-1')
    render(<ControlStrip workspaceId="ws-1" />)
    act(() => { push?.({ workspaceId: 'ws-1' }) })
    expect(strip().getAttribute('data-flash')).toBe('pulse')
    delete api().onControlNudge
  })

  it('scrolling sets neither attribute (AC7)', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    stop = installWorkspaceControl(() => 'ws-1')
    render(<ControlStrip workspaceId="ws-1" />)
    const target = workspaceArea()
    act(() => { fire(target, new WheelEvent('wheel', { deltaY: 40, bubbles: true })) })
    expect(strip().hasAttribute('data-flash')).toBe(false)
    expect(strip().hasAttribute('data-nudge')).toBe(false)
  })
})
