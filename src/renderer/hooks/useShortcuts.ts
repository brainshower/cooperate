// =============================================================================
// useShortcuts — Global keyboard shortcut listener hook.
// Ported from ShortcutHandler.swift + MainWindowView.installKeyMonitor
// =============================================================================

import { useEffect } from 'react'
import { terminalLineArrow } from '../lib/terminal/terminalKeymap'
import { detectShortcutPlatform, isVoiceAction, terminalControlKey } from '../../shared/shortcutPlatform'
import { isTextSurfaceFocused as isPanelTextSurfaceFocused } from '../shared/PanelKeys'
import { matchShortcutEvent } from '../stores/shortcutStore'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../stores/canvasStore'
import {
  useAppStore,
  getActiveCanvasOps,
  getActiveCanvasPanelId,
  getWorkspaceCanvasStore,
} from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { resolvePanelById } from '../lib/workspace/panelReveal'
import { getNodeActivePanelId } from '../panels/nodeDockRegistry'
import { focusedNodeId as focusedNodeIdOf } from '../stores/canvas/selectionModel'
import type { ShortcutAction } from '../../shared/types'
import { documentActionTarget, runAction } from '../lib/runAction'
import { notePointer } from '../lib/quickChatShortcut'
import { refuseWhileWatching } from '../lib/workspace/workspaceControl'
import { useSwitcherStore } from '../canvas/switcher/switcherStore'
import { isSwitcherKey } from '../../shared/switcherKeys'
import { getMediaPlayback } from '../media/mediaPlayback'

// ensureWorkspaceFolder lives in lib/runAction now; re-exported here for the
// panels/pages that still import it from this module.
export { ensureWorkspaceFolder } from '../lib/runAction'

// Cmd+Arrow panel navigation — moves the selection cursor between nodes.
const NAVIGATE_ACTIONS = new Set<ShortcutAction>([
  'navigateUp', 'navigateDown', 'navigateLeft', 'navigateRight',
])

// Shift+Arrow canvas panning.
const PAN_ACTIONS = new Set<ShortcutAction>([
  'panUp', 'panDown', 'panLeft', 'panRight',
])

const VIDEO_SEEK_SECONDS = 10

function handleVideoShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
  const toggle = event.code === 'Space'
  if (!toggle && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false

  const target = event.target
  if (!(target instanceof HTMLElement)) return false
  const doc = target.ownerDocument
  const bodyFocused = target === doc.body || target === doc.documentElement
  // Other focused elements, including controls in the caption strip, keep their keys.
  const player = target.matches('video, [data-media-player]')
    ? target.closest<HTMLElement>('[data-media-player]')
    : null
  const panelId = bodyFocused ? getActivePanelId() : player?.dataset.mediaPlayer
  const playback = panelId ? getMediaPlayback(panelId) : null
  const video = playback?.element
  if (!playback || !(video instanceof HTMLVideoElement) || !video.isConnected) return false
  if (bodyFocused && video.closest('[data-node-active="false"]')) return false
  if (video.checkVisibility?.({ visibilityProperty: true }) === false) return false
  if (doc.fullscreenElement && !doc.fullscreenElement.contains(video)) return false
  if (Array.from(doc.querySelectorAll('[aria-modal="true"], [role="menu"]'))
    .some(overlay => overlay.checkVisibility?.({ visibilityProperty: true }) !== false)) return false

  event.preventDefault()
  event.stopPropagation()
  if (event.repeat || video.error) return true

  if (toggle) {
    playback.endRange()
    if (video.paused || video.ended) void video.play().catch(() => {})
    else video.pause()
  } else if (playback.hasMetadata) {
    const offset = event.key === 'ArrowLeft' ? -VIDEO_SEEK_SECONDS : VIDEO_SEEK_SECONDS
    const time = Math.min(video.duration, Math.max(0, video.currentTime + offset))
    if (time !== video.currentTime) {
      playback.endRange()
      video.currentTime = time
    }
  }
  return true
}

/**
 * Whether a terminal panel currently holds input focus, derived from the
 * canonical active-panel pointer (lib/activePanel). When a terminal is focused,
 * most keystrokes must pass through to xterm.js, so the shortcut handler uses
 * this to bail out of non-Cmd shortcuts.
 *
 * Primary path: the active panel id resolves to a `terminal` panel → true.
 * Fallback: the active id is a CANVAS container (a canvas is itself the active
 * panel when a node was focused only via the canvas), so descend into the
 * focused node's per-node dock to find its active leaf panel, and check that.
 * A node holding a terminal tab beside an editor reports correctly per the
 * visible tab.
 *
 * Exported (and pure — reads only module/store state) so it can be unit-tested.
 */
export function computeTerminalHasFocus(): boolean {
  const activeId = getActivePanelId()
  if (!activeId) return false

  const activePanel = resolvePanelById(activeId)
  if (activePanel?.type === 'terminal') return true

  // Canvas container active: the real input-focus panel is the focused node's
  // active dock leaf. Resolve via the active canvas store's focusedNodeId.
  if (activePanel?.type === 'canvas') {
    const canvasPanelId = getActiveCanvasPanelId()
    if (!canvasPanelId) return false
    const canvasStore =
      getActiveCanvasOps()?.storeApi ??
      getWorkspaceCanvasStore(useAppStore.getState().selectedWorkspaceId)
    const state = canvasStore?.getState()
    const focusedNodeId = state ? focusedNodeIdOf(state) : null
    if (!focusedNodeId) return false
    const leafId = getNodeActivePanelId(canvasPanelId, focusedNodeId)
    if (!leafId) return false
    return resolvePanelById(leafId)?.type === 'terminal'
  }

  return false
}

/**
 * Registers global keyboard shortcut listeners on `document`.
 *
 * Handles:
 * - Shortcut action dispatch (new panel, close, zoom, focus, etc.)
 * - Modifier key tracking for hint overlay (Cmd hold for 750ms)
 *
 * Must be called once at the top-level component (e.g. App.tsx).
 */
export function useShortcuts(windowCanvasStore?: StoreApi<CanvasStore>): void {
  useEffect(() => {
    // Resolve the *active* canvas store at call time rather than binding to the
    // context store captured on mount. The visible canvas is a per-panel store;
    // getActiveCanvasOps derives it from the canonical active panel (see
    // lib/activePanel + canvasAccess), falling back to the workspace's primary
    // canvas.
    // Routing every canvas action through the active store keeps keyboard
    // navigation/pan/zoom acting on the canvas actually on screen. Falls back to
    // the explicitly supplied store for detached-window shells.
    const canvasStore = () => (
      getActiveCanvasOps()?.storeApi ??
      windowCanvasStore ??
      getWorkspaceCanvasStore(useAppStore.getState().selectedWorkspaceId)
    )?.getState()

    // Subscribe to native-menu dispatches. The menu fires this on every File /
    // View / Terminal / etc. item that maps to a runnable action.
    const unsubscribeMenu = window.electronAPI.onMenuTriggerAction((action) => {
      runAction(action, windowCanvasStore, {source:'menu'}).catch(() => { /* noop — menu actions are best-effort */ })
    })

    // Context actions caught by a guest before-input-event hook (browser
    // WebContentsView, extension <webview>) arrive here; the guest hook already
    // prevented the key, so this is the one run (REQ-023 AC2/AC3).
    const unsubscribeContext = window.electronAPI.onContextAction?.((action, dictationTargetId) => {
      runAction(action, windowCanvasStore, {fromGuest:true, dictationTargetId}).catch(() => { /* noop */ })
    }) ?? (() => {})

    // Native "Layouts" menu → load a saved layout into the active canvas.
    const unsubscribeLoadLayout = window.electronAPI.onMenuLoadLayout((name) => {
      import('../lib/layouts')
        .then((m) => m.loadLayoutIntoActiveCanvas(name))
        .catch(() => { /* best-effort */ })
    })

    function handleKeyDown(e: KeyboardEvent) {
      const { shortcutRecording } = useUIStore.getState()
      if (shortcutRecording) return
      // Help owns these keys before canvas, video and custom shortcuts see them.
      if (e.target instanceof Element && e.target.closest('[data-testid="quick-view"]') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        ['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) return
      // --- Detect whether a terminal panel is focused ---
      // When a terminal has focus, most keyboard events must pass through to
      // xterm.js. Only app-level shortcuts (Cmd+<key>, Ctrl+Tab, etc.) should
      // be intercepted; everything else belongs to the terminal.
      const terminalHasFocus = computeTerminalHasFocus()
      if (terminalHasFocus) {
        const platform = detectShortcutPlatform()
        if (platform === 'darwin' && terminalLineArrow(e)) return
        if (platform === 'linux' && e.ctrlKey && !e.metaKey && !e.altKey && terminalControlKey(e.key, e.code, e.shiftKey)) return
      }

      // Voice bindings run before hard-coded Cmd+A/G and other typing guards.
      const voiceAction = matchShortcutEvent(e)
      if (voiceAction === 'switchWorkspaceWindow') {
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      if (voiceAction && isVoiceAction(voiceAction)) {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) void runAction(voiceAction, windowCanvasStore).catch(() => {})
        return
      }
      // Phase 13 INV-05: while the switcher is open, Tab / arrows / Escape are
      // its keys (useSwitcherKeys owns them); the Escape branch below must not
      // clear the selection underneath. The switcher chord itself still routes
      // through here to runAction, which steps the open switcher (REQ-018.8).
      const switcherOpen = useSwitcherStore.getState().open
      if (switcherOpen && isSwitcherKey(e.key)) {
        const chord = matchShortcutEvent(e)
        if (chord !== 'focusNext' && chord !== 'focusPrevious') return
      }

      if (!switcherOpen && !useUIStore.getState().showCommandPalette && handleVideoShortcut(e)) return

      // Bare Space temporarily activates Hand when the focused surface leaves
      // the key to the canvas. Modified keys can match the persistent tool shortcut.
      if (
        e.code === 'Space' &&
        !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        !terminalHasFocus && !isTextSurfaceFocused() &&
        !(e.target instanceof Element && e.target.closest('[data-cate-agent-host]')) &&
        // Surfaces that own Space, named (not by role: a clicked button keeps focus, and Space must
        // still pan after a click; Pi Agent Panel GAP-054). PDF Thumbnails REQ-003 AC4: the page
        // thumbnails list; REQ-001 AC5: its header toggle and pop-out button, only when focused by
        // keyboard (they record that on focus; any key press makes :focus-visible match, so it can't be read here).
        // The toolbar's Voice and canvas tool toggles work the same way.
        !(e.target instanceof Element && e.target.closest('[data-pdf-thumbnails], [data-pdf-thumbnails-toggle][data-keyboard-focus], [data-pdf-pages-popout][data-keyboard-focus], [data-toolbar-voice][data-keyboard-focus], [data-testid="canvas-tool-toggle"][data-keyboard-focus]'))
      ) {
        const uiNow = useUIStore.getState()
        if (!uiNow.showCommandPalette) {
          e.preventDefault()
          if (!e.repeat) useUIStore.setState({ spacePanHeld: true })
        }
        return
      }

      // --- Selection shortcuts (hardcoded) ---

      // Cmd+A — select all
      if (e.metaKey && !e.shiftKey && e.key === 'a') {
        // Don't select-all if a text input/editor/terminal is focused
        if (terminalHasFocus) return
        const isEditable = isTextSurfaceFocused()
        if (!isEditable) {
          e.preventDefault()
          e.stopPropagation()
          canvasStore()?.selectAll()
          return
        }
      }

      // Release to Canvas (Phase 13 REQ-010.4) — matched BEFORE the Escape
      // branch, which fires on Escape regardless of modifiers and would clear
      // the selection. It has no typing guard: the point is to leave a
      // terminal, Monaco or a page, and the capture-phase prevent keeps the
      // chord (and its auto-repeats) from reaching that surface.
      if (matchShortcutEvent(e) === 'releaseToCanvas') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) runAction('releaseToCanvas', windowCanvasStore).catch(() => { /* noop */ })
        return
      }

      // Escape — clear selection and revert to the Select tool (when no overlay
      // is open) so the user is never stuck in the Hand tool.
      if (e.key === 'Escape') {
        // Panel text surfaces own Escape, including release drafts.
        if (e.target instanceof Element && e.target.closest('[data-panel-key-scope]') && isPanelTextSurfaceFocused(e.target)) return
        // DGAP-025: an open menu owns Escape — it closes itself. Clearing the canvas
        // selection here would also unfocus the panel the menu was opened from, so
        // its next right-click would land on that panel's focus cover and do nothing.
        if (e.target instanceof Element && e.target.closest('[role="menu"]')) return
        // An open modal dialog owns Escape too, wherever focus sits: cancelling it must
        // leave the canvas selection as it was.
        if (document.querySelector('dialog[open]')) return
        // Settings that fill a narrow panel close on Escape and return to that panel (Narrow Panels
        // REQ-003, REQ-009): stepping out too would leave a Browser's page as a still picture.
        if (e.target instanceof Element && e.target.closest('[data-settings-sheet][data-fill]')) return
        if (terminalHasFocus) return
        const ui = useUIStore.getState()
        if (!ui.showCommandPalette) {
          canvasStore()?.clearSelection()
          if (ui.activeTool !== 'select') ui.setActiveTool('select')
          // Don't prevent default — Escape might also close other things
          return
        }
      }

      // Delete/Backspace — delete selection
      // Skip when Cmd is held so Cmd+Backspace routes to the `deleteNode`
      // shortcut below (which deletes the currently focused panel).
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey) {
        if (terminalHasFocus) return
        // The sidebar (workspace list / file explorer) owns Delete/Backspace
        // when focused, so its own handler can delete the multi-selection.
        if (isSidebarKeyNavFocused()) return
        const state = canvasStore()
        if (state && state.selection.length > 0) {
          // Don't delete if a text input is focused
          const isEditable = isTextSurfaceFocused()
          if (!isEditable) {
            e.preventDefault()
            e.stopPropagation()
            // Always-On Server REQ-020 AC2: wherever the key lands (the window's
            // body after a click on empty chrome too), a screen not in control
            // deletes nothing and the strip nudges.
            if (refuseWhileWatching(useAppStore.getState().selectedWorkspaceId)) return
            void state.deleteSelection()
            return
          }
        }
      }

      // Enter — activate (focus) the selected-but-unfocused node. Cmd+Arrow
      // navigation selects + centres a node without grabbing keyboard focus so
      // jumps can be chained; Enter is the deliberate "step into this panel"
      // gesture. Skipped while typing, in a terminal, or when a list/overlay
      // owns the key, and only fires when exactly one node is selected and it
      // isn't already focused.
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (terminalHasFocus || isTextSurfaceFocused()) return
        if (isKeyNavFocused() || isSidebarKeyNavFocused()) return
        const uiNow = useUIStore.getState()
        if (uiNow.showCommandPalette) return
        const state = canvasStore()
        if (state && state.selection.length === 1) {
          const id = state.selection[0]
          if (id !== focusedNodeIdOf(state) && state.nodes[id]) {
            e.preventDefault()
            e.stopPropagation()
            state.focusNode(id)
            // Phase 13 REQ-012: Enter also frames the window (Zoom to Focused
            // Panel, animated). focusNode collapsed the selection to it.
            state.zoomToSelection()
            return
          }
        }
      }

      // --- Shortcut matching ---
      const action = matchShortcutEvent(e)
      if (!action) return
      if ((action === 'markdownPreview' || action === 'toggleOutline') && !documentActionTarget(action)) return
      if (action === 'workspaceConfiguration' && !useAppStore.getState().selectedWorkspaceId) return
      if (action === 'tidyUp' || action === 'fitToContents' || action === 'autoLayout') {
        // Terminals leave Cmd/Ctrl+digits to the app, so fitting works from one.
        const fitFromTerminal = action === 'fitToContents' && terminalHasFocus
        if (
          (!fitFromTerminal && (terminalHasFocus || isTextSurfaceFocused())) ||
          isKeyNavFocused() ||
          switcherOpen ||
          useUIStore.getState().showCommandPalette ||
          e.getModifierState('AltGraph') ||
          document.querySelector('dialog[open], [aria-modal="true"]') ||
          !canvasStore()
        )
          return
        if (e.repeat) {
          e.preventDefault()
          return
        }
      }

      // Context Service (REQ-023 AC1): the capture bindings fire on every Cate
      // surface, including while typing in an input, in Monaco or in a
      // terminal — with no typing-suppression guard. A held key must not
      // capture repeatedly, and its auto-repeats must not leak to the surface
      // either (INV-07): prevent every keydown of the chord, run once.
      // The quick chat key (Agent UI Redesign REQ-037 AC6) works from the same places.
      if (action === 'contextReadout' || action === 'contextCopy' || action === 'showRelated' || action === 'quickChat') {
        e.preventDefault()
        e.stopPropagation()
        if (e.repeat) return
        runAction(action, windowCanvasStore).catch(() => { /* noop */ })
        return
      }

      const ui = useUIStore.getState()

      // Monaco owns Control+Space for autocomplete. Other typing surfaces
      // still switch tools, once per press.
      if (action === 'toggleTool') {
        if (e.repeat) return
        if (e.ctrlKey && e.key === ' ' && document.activeElement?.closest('.monaco-editor')) return
      }

      // Cmd+Arrow navigation / Shift+Arrow panning.
      if (NAVIGATE_ACTIONS.has(action) || PAN_ACTIONS.has(action)) {
        // Let an open overlay own the arrow keys.
        if (ui.showCommandPalette) return
        // Let a keyboard-navigable list (e.g. the Search results tree, marked
        // data-keynav) keep its own arrow keys instead of moving the canvas.
        if (isKeyNavFocused()) return
        // Defer to a real text editor (Monaco / input / textarea /
        // contenteditable) so its own Cmd/Shift+Arrow editing keys keep
        // working. The terminal's Mac line-editing keys already returned above.
        if (!terminalHasFocus && isTextSurfaceFocused()) return
        // Navigating deliberately doesn't activate the destination, so drop
        // keyboard focus out of a focused terminal — otherwise its cursor keeps
        // capturing input and the next arrow never reaches the canvas. Also
        // repoint the canonical active panel at the canvas itself: the leaf
        // pointer otherwise stays on the terminal, so computeTerminalHasFocus
        // keeps reporting a focused terminal and bare-key shortcuts (Enter to
        // activate the jump target, Delete, Escape) wrongly stand down.
        if (NAVIGATE_ACTIONS.has(action) && terminalHasFocus) {
          ;(document.activeElement as HTMLElement | null)?.blur()
          setActivePanel(getActiveCanvasPanelId())
        }
      }
      // Context-aware guard: when a real text editor (Monaco, input, textarea,
      // contenteditable) has focus, let Cmd+Z/Y fall through to it natively.
      // Terminals don't consume Cmd+Z/Y, so the canvas still owns undo/redo when
      // a terminal panel is focused.
      if (action === 'undo' || action === 'redo') {
        if (!terminalHasFocus && isTextSurfaceFocused()) return
      }
      // Cmd+Backspace (deleteNode): a focused terminal must keep the chord so the
      // shell can delete-to-line-start (translated to Ctrl+U in terminalRegistry),
      // and a focused text editor must keep it to delete text. Panels stay
      // closable via Cmd+W. Without this, the canvas would close the panel and
      // the keystroke would never reach the shell (issue #172).
      if (action === 'deleteNode') {
        if (terminalHasFocus || isTextSurfaceFocused()) return
        // Cmd+Backspace inside the sidebar deletes the selected workspaces/files
        // — let it bubble to the sidebar's own keydown handler instead of
        // closing a canvas panel.
        if (isSidebarKeyNavFocused()) return
      }

      e.preventDefault()
      e.stopPropagation()

      runAction(action, windowCanvasStore).catch(() => { /* noop */ })
    }

    /**
     * Returns true if focus is inside an editable text surface — native
     * input/textarea (Monaco's inputarea and xterm's helper textarea both are
     * textareas), or a contenteditable element, or a server browser's picture,
     * which sends every key to the page on the server (GAP-053). Used to let
     * Space, Cmd+Z/Y/A and Backspace fall through to the surface instead of
     * triggering canvas actions.
     */
    function isTextSurfaceFocused(): boolean {
      const active = document.activeElement as HTMLElement | null
      if (!active) return false
      if (active instanceof HTMLInputElement) return true
      if (active instanceof HTMLTextAreaElement) return true
      if (active.getAttribute('contenteditable') === 'true') return true
      if (active.closest('[contenteditable="true"], [data-browser-picture-box]')) return true
      return false
    }

    /** True when focus is inside a list that handles its own arrow keys (e.g.
     *  the Search results tree). Such surfaces opt out via `data-keynav` so the
     *  global canvas-navigation shortcuts don't steal their arrow keys. */
    function isKeyNavFocused(): boolean {
      const active = document.activeElement as HTMLElement | null
      return !!active?.closest('[data-keynav]')
    }

    /**
     * True when focus is inside a sidebar list that handles its own
     * Delete/Backspace (workspace list, file explorer). Those containers are
     * tagged with `data-sidebar-keynav`; when one is focused the global canvas
     * delete shortcuts must stand down so the list can delete its selection.
     */
    function isSidebarKeyNavFocused(): boolean {
      const active = document.activeElement as HTMLElement | null
      return !!active?.closest('[data-sidebar-keynav]')
    }

    function clearSpacePan() {
      if (useUIStore.getState().spacePanHeld) useUIStore.setState({ spacePanHeld: false })
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (e.code !== 'Space' || !useUIStore.getState().spacePanHeld) return
      e.preventDefault()
      clearSpacePan()
    }

    document.addEventListener('keydown', handleKeyDown, { capture: true })
    window.addEventListener('keyup', handleKeyUp, { capture: true })
    window.addEventListener('blur', clearSpacePan)
    // Where a quick chat opened from the key goes when its window's title bar is off screen (Agent UI Redesign REQ-034 AC9).
    const trackPointer = (e: PointerEvent) => notePointer({ x: e.clientX, y: e.clientY })
    document.addEventListener('pointermove', trackPointer, { capture: true, passive: true })

    return () => {
      document.removeEventListener('keydown', handleKeyDown, { capture: true })
      window.removeEventListener('keyup', handleKeyUp, { capture: true })
      window.removeEventListener('blur', clearSpacePan)
      clearSpacePan()
      unsubscribeMenu()
      unsubscribeContext()
      unsubscribeLoadLayout()
    }
  }, [windowCanvasStore])
}
