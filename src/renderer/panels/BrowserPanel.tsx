import { useRenderCount } from '../lib/perf/perfClient'
import { takeOverPanel } from '../lib/takeOver'
// =============================================================================
// BrowserPanel — React chrome around a main-owned WebContentsView.
// Provides URL bar with navigation controls and isolated embedded content.
// Ported from BrowserPanel.swift
// =============================================================================

import { registerBrowserZoom } from '../lib/browserZoom'
import { useContext, useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { ArrowLeft, ArrowRight, ArrowClockwise, ArrowUpRight, Camera, Key, Star, Gear, MagnifyingGlass, CaretUp, CaretDown, X } from '@phosphor-icons/react'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useBrowserStore } from '../stores/browserStore'
import { useOptionalCanvasStoreApi, useOptionalCanvasStoreContext } from '../stores/CanvasStoreContext'
import { focusedNodeId } from '../stores/canvas/selectionModel'
import { getActivePanelId, ownsCanvasNodeFocus } from '../lib/activePanel'
import { claimCanvasKeyboard } from '../lib/canvas/releaseToCanvas'
import { mayAutofocusPanel } from '../lib/editor/editorFocus'
import { SEARCH_ENGINE_URLS, isStartPageUrl } from '../../shared/types'
import { UrlSuggestions } from './UrlSuggestions'
import { StartPage } from './StartPage'
import { AgentCursorOverlay } from './AgentCursorOverlay'
import { BrowserSettingsSheet } from './BrowserSettingsSheet'
import { inertWhen, useFillingPane } from '../shared/useFillingPane'
import { useInnerWidth } from '../shared/useInnerWidth'
import { BrowserPasswordManagerPage } from './BrowserPasswordManagerPage'
import { PanelChromeContext } from './panelChrome'
import { createBrowserTabBeside } from '../lib/workspace/panelStack'
import type { BrowserCredentialSuggestion, BrowserJar, BrowserTab } from '../../shared/types'
import type { BrowserPanelProps } from './types'
import type { BrowserShortcutAction } from '../../shared/types'
import { portalRegistry, type BrowserViewport } from '../lib/portalRegistry'
import { releaseAgentCursor, subscribeBrowserContentChanged } from '../lib/browser/agentCursor'
import { writeCateFileDrag } from '../drag/fileDragPayload'
import { isUrl, normalizeUrl, panelFavicon } from './browserUrl'
import { pageLoadErrorFrom } from './browserLoadError'
import { takeRestore } from '../lib/browser/restoredTab'
import { NativeBrowserView } from '../lib/browser/nativeBrowserView'
import { ServedBrowserView } from '../lib/browser/servedBrowserView'
import { BrowserPicture } from './BrowserPicture'
import { useControlStore } from '../lib/workspace/workspaceControl'
import { WebviewErrorOverlay } from './WebviewErrorOverlay'
import { adoptGuestFocus } from '../context/guestFocus'
import { recordHumanPanelWrite } from '../lib/panelWriteHistory'
import { Tooltip } from '../ui/Tooltip'
import {
  BROWSER_PASSWORD_MANAGER_URL,
  isBrowserInternalPage,
} from '../lib/browser/internalPages'
import { browserPartitionKind, partitionFor, DEFAULT_BROWSER_JAR } from '../../shared/browserPartition'
import { isRemoteRuntimeConnection, runtimeConnectionLabel, runtimeServerName } from '../../shared/runtimeConnection'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { remoteLoadErrorFrom } from './browserLoadError'
import { useBrowserLivePageStore } from '../stores/browserLivePageStore'
import { usePanelReload } from './panelReload'
import { useT } from '../i18n'
import { t as translate, type AppKey } from '../../shared/i18n'
import { bindWebviewWatching, type WatchingGuest } from '../canvas/webviewWatching'

// Copy for the session pill. Each label has to be readable at a glance without
// opening settings (T-M-004), and each tooltip has to say what the session
// means and what clicking does.
const JAR_PILL: Record<'research' | 'authenticated' | 'proxy', { labelKey: AppKey; tooltipKey: AppKey }> = {
  research: {
    labelKey: 'panels:browser.jar.agent.label',
    tooltipKey: 'panels:browser.jar.agent.tooltip',
  },
  authenticated: {
    labelKey: 'panels:browser.jar.signedIn.label',
    tooltipKey: 'panels:browser.jar.signedIn.tooltip',
  },
  proxy: {
    labelKey: 'panels:browser.jar.proxy.label',
    tooltipKey: 'panels:browser.jar.proxy.tooltip',
  },
}

function addressBarValue(url: string): string {
  return isStartPageUrl(url) ? '' : url
}

function webviewSeedUrl(url: string): string {
  return isStartPageUrl(url) ? 'about:blank' : url
}

type WebviewElement = NativeBrowserView | ServedBrowserView

const BROWSER_ZOOM_FACTORS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
] as const

const COMPACT_BROWSER_SCALE = 0.75

export const BROWSER_OCCLUDER_SELECTOR = '[data-browser-occluder], [data-toolbar-card], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

/** Canvas zoom leaves the rects of nested or flush elements tiny fractions of a
 *  pixel apart. Less than this is rounding, not a page cut off or covered. */
const EDGE_TOLERANCE_PX = 0.5

/** How long an unfocused panel may stay blank before it says to click: long
 *  enough for a still picture being captured to arrive. */
const CLICK_HINT_DELAY_MS = 500

function intersects(a: DOMRect, b: DOMRect): boolean {
  return b.width > 0 && b.height > 0
    && Math.min(a.right, b.right) - Math.max(a.left, b.left) > EDGE_TOLERANCE_PX
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > EDGE_TOLERANCE_PX
}

/** Whether `outer` contains `inner` along one axis. */
function contains(outerStart: number, outerEnd: number, innerStart: number, innerEnd: number): boolean {
  return innerStart >= outerStart - EDGE_TOLERANCE_PX && innerEnd <= outerEnd + EDGE_TOLERANCE_PX
}

// Native views do not inherit renderer clipping or stacking contexts.
function coveredByCanvasOrClip(frame: HTMLElement, rect: DOMRect): boolean {
  for (let parent = frame.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const bounds = parent.getBoundingClientRect()
    const clipsX = /^(hidden|clip|scroll|auto)$/.test(style.overflowX || style.overflow)
    const clipsY = /^(hidden|clip|scroll|auto)$/.test(style.overflowY || style.overflow)
    if (bounds.width > 0 && clipsX && !contains(bounds.left, bounds.right, rect.left, rect.right)) return true
    if (bounds.height > 0 && clipsY && !contains(bounds.top, bounds.bottom, rect.top, rect.bottom)) return true

    if (!parent.hasAttribute('data-node-id')) continue
    const ownZ = Number(getComputedStyle(parent).zIndex) || 0
    for (const sibling of parent.parentElement?.children ?? []) {
      if (!(sibling instanceof HTMLElement) || sibling === parent || !sibling.hasAttribute('data-node-id')) continue
      const siblingStyle = getComputedStyle(sibling)
      const siblingZ = Number(siblingStyle.zIndex) || 0
      const above = siblingZ > ownZ || (siblingZ === ownZ && !!(parent.compareDocumentPosition(sibling) & Node.DOCUMENT_POSITION_FOLLOWING))
      if (above && siblingStyle.visibility !== 'hidden' && siblingStyle.display !== 'none' && Number(siblingStyle.opacity || 1) > 0 && intersects(rect, sibling.getBoundingClientRect())) return true
    }
  }
  return false
}

/** The part of the page still showing in the window, as CSS percentages of its
 *  frame, or null when none of it is. */
function showingPart(frame: HTMLElement, rect: DOMRect): { left: string; top: string; width: string; height: string } | null {
  let left = Math.max(rect.left, 0)
  let top = Math.max(rect.top, 0)
  let right = Math.min(rect.right, window.innerWidth)
  let bottom = Math.min(rect.bottom, window.innerHeight)
  for (let parent = frame.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const bounds = parent.getBoundingClientRect()
    if (bounds.width > 0 && /^(hidden|clip|scroll|auto)$/.test(style.overflowX || style.overflow)) {
      left = Math.max(left, bounds.left)
      right = Math.min(right, bounds.right)
    }
    if (bounds.height > 0 && /^(hidden|clip|scroll|auto)$/.test(style.overflowY || style.overflow)) {
      top = Math.max(top, bounds.top)
      bottom = Math.min(bottom, bounds.bottom)
    }
  }
  if (right <= left || bottom <= top) return null
  return {
    left: `${(left - rect.left) / rect.width * 100}%`,
    top: `${(top - rect.top) / rect.height * 100}%`,
    width: `${(right - left) / rect.width * 100}%`,
    height: `${(bottom - top) / rect.height * 100}%`,
  }
}

/** Narrow Panels REQ-008: the toolbar takes two rows. Not laid out yet (0) counts as wide. */
export function isBrowserToolbarNarrow(innerWidth: number): boolean {
  return innerWidth > 0 && innerWidth < 478
}

function hasFocusedControl(): boolean {
  const el = document.activeElement
  return !!el && el !== document.body && el !== document.documentElement
}

function isTextEntryFocused(): boolean {
  const el = document.activeElement as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** Joined clients always stream. The host streams locally only while watching. */
export function browserUsesPicture(joinedClient: boolean, hosted: boolean, inControl: boolean): boolean {
  return joinedClient || (hosted && !inControl)
}

export function browserViewportScale(
  viewport: BrowserViewport,
  container: { width: number; height: number },
): number {
  if (viewport.preset === 'compact') return COMPACT_BROWSER_SCALE
  if (container.width <= 0 || container.height <= 0) return 0.5
  return Math.min(1, container.width / viewport.width, container.height / viewport.height)
}

/** Native content is sized in window coordinates, outside the renderer's CSS
 * transform tree, so reproduce every scale that would have affected a webview. */
export function browserNativeZoomFactor(
  browserZoom: number,
  viewportScale: number,
  canvasZoom: number,
): number {
  return browserZoom * viewportScale * canvasZoom
}

// Browser guests are isolated documents, so the renderer's global scrollbar
// styles do not reach them. Inject a visible horizontal thumb using the current
// Cate theme; this leaves each page's overflow behavior intact.
export function browserGuestScrollbarCss(): string {
  const vars = getComputedStyle(document.documentElement)
  const thumb = vars.getPropertyValue('--scrollbar-thumb').trim() || 'rgba(255,255,255,0.15)'
  const hover = vars.getPropertyValue('--scrollbar-thumb-hover').trim() || 'rgba(255,255,255,0.25)'
  return (
    '::-webkit-scrollbar{width:8px;height:8px}' +
    '::-webkit-scrollbar-track{background:transparent}' +
    `::-webkit-scrollbar-thumb{background:${thumb};border-radius:9999px}` +
    `::-webkit-scrollbar-thumb:hover{background:${hover}}` +
    '::-webkit-scrollbar-corner{background:transparent}'
  )
}

interface AutofillPopup {
  targetId: string
  rect: { left: number; bottom: number; width: number; height: number }
  suggestions: BrowserCredentialSuggestion[]
}

function BrowserWebviewSlot({
  initialTab,
  panelId,
  nodeId,
  src,
  partition,
  workspaceId,
  jar,
  storeKey,
  hosted,
  onUnavailable,
  active,
  hidden,
  viewport,
  displayScale,
  browserZoomFactor,
  canvasBacked,
  focused,
  alwaysLive,
  onElement,
}: {
  panelId: string
  /** The canvas window holding this browser; absent for a docked browser. */
  nodeId?: string
  initialTab: BrowserTab
  src: string
  partition: string
  /** Main picks a remote workspace's store and route from it (INV-04). */
  workspaceId: string
  jar: BrowserJar
  /** Empty for a local workspace; for a remote one, changes when the panel
   *  moves to another workspace, so the view is made again with its store. */
  storeKey: string
  hosted: boolean
  /** The view couldn't be made (a remote workspace's route didn't start). */
  onUnavailable?: () => void
  active: boolean
  hidden: boolean
  viewport: BrowserViewport
  displayScale: number
  browserZoomFactor: number
  canvasBacked: boolean
  focused: boolean
  alwaysLive: boolean
  onElement(element: WebviewElement | null): void
}) {
  const t = useT()
  const canvasStoreApi = useOptionalCanvasStoreApi()
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const previewRef = useRef<string | null>(null)
  const previewCaptureInFlightRef = useRef(false)
  const previewCaptureRequestedRef = useRef(false)
  const previewGenerationRef = useRef(0)
  const previewCapturedGenerationRef = useRef(-1)
  const previewModeRef = useRef(false)
  const nativeVisibleRef = useRef(false)
  // Where to say that a focused page must be fully visible; null when it is.
  const [notFullyVisible, setNotFullyVisible] = useState<ReturnType<typeof showingPart>>(null)
  const capturePreviewRef = useRef<() => void>(() => {})
  const [view, setView] = useState<NativeBrowserView | null>(null)
  const scheduleLayoutRef = useRef<() => void>(() => {})
  const layoutInputsRef = useRef({
    active,
    hidden,
    displayScale,
    browserZoomFactor,
    canvasBacked,
    focused,
    alwaysLive,
  })
  layoutInputsRef.current = {
    active,
    hidden,
    displayScale,
    browserZoomFactor,
    canvasBacked,
    focused,
    alwaysLive,
  }
  const onElementRef = useRef(onElement)
  onElementRef.current = onElement
  const tabRef = useRef(initialTab)
  const srcRef = useRef(src)
  srcRef.current = src
  const createRef = useRef({ workspaceId, jar, onUnavailable })
  createRef.current = { workspaceId, jar, onUnavailable }

  useEffect(() => {
    let cancelled = false
    let created: NativeBrowserView | null = null
    const { workspaceId: viewWorkspaceId, jar: viewJar } = createRef.current
    const unavailable = () => { if (!cancelled) createRef.current.onUnavailable?.() }
    const restoring = hosted && takeRestore(tabRef.current, srcRef.current)
    void NativeBrowserView.create({
      panelId, partition, workspaceId: viewWorkspaceId, jar: viewJar,
      ...(hosted && { hostedUrl: srcRef.current }),
      ...(restoring && { restoring }),
    }).then((next) => {
      if (!next || cancelled) {
        next?.dispose()
        if (!next) unavailable()
        return
      }
      created = next
      setView(next)
      onElementRef.current(next)
      requestAnimationFrame(() => {
        if (!cancelled && !hosted) next.loadInitialURL(srcRef.current, takeRestore(tabRef.current, srcRef.current))
      })
    }, unavailable)
    return () => {
      cancelled = true
      onElementRef.current(null)
      created?.dispose()
    }
  }, [panelId, partition, storeKey, hosted])

  const capturePreview = useCallback(() => {
    if (!view || previewCapturedGenerationRef.current === previewGenerationRef.current) return
    if (previewCaptureInFlightRef.current) {
      previewCaptureRequestedRef.current = true
      return
    }
    const generation = previewGenerationRef.current
    previewCaptureInFlightRef.current = true
    previewCaptureRequestedRef.current = false
    void view.capturePage().then((dataUrl) => {
      if (dataUrl && generation === previewGenerationRef.current) {
        previewRef.current = dataUrl
        previewCapturedGenerationRef.current = generation
        setPreview(dataUrl)
      }
    }).catch(() => {}).finally(() => {
      previewCaptureInFlightRef.current = false
      if (previewCaptureRequestedRef.current) {
        previewCaptureRequestedRef.current = false
        queueMicrotask(() => capturePreviewRef.current())
      }
    })
  }, [view])
  capturePreviewRef.current = capturePreview

  useEffect(() => subscribeBrowserContentChanged(panelId, () => {
    previewGenerationRef.current += 1
    const inputs = layoutInputsRef.current
    if (inputs.active && (inputs.hidden || (inputs.canvasBacked && !inputs.focused && !inputs.alwaysLive))) {
      capturePreview()
    }
  }), [panelId, capturePreview])

  useEffect(() => {
    if (!view) return
    const markPreviewStale = () => {
      previewGenerationRef.current += 1
    }
    const captureIfHidden = () => {
      const inputs = layoutInputsRef.current
      if (inputs.active && (!nativeVisibleRef.current || inputs.hidden || (inputs.canvasBacked && !inputs.focused && !inputs.alwaysLive))) {
        capturePreview()
      }
    }
    view.addEventListener('did-start-loading', markPreviewStale)
    view.addEventListener('did-stop-loading', captureIfHidden)
    return () => {
      view.removeEventListener('did-start-loading', markPreviewStale)
      view.removeEventListener('did-stop-loading', captureIfHidden)
    }
  }, [view, capturePreview])

  // A native WebContentsView cannot participate in the canvas's CSS transform.
  // Track the placeholder's final screen rect and hide the native surface while
  // a gesture is active; the last captured frame remains in the DOM and scales
  // with the rest of the canvas until the gesture settles. Layout sync is
  // event-driven so an idle browser does no renderer-side polling.
  useEffect(() => {
    if (!view) return
    let raf = 0
    let last = ''
    let lastLayout: Parameters<NativeBrowserView['setLayout']>[0] | null = null
    let overlaysDirty = true
    let canvasMotion = false
    let canvasMotionTimer: ReturnType<typeof setTimeout> | null = null

    // REQ-022 c1: publish whether this canvas page is live, and where it sits on
    // its window, for the Show Related overlay. Read-only for the view (INV-05).
    const publishLivePage = (layout: Parameters<NativeBrowserView['setLayout']>[0]) => {
      if (!active || !canvasBacked || !canvasStoreApi || !nodeId) return
      const nodeElement = frameRef.current?.closest<HTMLElement>('[data-node-id]')
      if (!nodeElement || nodeElement.getAttribute('data-node-id') !== nodeId) return
      const zoom = canvasStoreApi.getState().zoomLevel || 1
      const node = nodeElement.getBoundingClientRect()
      const previous = useBrowserLivePageStore.getState().pages[panelId]
      // A hidden page keeps its last rect: mid-gesture the layout rect is stale by design.
      const offset = layout.visible || !previous
        ? { origin: { x: (layout.rect.x - node.left) / zoom, y: (layout.rect.y - node.top) / zoom }, size: { width: layout.rect.width / zoom, height: layout.rect.height / zoom } }
        : previous.offset
      useBrowserLivePageStore.getState().publish({ panelId, nodeId, canvas: canvasStoreApi, live: layout.visible, offset })
    }

    const setLayout = (layout: Parameters<NativeBrowserView['setLayout']>[0]) => {
      const signature = JSON.stringify(layout)
      publishLivePage(layout)
      if (signature === last) return
      last = signature
      lastLayout = layout
      if (nativeVisibleRef.current && !layout.visible && !previewModeRef.current) {
        previewGenerationRef.current += 1
        capturePreview()
      }
      if (hosted && layout.visible && !nativeVisibleRef.current) {
        // Discard even a late motion preview once the native page is back.
        previewGenerationRef.current++
        setPreview(null)
      }
      nativeVisibleRef.current = layout.visible
      view.setLayout(hosted ? { ...layout, deviceScale: window.devicePixelRatio } : layout)
    }

    const sync = () => {
      raf = 0
      const frame = frameRef.current
      if (frame) {
        const inputs = layoutInputsRef.current
        const canvasZoom = inputs.canvasBacked
          ? canvasStoreApi?.getState().zoomLevel ?? 1
          : 1
        if (!inputs.active) {
          setNotFullyVisible(null)
          const rect = frame.getBoundingClientRect()
          setLayout({
            rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
            rendererSize: { width: window.innerWidth, height: window.innerHeight },
            visible: false,
            zoomFactor: browserNativeZoomFactor(
              inputs.browserZoomFactor,
              inputs.displayScale,
              canvasZoom,
            ),
          })
          return
        }

        const gesture = document.body.classList.contains('canvas-interacting')
          || document.body.classList.contains('canvas-dragging')
          || document.body.classList.contains('canvas-zooming')

        // The DOM preview follows canvas transforms while a gesture is active.
        // Hide the native surface once, then defer its expensive bounds/zoom
        // updates until the gesture settles instead of relaying every frame to
        // main and forcing Chromium to rerasterize the page each time.
        if (gesture || canvasMotion) {
          capturePreview()
          const rect = frame.getBoundingClientRect()
          setLayout({
            rect: lastLayout?.rect ?? { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
            rendererSize: { width: window.innerWidth, height: window.innerHeight },
            visible: false,
            zoomFactor: lastLayout?.zoomFactor ?? browserNativeZoomFactor(
              inputs.browserZoomFactor,
              inputs.displayScale,
              canvasZoom,
            ),
          })
          return
        }

        const rect = frame.getBoundingClientRect()
        const fullyOnscreen = contains(0, window.innerWidth, rect.left, rect.right)
          && contains(0, window.innerHeight, rect.top, rect.bottom)
        let uncoveredRight = rect.right
        if (overlaysDirty) {
          syncOverlayPositionObservers()
          overlaysDirty = false
        }
        const occluders = [...overlayPositionObservers.keys()]
        // Web Animations change the painted bounds without style mutations.
        // Recheck through their final frame, then return to event-driven layout.
        if ([...occluders, ...nodePositionObservers.keys()].some(element => element.getAnimations?.().some(animation => animation.playState === 'running'))) schedule()
        // A menu or dialog covers the page only until it closes; a toolbar stays.
        let underToolbar = false
        const obscuredByChrome = occluders.some((element) => {
            const overlay = element.getBoundingClientRect()
            const ownSlideout = element.dataset.questionSlideout?.endsWith(`:${panelId}`) && element.dataset.placement === 'overlay'
            if (ownSlideout && !inputs.canvasBacked) { uncoveredRight = Math.min(uncoveredRight, overlay.left); return false }
            const covers = intersects(rect, overlay)
            if (covers && element.matches('[data-toolbar-card]')) underToolbar = true
            return covers
          })
        const cutOffOrCovered = !fullyOnscreen || coveredByCanvasOrClip(frame, rect)
        const part = inputs.canvasBacked && inputs.focused && !inputs.hidden && (cutOffOrCovered || underToolbar)
          ? showingPart(frame, rect)
          : null
        setNotFullyVisible(current => JSON.stringify(current) === JSON.stringify(part) ? current : part)
        const visible = inputs.active
          && !inputs.hidden
          && (!inputs.canvasBacked || inputs.focused || inputs.alwaysLive)
          && !cutOffOrCovered
          && !obscuredByChrome
          && rect.width > 1
          && rect.height > 1
        const layout = {
          rect: { x: rect.left, y: rect.top, width: Math.max(0, uncoveredRight - rect.left), height: rect.height },
          rendererSize: { width: window.innerWidth, height: window.innerHeight },
          visible,
          zoomFactor: browserNativeZoomFactor(
            inputs.browserZoomFactor,
            inputs.displayScale,
            canvasZoom,
          ),
        }
        setLayout(layout)
      }
    }

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(sync)
    }
    scheduleLayoutRef.current = schedule

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(schedule)
    if (frameRef.current) resizeObserver?.observe(frameRef.current)

    const bodyClassObserver = new MutationObserver(schedule)
    bodyClassObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
    })

    // Renderer overlays are usually portalled outside the panel. Child-list
    // changes are enough to notice them without watching every class/style
    // mutation in the application.
    const overlayPositionObservers = new Map<HTMLElement, MutationObserver>()
    const nodePositionObservers = new Map<HTMLElement, MutationObserver>()
    const syncOverlayPositionObservers = () => {
      const overlays = new Set(document.querySelectorAll<HTMLElement>(BROWSER_OCCLUDER_SELECTOR))
      for (const [element, observer] of overlayPositionObservers) {
        if (overlays.has(element)) continue
        observer.disconnect()
        overlayPositionObservers.delete(element)
      }
      for (const element of overlays) {
        if (overlayPositionObservers.has(element)) continue
        const observer = new MutationObserver(schedule)
        observer.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
        overlayPositionObservers.set(element, observer)
      }
      const nodes = new Set(document.querySelectorAll<HTMLElement>('[data-node-id]'))
      for (const [element, observer] of nodePositionObservers) {
        if (nodes.has(element)) continue
        observer.disconnect()
        resizeObserver?.unobserve(element)
        nodePositionObservers.delete(element)
      }
      for (const element of nodes) {
        if (nodePositionObservers.has(element)) continue
        const observer = new MutationObserver(schedule)
        observer.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
        resizeObserver?.observe(element)
        nodePositionObservers.set(element, observer)
      }
    }
    const containsOverlay = (node: Node) => node instanceof Element
      && (node.matches(`${BROWSER_OCCLUDER_SELECTOR}, [data-node-id]`) || node.querySelector(`${BROWSER_OCCLUDER_SELECTOR}, [data-node-id]`) !== null)
    const overlayObserver = new MutationObserver((records) => {
      if (!active) return
      // Streaming text and terminal output cannot introduce renderer chrome.
      // Discover portals in the same frame that computes native visibility.
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(containsOverlay))) {
        overlaysDirty = true
        schedule()
      } else if (records.some(record => record.target instanceof Element && record.target.closest(BROWSER_OCCLUDER_SELECTOR))) {
        schedule()
      }
    })
    overlayObserver.observe(document.body, {
      childList: true,
      subtree: true,
    })

    // Canvas/world/node positioning is applied imperatively through ancestor
    // styles. Observe just this slot's ancestor chain so auto-layout and shell
    // transitions update native bounds without a global animation-frame loop.
    const geometryObserver = new MutationObserver(schedule)
    let ancestor = frameRef.current?.parentElement ?? null
    while (ancestor && ancestor !== document.body) {
      resizeObserver?.observe(ancestor)
      geometryObserver.observe(ancestor, {
        attributes: true,
        attributeFilter: ['class', 'style'],
      })
      ancestor = ancestor.parentElement
    }

    const unsubscribeCanvas = active && canvasBacked && canvasStoreApi
      ? canvasStoreApi.subscribe((state, previous) => {
          if (state.zoomLevel === previous.zoomLevel && state.viewportOffset === previous.viewportOffset) return
          canvasMotion = true
          schedule()
          if (canvasMotionTimer) clearTimeout(canvasMotionTimer)
          canvasMotionTimer = setTimeout(() => {
            canvasMotionTimer = null
            canvasMotion = false
            schedule()
          }, 80)
        })
      : () => {}

    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    schedule()

    return () => {
      scheduleLayoutRef.current = () => {}
      if (raf) cancelAnimationFrame(raf)
      if (canvasMotionTimer) clearTimeout(canvasMotionTimer)
      resizeObserver?.disconnect()
      bodyClassObserver.disconnect()
      overlayObserver.disconnect()
      for (const observer of overlayPositionObservers.values()) observer.disconnect()
      for (const observer of nodePositionObservers.values()) observer.disconnect()
      geometryObserver.disconnect()
      unsubscribeCanvas()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      useBrowserLivePageStore.getState().withdraw(panelId)
    }
  }, [view, active, canvasBacked, canvasStoreApi, capturePreview, nodeId, panelId, hosted])

  useEffect(() => {
    scheduleLayoutRef.current()
    const previewMode = active && (hidden || (canvasBacked && !focused && !alwaysLive))
    if (previewMode && !previewModeRef.current) previewGenerationRef.current += 1
    previewModeRef.current = previewMode
    if (previewMode) capturePreview()
  }, [active, hidden, displayScale, browserZoomFactor, canvasBacked, focused, alwaysLive, capturePreview])

  const blankUntilClicked = active && !hidden && canvasBacked && !focused && !alwaysLive && !preview
  const [showClickHint, setShowClickHint] = useState(false)
  useEffect(() => {
    if (!blankUntilClicked) return
    const timer = setTimeout(() => setShowClickHint(true), CLICK_HINT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setShowClickHint(false)
    }
  }, [blankUntilClicked])

  const fixed = viewport.preset !== 'compact'
  const frameStyle = fixed
    ? { width: viewport.width * displayScale, height: viewport.height * displayScale }
    : { width: '100%', height: '100%' }
  const webviewStyle = fixed
    ? { width: viewport.width, height: viewport.height }
    : { width: `${100 / displayScale}%`, height: `${100 / displayScale}%` }

  return (
    <div
      ref={frameRef}
      data-browser-native-view
      data-browser-src={src}
      data-browser-partition={partition}
      className={`${active ? 'relative' : 'absolute inset-0 invisible pointer-events-none'} overflow-hidden bg-surface-0`}
      style={frameStyle}
    >
      {preview && (
        <img
          src={preview}
          aria-hidden
          className="absolute left-0 top-0 h-full w-full object-fill pointer-events-none"
        />
      )}
      {!preview && <div style={webviewStyle} />}
      {notFullyVisible && (
        <div
          data-browser-not-fully-visible
          className="pointer-events-none absolute flex items-center justify-center p-4"
          style={notFullyVisible}
        >
          <span className="rounded-lg border border-subtle bg-surface-2 px-3 py-2 text-center text-sm text-primary shadow-2xl">
            {t('panels:browser.notFullyVisible')}
          </span>
        </div>
      )}
      {showClickHint && (
        <div
          data-browser-click-hint
          className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-secondary"
        >
          {t('panels:browser.clickToShow')}
        </div>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Component
// -----------------------------------------------------------------------------

export default function BrowserPanel({
  panelId,
  workspaceId,
  nodeId,
  tabs: tabsProp,
  activeTabId: activeTabIdProp,
  browserJar,
  proxyUrl,
  creatorActorId,
}: BrowserPanelProps) {
  useRenderCount('BrowserPanel')
  const t = useT()
  const browserSearchEngine = useSettingsStore((s) => s.browserSearchEngine)
  const browserProxyUrl = useSettingsStore((s) => s.browserProxyUrl)
  const updatePanelTitle = useAppStore((s) => s.updatePanelTitle)
  const updateBrowserActiveTabUrl = useAppStore((s) => s.updateBrowserActiveTabUrl)
  const updatePanelTabs = useAppStore((s) => s.updatePanelTabs)
  const updatePanelJar = useAppStore((s) => s.updatePanelJar)
  const ownerId = useAppStore((s) => (
    s.workspaces.find((workspace) => workspace.id === workspaceId)?.panels[panelId]?.owner ?? null
  ))

  // Global browser history + bookmarks (shared across all panels/windows).
  const recordVisit = useBrowserStore((s) => s.recordVisit)
  const bookmarks = useBrowserStore((s) => s.bookmarks)
  const toggleBookmark = useBrowserStore((s) => s.toggleBookmark)
  const querySuggestions = useBrowserStore((s) => s.querySuggestions)

  // Optional: a panel docked in a detached dock window has no CanvasStoreProvider
  // (no canvas node to be focused), so treat that as not-canvas-focused.
  const isFocused = useOptionalCanvasStoreContext((s) => focusedNodeId(s) === nodeId, false)
  const canvasStoreApi = useOptionalCanvasStoreApi()
  const ownsFocus = useCallback(
    () => ownsCanvasNodeFocus(panelId, nodeId ? canvasStoreApi?.getState().nodes[nodeId]?.dockLayout : null),
    [canvasStoreApi, nodeId, panelId],
  )
  // Main-window docks share the root CanvasStoreProvider but have no nodeId;
  // only a panel inside an actual CanvasNode follows canvas focus/zoom.
  const canvasBacked = Boolean(nodeId && canvasStoreApi)
  const agentCreated = !creatorActorId.startsWith('human:')

  const visible = useContext(PanelChromeContext)?.active ?? true
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const mayTakeAutomaticFocus = useCallback(() => {
    if (!visibleRef.current || !mayAutofocusPanel(canvasStoreApi)) return false
    if (nodeId && canvasStoreApi) {
      return focusedNodeId(canvasStoreApi.getState()) === nodeId && ownsFocus()
    }
    return getActivePanelId() === panelId
  }, [canvasStoreApi, nodeId, ownsFocus, panelId])
  const [page, setPage] = useState<BrowserTab>(() => {
    const initialPage = tabsProp?.find(tab => tab.id === activeTabIdProp)
    if (!initialPage) throw new Error(`Browser panel ${panelId} has invalid tab state`)
    return initialPage
  })
  const initialUrl = page.url
  // A remote workspace's browser goes through its server (phase 23 REQ-015 to
  // REQ-017): main picks the server's store and route, the proxy setting and
  // the panel's own proxy don't apply, and nothing loads until the workspace
  // has connected once. After that a drop makes loads fail with the route's
  // reason; they never go direct (INV-03).
  const remoteConnection = useAppStore((s) => {
    const connection = s.workspaces.find((workspace) => workspace.id === workspaceId)?.connection
    return isRemoteRuntimeConnection(connection) ? connection : null
  })
  const remoteConnected = useAppStore((s) => (
    workspaceRuntime(s.workspaces.find((workspace) => workspace.id === workspaceId)).status === 'connected'
  ))
  const remote = remoteConnection !== null
  const remoteLabel = remoteConnection ? runtimeConnectionLabel(remoteConnection) : null
  const remoteLabelRef = useRef(remoteLabel)
  remoteLabelRef.current = remoteLabel
  const [remoteReadyFor, setRemoteReadyFor] = useState<string | null>(null)
  useEffect(() => {
    if (remote && remoteConnected) setRemoteReadyFor(workspaceId)
  }, [remote, remoteConnected, workspaceId])
  // A workspace joined to a server app: its browser runs there and shows here
  // as pictures (Always-On Server REQ-023, REQ-024); sub-phase 1's route is
  // never used for it (AC6). Unknown until asked: nothing is made meanwhile.
  const [joinedServer, setJoinedServer] = useState<string | null | undefined>(remote ? undefined : null)
  useEffect(() => {
    if (!remote) { setJoinedServer(null); return }
    if (!remoteConnected) return
    let live = true
    Promise.resolve().then(() => window.electronAPI.serveJoinedServer(workspaceId))
      .then(joined => { if (live) setJoinedServer(joined ? joined.server : null) })
      .catch(() => { if (live) setJoinedServer(null) })
    return () => { live = false }
  }, [remote, remoteConnected, workspaceId])
  // A workspace on this computer that a screen joined (or whose page the agent
  // made with nobody there) uses the same page in either mode. Asked
  // again when control changes (a screen joining makes the folder live).
  const rootPath = useAppStore((s) => s.workspaces.find((workspace) => workspace.id === workspaceId)?.rootPath)
  const controlView = useControlStore((s) => (rootPath ? s.views[rootPath] : undefined))
  const [hostedHere, setHostedHere] = useState<boolean | undefined>(remote ? false : undefined)
  useEffect(() => {
    if (remote) { setHostedHere(false); return }
    let live = true
    Promise.resolve().then(() => window.electronAPI.servedBrowserHosted?.(workspaceId, panelId) ?? false)
      .then(hosted => { if (live) setHostedHere(hosted === true) })
      .catch(() => { if (live) setHostedHere(false) })
    return () => { live = false }
  }, [remote, workspaceId, panelId, controlView])
  const pictureRoute = browserUsesPicture(remote && typeof joinedServer === 'string', hostedHere === true, controlView?.inControl ?? true)
  const routeReady = (!remote || remoteReadyFor === workspaceId) && joinedServer !== undefined && hostedHere !== undefined
  const showsPicture = pictureRoute && routeReady && !isBrowserInternalPage(page.url)
  const [routeAttempt, setRouteAttempt] = useState(0)
  const routeUnavailableRef = useRef(false)
  const activeProxy = remote ? undefined : (proxyUrl ?? browserProxyUrl).trim() || undefined
  const partition = partitionFor(activeProxy, browserJar)
  // What the jar pill reports. 'proxy' means the proxy overrode the jar
  // (REQ-029) — the panel is in neither jar's session and says so.
  const partitionKind = browserPartitionKind(activeProxy, browserJar)
  // Key readiness to the partition so changing the setting blocks the new
  // webview synchronously, before an effect can configure its first request.
  const [readyPartition, setReadyPartition] = useState<string | null>(
    activeProxy ? null : partition,
  )
  const proxyReady = !activeProxy || readyPartition === partition

  const webviewSrcRef = useRef(webviewSeedUrl(page.url))
  const seededPartitionRef = useRef(partition)
  if (seededPartitionRef.current !== partition) {
    webviewSrcRef.current = webviewSeedUrl(page.url)
    seededPartitionRef.current = partition
  }
  const webviewRef = useRef<WebviewElement | null>(null)
  const [webviewEl, setWebviewEl] = useState<WebviewElement | null>(null)
  const [autofillPopup, setAutofillPopup] = useState<AutofillPopup | null>(null)
  const attachWebview = useCallback((element: WebviewElement | null) => {
    webviewRef.current = element
    setWebviewEl(element)
  }, [])
  useEffect(() => {
    if (!visible) setAutofillPopup(null)
  }, [visible])
  const urlInputRef = useRef<HTMLInputElement | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const findToken = useRef(0)
  const invalidateFind = useCallback(() => { findToken.current++ }, [])
  const [findOpen, setFindOpen] = useState(false)
  // Narrow Panels REQ-008/009, by the whole panel's width: a toolbar narrowed only by the settings
  // beside it keeps one row. Settings that cover the page return focus to the gear.
  const [settingsOpen, setSettingsOpen] = useState(false)
  const gearRef = useRef<HTMLButtonElement | null>(null)
  const { rowRef, covered, focusPane } = useFillingPane(gearRef, settingsOpen ? 'settings' : null)
  const [panelRef, toolbarNarrow] = useInnerWidth(isBrowserToolbarNarrow)
  const coveredRef = useRef(covered)
  coveredRef.current = covered
  const [findText, setFindText] = useState('')
  const [findResult, setFindResult] = useState<{ matches: number; activeMatchOrdinal: number } | null>(null)
  const openFind = useCallback(() => {
    const priorFocus = document.activeElement
    claimCanvasKeyboard()
    setFindOpen(true)
    requestAnimationFrame(() => {
      if (document.activeElement !== priorFocus) return
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [])
  const closeFind = useCallback(() => {
    findToken.current++
    const view = webviewRef.current
    if (view) void window.electronAPI.browserViewCommand(panelId, view.getWebContentsId(), { op: 'stopFindInPage' })
    setFindOpen(false)
    setFindText('')
    setFindResult(null)
    view?.focus()
  }, [panelId])
  useEffect(() => {
    const view = webviewEl
    findToken.current++
    setFindText('')
    setFindResult(null)
    setFindOpen(false)
    return () => {
      invalidateFind()
      if (view) void window.electronAPI.browserViewCommand(panelId, view.getWebContentsId(), { op: 'stopFindInPage' })
    }
  }, [webviewEl, panelId, invalidateFind])
  useEffect(() => {
    if (!webviewEl || !findOpen) return
    const token = ++findToken.current
    setFindResult(null)
    if (!findText) {
      void window.electronAPI.browserViewCommand(panelId, webviewEl.getWebContentsId(), { op: 'stopFindInPage' })
      return
    }
    void window.electronAPI.browserViewCommand(panelId, webviewEl.getWebContentsId(), { op: 'findInPage', text: findText, token, forward: true, findNext: true })
  }, [findText, findOpen, webviewEl, panelId])
  useEffect(() => {
    if (!webviewEl) return
    const onResult = (event: import('../../shared/electron-api').BrowserViewEvent) => {
      if (event.findResult?.token === findToken.current) setFindResult(event.findResult)
    }
    const onNavigation = () => {
      findToken.current++
      setFindText('')
      setFindResult(null)
      setFindOpen(false)
      void window.electronAPI.browserViewCommand(panelId, webviewEl.getWebContentsId(), { op: 'stopFindInPage' })
    }
    webviewEl.addEventListener('found-in-page', onResult)
    webviewEl.addEventListener('did-navigate', onNavigation)
    webviewEl.addEventListener('did-navigate-in-page', onNavigation)
    return () => {
      webviewEl.removeEventListener('found-in-page', onResult)
      webviewEl.removeEventListener('did-navigate', onNavigation)
      webviewEl.removeEventListener('did-navigate-in-page', onNavigation)
    }
  }, [webviewEl, panelId])
  const stepFind = useCallback((forward: boolean) => {
    const view = webviewRef.current
    if (!view || !findText) return
    const token = ++findToken.current
    void window.electronAPI.browserViewCommand(panelId, view.getWebContentsId(), { op: 'findInPage', text: findText, token, forward, findNext: false })
  }, [findText, panelId])
  // Mirror isFocused into a ref so the long-lived browser-shortcut subscription
  // reads the current value without re-subscribing on every focus change.
  const isFocusedRef = useRef(isFocused)
  const [currentUrl, setCurrentUrl] = useState(initialUrl)
  // Latest URL, read by the partition-change effect to re-seed the remounted
  // webview without making it a dependency (which would remount on every nav).
  const currentUrlRef = useRef(initialUrl)
  const [inputUrl, setInputUrl] = useState(addressBarValue(initialUrl))
  // URL-bar autocomplete from global history.
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | { attempt: number } | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  // Called only by human operation handlers. Reverse-API controllers retain
  // their raw operations so agent automation never impersonates the human.
  const humanWrite = useCallback(async (action: 'navigate' | 'type' | 'click', write: () => unknown) => {
    try {
      setWriteError(null)
      // The renderer's owner may lag the authoritative lock; the service
      // safely no-ops when no transfer is needed.
      await takeOverPanel(workspaceId, panelId)
      await write()
      recordHumanPanelWrite(workspaceId, panelId, action)
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : String(error))
    }
  }, [workspaceId, panelId])

  useEffect(() => {
    if (!webviewEl || !visible) return
    const onOpenBackgroundTab = ({ url }: { url?: string }) => {
      if (!url || webviewRef.current !== webviewEl) return
      createBrowserTabBeside(workspaceId, panelId, url, undefined, { background: true })
    }
    webviewEl.addEventListener('open-background-tab', onOpenBackgroundTab)
    return () => webviewEl.removeEventListener('open-background-tab', onOpenBackgroundTab)
  }, [webviewEl, visible, workspaceId, panelId])

  const [browserZoomFactor, setBrowserZoomFactor] = useState(1)
  const browserZoomFactorRef = useRef(1)
  const [browserViewport, setBrowserViewport] = useState<BrowserViewport>({ preset: 'compact' })
  const [viewportContainerSize, setViewportContainerSize] = useState({ width: 0, height: 0 })
  const viewportContainerRef = useRef<HTMLDivElement | null>(null)
  const viewportDisplayScale = browserViewportScale(browserViewport, viewportContainerSize)
  // Distinct from loadError: the guest *renderer process* died (OOM / GPU
  // fault / native crash), not merely a failed navigation. Needs a reload to
  // respawn the renderer, so it gets its own overlay + recovery affordance.
  const [crashed, setCrashed] = useState(false)
  const [agentOverlayActive, setAgentOverlayActive] = useState(false)
  const [screenshot, setScreenshot] = useState<{ dataUrl: string; filePath: string } | null>(null)
  const screenshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // -------------------------------------------------------------------------
  // Navigation helpers
  // -------------------------------------------------------------------------

  const patchPage = useCallback((patch: Partial<BrowserTab>) => {
    setPage(current => ({ ...current, ...patch }))
  }, [])
  // A remote panel never keeps an icon URL (one restored from before, or from
  // a local workspace it was moved out of): this window would fetch it from
  // this computer (phase 23 INV-03).
  useEffect(() => {
    if (remote && page.favicon && panelFavicon(page.favicon, true) === undefined) patchPage({ favicon: undefined })
  }, [remote, page.favicon, patchPage])

  const loadInView = useCallback((targetUrl: string) => {
    setLoadError(null)
    setCurrentUrl(targetUrl)
    setInputUrl(addressBarValue(targetUrl))
    currentUrlRef.current = targetUrl
    if (isStartPageUrl(targetUrl) || isBrowserInternalPage(targetUrl)) {
      if (isStartPageUrl(targetUrl)) {
        webviewSrcRef.current = 'about:blank'
      }
      setIsLoading(false)
      return
    }
    setIsLoading(true)
    const webview = webviewRef.current
    if (webview) webview.loadURL(targetUrl)
    else webviewSrcRef.current = targetUrl
  }, [])

  const navigateTo = useCallback((input: string, recordHuman = true) => {
    let targetUrl: string
    if (isStartPageUrl(input) || isBrowserInternalPage(input.trim())) {
      targetUrl = input.trim()
    } else if (isUrl(input)) {
      targetUrl = normalizeUrl(input)
    } else {
      // Use search engine
      const searchBase = SEARCH_ENGINE_URLS[browserSearchEngine] ?? SEARCH_ENGINE_URLS.google
      targetUrl = searchBase + encodeURIComponent(input)
    }
    const navigate = () => {
      patchPage({ url: targetUrl })
      // Persist immediately so a quick app close / workspace switch before
      // did-navigate fires still restores to the URL the user typed.
      updateBrowserActiveTabUrl(workspaceId, panelId, targetUrl)
      loadInView(targetUrl)
    }
    if (recordHuman) void humanWrite('navigate', navigate)
    else navigate()
  }, [browserSearchEngine, updateBrowserActiveTabUrl, workspaceId, panelId, patchPage, loadInView, humanWrite])

  useEffect(() => {
    updatePanelTabs(workspaceId, panelId, [page], page.id)
  }, [page, updatePanelTabs, workspaceId, panelId])

  const handleGoBack = useCallback(() => {
    const webview = webviewRef.current
    if (!webview?.canGoBack()) return
    void humanWrite('navigate', () => webview.goBack())
  }, [humanWrite])

  const handleGoForward = useCallback(() => {
    const webview = webviewRef.current
    if (!webview?.canGoForward()) return
    void humanWrite('navigate', () => webview.goForward())
  }, [humanWrite])

  const handleReload = useCallback(() => {
    const webview = webviewRef.current
    if (!webview) {
      // A remote workspace's route didn't start: try making the view again.
      if (routeUnavailableRef.current) {
        routeUnavailableRef.current = false
        setLoadError(null)
        setRouteAttempt((attempt) => attempt + 1)
      }
      return
    }
    void humanWrite('navigate', () => webview.reload())
  }, [humanWrite])

  /** The route through the server failed: the load error with its own reason
   *  (Build Spec §E, REQ-017 AC2), never the proxy-settings one. */
  const remoteRouteError = useCallback((): string => (
    translate('panels:browser.loadError.remoteRoute', { server: remoteLabelRef.current ?? '' })
  ), [])
  const onHostedUnavailable = useCallback(() => {
    routeUnavailableRef.current = true
    setIsLoading(false)
    setLoadError(translate('panels:browser.picture.cantRunBodyHere'))
  }, [])
  const onRouteUnavailable = useCallback(() => {
    routeUnavailableRef.current = true
    setIsLoading(false)
    setLoadError(remoteRouteError())
  }, [remoteRouteError])
  usePanelReload(panelId, isStartPageUrl(currentUrl) ? null : handleReload)

  const applyBrowserZoom = useCallback((factor: number) => {
    browserZoomFactorRef.current = factor
    setBrowserZoomFactor(factor)
  }, [])

  const adjustBrowserZoom = useCallback((direction: -1 | 1) => {
    const current = browserZoomFactorRef.current
    const next = direction > 0
      ? BROWSER_ZOOM_FACTORS.find((factor) => factor > current)
      : [...BROWSER_ZOOM_FACTORS].reverse().find((factor) => factor < current)
    if (next !== undefined) applyBrowserZoom(next)
  }, [applyBrowserZoom])

  useEffect(() => registerBrowserZoom(panelId, action => {
    if (action === 'zoomReset') applyBrowserZoom(1)
    else adjustBrowserZoom(action === 'zoomIn' ? 1 : -1)
  }), [panelId, applyBrowserZoom, adjustBrowserZoom])

  const handleScreenshot = useCallback(async () => {
    const webview = webviewRef.current
    if (!webview) return
    const wcId = webview.getWebContentsId()
    if (!wcId) return

    const result = await window.electronAPI.webviewScreenshot(wcId)
    if (!result) return

    // Clear any existing timer
    if (screenshotTimerRef.current) clearTimeout(screenshotTimerRef.current)

    setScreenshot(result)

    // Auto-dismiss after 5 seconds
    screenshotTimerRef.current = setTimeout(() => {
      setScreenshot(null)
      screenshotTimerRef.current = null
    }, 5000)
  }, [])

  const handleScreenshotDragStart = useCallback((e: React.DragEvent) => {
    if (!screenshot) return
    // Set internal MIME so Canvas and TerminalPanel drop handlers accept it,
    // plus text/uri-list and text/plain so the path can be dropped into other
    // editable surfaces (URL bar, search boxes, external apps that accept text).
    try {
      e.dataTransfer.effectAllowed = 'copy'
      writeCateFileDrag(e.dataTransfer, [screenshot.filePath])
      e.dataTransfer.setData('text/uri-list', `file://${screenshot.filePath}`)
      e.dataTransfer.setData('text/plain', screenshot.filePath)
      // Use the screenshot itself as the drag image so the cursor shows the
      // thumbnail mid-drag rather than the surrounding button chrome.
      const img = new Image()
      img.src = screenshot.dataUrl
      e.dataTransfer.setDragImage(img, 20, 20)
    } catch {
      // Older Electron — fall back to native OS drag with the file on disk.
      e.preventDefault()
      window.electronAPI.nativeFileDrag(screenshot.filePath)
    }
  }, [screenshot])

  const dismissScreenshot = useCallback(() => {
    if (screenshotTimerRef.current) clearTimeout(screenshotTimerRef.current)
    setScreenshot(null)
  }, [])

  // Suggestions shown beneath the URL bar (history matches for the current input).
  const suggestions = useMemo(
    () => (showSuggestions ? querySuggestions(inputUrl, 8) : []),
    [showSuggestions, inputUrl, querySuggestions],
  )

  // Bookmark state for the current page (the star toggle). Not bookmarkable on
  // the start page or about: pages.
  const isBookmarked = bookmarks.some((b) => b.url === currentUrl)
  const canBookmark =
    !isStartPageUrl(currentUrl)
    && !isBrowserInternalPage(currentUrl)
    && !currentUrl.startsWith('about:')

  const handleUrlBarKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveSuggestion((i) => Math.min(i + 1, suggestions.length - 1))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveSuggestion((i) => Math.max(i - 1, -1))
      return
    }
    if (e.key === 'Escape') {
      setShowSuggestions(false)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const pick = activeSuggestion >= 0 ? suggestions[activeSuggestion]?.url : undefined
      setShowSuggestions(false)
      navigateTo(pick ?? inputUrl)
    }
  }, [inputUrl, navigateTo, suggestions, activeSuggestion])

  const submitAddressBar = useCallback(() => {
    const value = inputUrl.trim()
    if (value) navigateTo(value)
  }, [inputUrl, navigateTo])

  useEffect(() => {
    if (!visible || !isStartPageUrl(currentUrl)) return
    const frame = requestAnimationFrame(() => {
      if (!coveredRef.current && !hasFocusedControl() && mayTakeAutomaticFocus()) urlInputRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [currentUrl, mayTakeAutomaticFocus, visible])

  // -------------------------------------------------------------------------
  // Browser proxy
  // -------------------------------------------------------------------------

  // Keep currentUrlRef in step with currentUrl for the partition-change effect.
  useEffect(() => {
    currentUrlRef.current = currentUrl
  }, [currentUrl])

  // Configure the proxy on this panel's session before the webview attaches.
  // Re-runs whenever the proxy (and therefore the partition) changes. No-proxy
  // panels use the shared session as-is and never block on this.
  useEffect(() => {
    if (!activeProxy) {
      setReadyPartition(partition)
      return
    }
    let cancelled = false
    setReadyPartition(null)
    window.electronAPI
      .browserSetProxy(partition, activeProxy)
      .then(() => { if (!cancelled) setReadyPartition(partition) })
      .catch((err) => {
        console.error('[BrowserPanel] Failed to configure proxy:', err)
        // Surface the failure but still let the page load (direct) rather than
        // leaving the panel permanently blank.
        if (!cancelled) {
          setLoadError(translate('panels:browser.loadError.proxyFailed'))
          setReadyPartition(partition)
        }
      })
    return () => { cancelled = true }
  }, [partition, activeProxy])

  // -------------------------------------------------------------------------
  // Browser navigation shortcuts (Cmd+R/[/]/L)
  // -------------------------------------------------------------------------

  const runBrowserAction = useCallback((action: BrowserShortcutAction) => {
    const webview = webviewRef.current
    switch (action) {
      case 'find':
        if (!coveredRef.current) openFind()
        break
      case 'reload':
        handleReload()
        break
      case 'reloadHard':
        if (webview) void humanWrite('navigate', () => webview.reloadIgnoringCache())
        break
      case 'back':
        handleGoBack()
        break
      case 'forward':
        handleGoForward()
        break
      case 'focusUrl': {
        const input = urlInputRef.current
        if (input && !coveredRef.current) {
          claimCanvasKeyboard()
          input.focus()
          input.select()
        }
        break
      }
    }
  }, [handleReload, handleGoBack, handleGoForward, humanWrite, openFind])

  // Map a key event that lands on the panel chrome (e.g. the URL bar) to a
  // browser action. The webview-guest case is handled in the main process via
  // before-input-event (see webSecurity.ts), which forwards through
  // onBrowserShortcut below. Using e.code keeps this layout-independent.
  const handleChromeKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey)) return
    let action: BrowserShortcutAction | null = null
    switch (e.code) {
      case 'KeyF':
        if (!e.shiftKey && !e.altKey) action = 'find'
        break
      case 'KeyR':
        action = e.shiftKey ? 'reloadHard' : 'reload'
        break
      case 'KeyL':
        if (!e.shiftKey) action = 'focusUrl'
        break
      case 'BracketLeft':
        if (!e.shiftKey) action = 'back'
        break
      case 'BracketRight':
        if (!e.shiftKey) action = 'forward'
        break
    }
    if (!action) return
    e.preventDefault()
    runBrowserAction(action)
  }, [runBrowserAction])

  // -------------------------------------------------------------------------
  // Focus the webview when this panel becomes the focused node
  // -------------------------------------------------------------------------

  useEffect(() => {
    isFocusedRef.current = isFocused
    if (!isFocused) return
    const priorFocus = document.activeElement
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== priorFocus || isTextEntryFocused() || !mayTakeAutomaticFocus()) return
      if (coveredRef.current) focusPane()
      else if (isStartPageUrl(currentUrlRef.current)) urlInputRef.current?.focus()
      else webviewRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [isFocused, mayTakeAutomaticFocus, focusPane])

  // Browser nav keys forwarded from the main process (fired while the webview
  // guest had keyboard focus) or from the Browser menu. Only the focused panel
  // reacts, so the key affects the browser the user is actually looking at.
  useEffect(() => {
    return window.electronAPI.onBrowserShortcut((action) => {
      if (!isFocusedRef.current) return
      runBrowserAction(action as BrowserShortcutAction)
    })
  }, [runBrowserAction])

  // -------------------------------------------------------------------------
  // Webview event listeners
  // -------------------------------------------------------------------------

  useEffect(() => {
    const webview = webviewEl
    if (!webview) return

    let loadFailed = false
    const syncNavigationAvailability = () => {
      setCanGoBack(webview.canGoBack())
      setCanGoForward(webview.canGoForward())
    }
    const syncAddress = (url: string) => {
      currentUrlRef.current = url
      setCurrentUrl(url)
      setInputUrl(url)
    }

    const onDidNavigate = (event: any) => {
      const url = event.url ?? webview.getURL()
      // Skip about:blank — it fires transiently when the webview guest
      // process spins up or during teardown. Persisting it would clobber
      // the real URL and break session restore / visibility-cull remount.
      if (url === 'about:blank') return
      loadFailed = false
      syncAddress(url)
      syncNavigationAvailability()
      setIsLoading(false)
      setLoadError(null)
      updateBrowserActiveTabUrl(workspaceId, panelId, url)
      patchPage({ url, title: webview.getTitle() || '' })
      recordVisit(url, webview.getTitle() || '')
    }

    const onDidNavigateInPage = (event: any) => {
      const url = event.url ?? webview.getURL()
      if (url === 'about:blank') return
      syncAddress(url)
      syncNavigationAvailability()
      updateBrowserActiveTabUrl(workspaceId, panelId, url)
      patchPage({ url })
    }

    const onPageFaviconUpdated = (event: any) => {
      // Electron fires an array of candidate favicon URLs; the first is the
      // page's preferred icon. Store it with the panel's page.
      const favicon = Array.isArray(event.favicons) ? event.favicons[0] : undefined
      // A remote panel shows only the icon main fetched through the server
      // (INV-03); with none, it shows none rather than a stale one.
      if (remoteLabelRef.current !== null) patchPage({ favicon: panelFavicon(favicon, true) })
      else if (favicon) patchPage({ favicon })
    }

    const syncPageTitle = (candidate?: string) => {
      const title = candidate ?? webview.getTitle()
      if (title) {
        updatePanelTitle(workspaceId, panelId, title)
        patchPage({ title })
        // Capture the real title once the page sets it (dedups by URL in main).
        const navUrl = webview.getURL()
        if (navUrl && navUrl !== 'about:blank') recordVisit(navUrl, title)
      }
    }

    const onPageTitleUpdated = (event: any) => {
      syncPageTitle(event.title)
    }

    const onDidFailLoad = (event: any) => {
      // Only main-frame failures are page errors; subframe failures (blocked
      // trackers, dead embeds) and aborted loads must not hide a working page.
      const description = pageLoadErrorFrom(event)
      if (description === null) return
      loadFailed = true
      setLoadError(event.retryAttempt
        ? { attempt: event.retryAttempt }
        : remoteLabelRef.current !== null ? remoteLoadErrorFrom(event, remoteLabelRef.current) : description)
      setIsLoading(false)
    }

    const onDidStartLoading = () => {
      loadFailed = false
      setIsLoading(true)
      setLoadError(null)
      setCrashed(false)
      setAutofillPopup(null)
    }

    // The guest renderer process died.
    const onRenderProcessGone = (event: any) => {
      const reason = event?.reason ?? 'crashed'
      if (reason === 'clean-exit') return // normal teardown, not a crash
      console.error('[BrowserPanel] webview renderer gone:', reason)
      setCrashed(true)
      setIsLoading(false)
    }

    const onDidStopLoading = () => {
      setIsLoading(false)
      syncNavigationAvailability()
      // Chromium can commit an error page without a did-navigate event.
      // At load stop, the address and history reflect that commit.
      if (loadFailed) {
        const url = webview.getURL()
        if (url && url !== 'about:blank') syncAddress(url)
      }
      // did-stop-loading carries a fresh main-process BrowserView state.
      // Reconcile the title here too: a view can be replaced while a very
      // fast page emits page-title-updated, leaving that intermediate event
      // without a mounted panel listener even though the final state is sound.
      syncPageTitle()
    }

    const onIpcMessage = (event: any) => {
      if (event?.channel !== 'cate-browser-password-focus') return
      const payload = event.args?.[0] as Partial<AutofillPopup> | undefined
      if (
        !payload
        || typeof payload.targetId !== 'string'
        || !payload.rect
        || typeof payload.rect.left !== 'number'
        || typeof payload.rect.bottom !== 'number'
      ) return
      let webContentsId: number
      try { webContentsId = webview.getWebContentsId() } catch { return }
      // A joined workspace's page runs on its server: its saved sign-ins answer (REQ-038 AC2).
      const served = webview instanceof ServedBrowserView ? { workspaceId: webview.workspaceId, panelId: webview.panelId } : undefined
      void (served ? window.electronAPI.browserCredentialSuggestions(webContentsId, served) : window.electronAPI.browserCredentialSuggestions(webContentsId)).then((result) => {
        if (webviewRef.current !== webview || !result.suggestions?.length) {
          setAutofillPopup(null)
          return
        }
        setAutofillPopup({
          targetId: payload.targetId!,
          rect: payload.rect as AutofillPopup['rect'],
          suggestions: result.suggestions,
        })
      }).catch(() => setAutofillPopup(null))
    }
    webview.addEventListener('ipc-message', onIpcMessage)

    // Context Service [ASSUMPTION-01] fallback (REQ-015 AC4): the native view
    // consumed the click, so no canvas/dock pointer-down ran. When the guest
    // gains focus, make this panel the window's active panel and focus its
    // canvas node (which the node's own click would have done).
    const onGuestFocus = (): void => { adoptGuestFocus(workspaceId, panelId, nodeId) }
    webview.addEventListener('focus', onGuestFocus)

    // Navigation/new-window enforcement lives in the main process on the guest
    // webContents (will-navigate + setWindowOpenHandler in main/webSecurity.ts).
    // The matching <webview> DOM events here never let preventDefault() take
    // effect (and `new-window` was removed from the tag in Electron 22), so
    // handling them in the renderer is dead code that would falsely imply the
    // policy is enforced here.

    // Register with the portal registry once the guest webContents is live.
    // dom-ready is the first event for which getWebContentsId() returns a
    // stable id; we re-register on every dom-ready in case the webview was
    // re-attached after a navigation crash.
    const onDomReady = (): void => {
      // Probe the live id first: registering an unattached element would hand
      // the driver a webview whose every call throws, which reads as a ready
      // panel that fails — worse than staying unregistered until it is real.
      let webContentsId: number
      try { webContentsId = webview.getWebContentsId() } catch { return }
      try { portalRegistry.register(panelId, webview as any) } catch { /* ignore */ }
      // The panel may have become focused before its page loaded (e.g. a zoom
      // right after the window was created); that focus() reached no page. Hand
      // keyboard input to the page now if no renderer control has taken it.
      if (webviewRef.current === webview && !coveredRef.current && !isStartPageUrl(currentUrlRef.current)
        && !hasFocusedControl() && mayTakeAutomaticFocus()) webview.focus()
      void window.electronAPI.browserControl({
        op: 'registerAgentBrowser',
        webContentsId,
        panelId,
        tabId: page.id,
      }).catch((error) => {
        console.error('[BrowserPanel] agent-browser registration failed:', error)
      })
    }
    webview.addEventListener('dom-ready', onDomReady)
    webview.addEventListener('did-navigate', onDidNavigate)
    webview.addEventListener('did-navigate-in-page', onDidNavigateInPage)
    webview.addEventListener('page-favicon-updated', onPageFaviconUpdated)
    webview.addEventListener('page-title-updated', onPageTitleUpdated)
    webview.addEventListener('did-fail-load', onDidFailLoad)
    webview.addEventListener('did-start-loading', onDidStartLoading)
    webview.addEventListener('did-stop-loading', onDidStopLoading)
    const onHumanWriteError = (event: { errorDescription?: string; reason?: string }) => {
      // A refused take-over is this panel's own message; anything else is detail.
      setWriteError(
        event.reason === 'take-over-refused'
          ? translate('panels:browser.writeError.fallback')
          : (event.errorDescription ?? translate('panels:browser.writeError.fallback')),
      )
    }
    webview.addEventListener('human-write-error', onHumanWriteError)
    webview.addEventListener('render-process-gone', onRenderProcessGone)
    // A watching screen's page takes no input (Always-On Server Fixes REQ-012): the
    // server window watching a local folder's native page. The page is the server's,
    // shared by every screen, so the wheel is refused too (REQ-013 AC5, GAP-025).
    const unbindWatching = bindWebviewWatching(webview as unknown as WatchingGuest, undefined, { refuseWheel: true })

    // dom-ready fires once per guest attach. If it already fired before this
    // effect re-ran (a re-render that keeps the same element), listening alone
    // would never register it — so probe the live id and register immediately.
    // Install every navigation/title listener first: registration makes the
    // panel routable, and a fast local navigation can otherwise complete in
    // the same turn before page-title-updated has a consumer.
    // getWebContentsId() throws while the guest is unattached, which is the
    // "wait for the event" case.
    onDomReady()

    return () => {
      try { portalRegistry.unregister(panelId) } catch { /* ignore */ }
      webview.removeEventListener('dom-ready', onDomReady)
      webview.removeEventListener('did-navigate', onDidNavigate)
      webview.removeEventListener('did-navigate-in-page', onDidNavigateInPage)
      webview.removeEventListener('page-favicon-updated', onPageFaviconUpdated)
      webview.removeEventListener('page-title-updated', onPageTitleUpdated)
      webview.removeEventListener('did-fail-load', onDidFailLoad)
      webview.removeEventListener('did-start-loading', onDidStartLoading)
      webview.removeEventListener('did-stop-loading', onDidStopLoading)
      webview.removeEventListener('human-write-error', onHumanWriteError)
      webview.removeEventListener('render-process-gone', onRenderProcessGone)
      unbindWatching()
      webview.removeEventListener('ipc-message', onIpcMessage)
      webview.removeEventListener('focus', onGuestFocus)
    }
    // `webviewEl` is the dep that matters: it changes identity whenever the
    // element mounts, unmounts (start page) or remounts (proxy/partition
    // change), which is exactly when the listeners — and the portal
    // registration — must be rebound.
  }, [webviewEl, page.id, panelId, workspaceId, nodeId, updatePanelTitle, updateBrowserActiveTabUrl, recordVisit, patchPage, mayTakeAutomaticFocus])

  const fillCredential = useCallback(async (credentialId: string) => {
    const popup = autofillPopup
    const webview = webviewRef.current
    setAutofillPopup(null)
    if (!popup || !webview) return
    let webContentsId: number
    try { webContentsId = webview.getWebContentsId() } catch { return }
    const served = webview instanceof ServedBrowserView ? { workspaceId: webview.workspaceId, panelId: webview.panelId } : {}
    await humanWrite('type', () => window.electronAPI.browserCredentialFill({
      webContentsId,
      credentialId,
      targetId: popup.targetId,
      ...served,
    }))
  }, [autofillPopup, humanWrite])

  // Expose this panel's control surface to the reverse API for its whole mounted
  // lifetime. Two things live here that the <webview> cannot answer:
  //   • navigate() — a panel on its start page has NO webview (the start page
  //     renders in its place), so `browser open` reaches it only through this.
  //   • tabs — the page record and its live guest belong to this panel.
  // Registered once per panelId; the live values are read through refs so the
  // changing identity of the callbacks doesn't churn the registry.
  useEffect(() => {
    const element = viewportContainerRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const updateSize = (): void => {
      setViewportContainerSize({ width: element.clientWidth, height: element.clientHeight })
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const controllerRef = useRef({ navigateTo, setBrowserViewport })
  controllerRef.current = { navigateTo, setBrowserViewport }
  useEffect(() => {
    portalRegistry.registerController(panelId, {
      navigate: url => controllerRef.current.navigateTo(url, false),
      setViewport: viewport => controllerRef.current.setBrowserViewport(viewport),
    })
    return () => portalRegistry.unregisterController(panelId)
  }, [panelId])

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  // Not moved while covered: it would lose its focus before that can go to the settings.
  const addressLast = toolbarNarrow && !covered
  const toolButton = toolbarNarrow ? 'h-6 w-6' : 'h-5 w-5'
  const jarSize = toolbarNarrow ? 'mr-auto h-[22px] px-2' : 'h-[18px] px-[7px]'
  // Keyed: when narrow it comes last, after the buttons, and tab order follows. React moves the
  // same element and keeps its focus, so a half-typed address survives the panel being resized.
  const addressInput = (
    <input
      key="address"
      ref={urlInputRef}
      type="text"
      value={inputUrl}
      onChange={(e) => { setInputUrl(e.target.value); setShowSuggestions(true); setActiveSuggestion(-1) }}
      onFocus={() => setShowSuggestions(true)}
      onBlur={() => setTimeout(() => setShowSuggestions(false), 120)}
      onKeyDown={handleUrlBarKeyDown}
      className={toolbarNarrow
        ? 'h-8 min-w-0 basis-full rounded-lg border border-subtle bg-surface-2 px-[10px] text-left text-[12.5px] text-secondary outline-none placeholder:text-muted focus:border-[var(--border-focus)]'
        : 'h-full min-w-0 flex-1 bg-transparent text-left text-[11.5px] text-secondary outline-none placeholder:text-muted'}
      placeholder={t('panels:browser.address.placeholder')}
    />
  )

  return (
    <div
      ref={panelRef}
      className="flex flex-col w-full h-full relative text-primary"
      onKeyDown={(event) => {
        releaseAgentCursor(panelId)
        handleChromeKeyDown(event)
      }}
      onPointerDownCapture={() => releaseAgentCursor(panelId)}
    >
      {writeError && <div role="alert" className="px-3 py-2 text-xs text-red-400">{writeError}</div>}
      <div ref={rowRef} className="relative flex flex-1 min-h-0 min-w-0">
      {/* Isolated while covered, so nothing over the page shows above the settings. */}
      <div {...inertWhen(covered)} className={`flex flex-col flex-1 min-w-0 min-h-0 ${covered ? 'isolate' : ''}`}>


      {/* URL bar */}
      <div
        className={`flex shrink-0 items-center gap-2 border-b border-subtle bg-surface-0 px-[10px] ${toolbarNarrow ? 'relative flex-wrap py-2' : 'h-[36px]'}`}
        data-browser-toolbar
      >
        {/* Navigation controls — flat ghost buttons */}
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip label={t('panels:browser.toolbar.back')}>
            <button
              onClick={handleGoBack}
              disabled={!canGoBack}
              className={`${toolButton} flex items-center justify-center rounded-[10px] hover:bg-hover disabled:opacity-30 disabled:hover:bg-transparent text-muted hover:text-primary transition-colors`}
              aria-label={t('panels:browser.toolbar.back')}
            >
              <ArrowLeft size={13} />
            </button>
          </Tooltip>
          <Tooltip label={t('panels:browser.toolbar.forward')}>
            <button
              onClick={handleGoForward}
              disabled={!canGoForward}
              className={`${toolButton} flex items-center justify-center rounded-[10px] hover:bg-hover disabled:opacity-30 disabled:hover:bg-transparent text-muted hover:text-primary transition-colors`}
              aria-label={t('panels:browser.toolbar.forward')}
            >
              <ArrowRight size={13} />
            </button>
          </Tooltip>
          <Tooltip label={t('panels:browser.toolbar.reload')}>
            <button
              onClick={handleReload}
              disabled={isStartPageUrl(currentUrl)}
              className={`${toolButton} flex items-center justify-center rounded-[10px] text-muted transition-colors hover:bg-hover hover:text-primary disabled:opacity-30 disabled:hover:bg-transparent`}
              aria-label={t('panels:browser.toolbar.reload')}
            >
              <ArrowClockwise size={13} className={isLoading ? 'animate-spin' : ''} />
            </button>
          </Tooltip>
          <Tooltip label={t('panels:browser.find.open')}>
            <button type="button" onClick={openFind} aria-label={t('panels:browser.find.open')} className={`${toolButton} flex items-center justify-center rounded-[10px] text-muted hover:bg-hover hover:text-primary`}><MagnifyingGlass size={13} /></button>
          </Tooltip>
        </div>

        {/* URL input + autocomplete */}
        <div className={toolbarNarrow ? 'contents' : 'flex-1 min-w-0 relative'}>
          <div data-browser-address className={toolbarNarrow ? 'contents' : 'flex h-[24px] min-w-0 items-center gap-2 rounded-[7px] border border-subtle bg-surface-2 px-1'}>
        <Tooltip label={t(JAR_PILL[partitionKind].tooltipKey)}>
          {partitionKind === 'proxy' ? (
            <span
              data-browser-jar="proxy"
              className={`flex ${jarSize} shrink-0 items-center rounded-[5px] bg-surface-4 text-[10px] text-primary`}
            >
              {t(JAR_PILL.proxy.labelKey)}
            </span>
          ) : (
            <button
              type="button"
              data-browser-jar={partitionKind}
              onClick={() => { void humanWrite('navigate', () => updatePanelJar(
                workspaceId,
                panelId,
                partitionKind === 'research' ? 'authenticated' : 'research',
              )) }}
              aria-label={t(JAR_PILL[partitionKind].tooltipKey)}
              className={`flex ${jarSize} shrink-0 items-center rounded-[5px] bg-surface-4 text-[10px] text-primary hover:bg-hover`}
            >
              {t(JAR_PILL[partitionKind].labelKey)}
            </button>
          )}
        </Tooltip>

            {!addressLast && addressInput}
            {isStartPageUrl(currentUrl) && (
              <button
                type="button"
                onClick={submitAddressBar}
                disabled={!inputUrl.trim()}
                className={`${toolButton} flex shrink-0 items-center justify-center rounded text-secondary transition-colors hover:text-primary disabled:opacity-50`}
                aria-label={t('panels:browser.address.open')}
              >
                <ArrowUpRight size={15} />
              </button>
            )}
        {!isStartPageUrl(currentUrl) && (
          <>
            {/* Bookmark / favorite toggle */}
            <Tooltip label={isBookmarked ? t('panels:browser.toolbar.removeBookmark') : t('panels:browser.toolbar.addBookmark')}>
              <button
                onClick={() => canBookmark && toggleBookmark(currentUrl, webviewRef.current?.getTitle() || currentUrl)}
                disabled={!canBookmark}
                className={`${toolButton} flex items-center justify-center rounded-[10px] transition-colors disabled:opacity-30 ${
                  isBookmarked
                    ? 'text-agent hover:bg-hover'
                    : 'text-secondary hover:text-primary hover:bg-hover'
                }`}
                aria-label={isBookmarked ? t('panels:browser.toolbar.removeBookmark') : t('panels:browser.toolbar.addBookmark')}
              >
                <Star size={12} weight={isBookmarked ? 'fill' : 'regular'} />
              </button>
            </Tooltip>

            {/* Screenshot tool */}
            <Tooltip label={t('panels:browser.toolbar.screenshot')}>
              <button
                onClick={handleScreenshot}
                className={`${toolButton} flex items-center justify-center rounded-[10px] hover:bg-hover text-secondary hover:text-primary transition-colors`}
                aria-label={t('panels:browser.toolbar.screenshot')}
              >
                <Camera size={12} />
              </button>
            </Tooltip>
          </>
        )}
        <Tooltip label={t('panels:browser.toolbar.settings')}>
          <button
            ref={gearRef}
            type="button"
            onClick={() => setSettingsOpen(!settingsOpen)}
            className={`${toolButton} shrink-0 flex items-center justify-center rounded-[10px] hover:bg-hover text-secondary hover:text-primary transition-colors`}
            aria-label={t('panels:browser.toolbar.settings')}
            aria-expanded={settingsOpen}
          >
            <Gear size={12} />
          </button>
        </Tooltip>
            {addressLast && addressInput}
          </div>
          <UrlSuggestions
            items={suggestions}
            activeIndex={activeSuggestion}
            onPick={(pickedUrl) => { setShowSuggestions(false); navigateTo(pickedUrl) }}
            onHover={setActiveSuggestion}
          />
        </div>


      </div>

      {findOpen && <div className="flex shrink-0 items-center gap-1 border-b border-subtle bg-surface-0 px-2 py-1" data-browser-find>
        <input ref={findInputRef} value={findText} onChange={event => setFindText(event.target.value)} aria-label={t('panels:browser.find.input')} placeholder={t('panels:browser.find.input')} className="min-w-0 flex-1 rounded border border-subtle bg-surface-2 px-2 py-1 text-xs text-primary outline-none" onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); closeFind() }
          else if (event.key === 'Enter') { event.preventDefault(); stepFind(!event.shiftKey) }
        }} />
        <span className="whitespace-nowrap text-xs text-muted" aria-live="polite">{findText && findResult ? `${findResult.activeMatchOrdinal} / ${findResult.matches}` : ''}</span>
        <Tooltip label={t('panels:browser.find.previous')}><button type="button" aria-label={t('panels:browser.find.previous')} onClick={() => stepFind(false)} className="rounded p-1 text-muted hover:bg-hover"><CaretUp size={14} /></button></Tooltip>
        <Tooltip label={t('panels:browser.find.next')}><button type="button" aria-label={t('panels:browser.find.next')} onClick={() => stepFind(true)} className="rounded p-1 text-muted hover:bg-hover"><CaretDown size={14} /></button></Tooltip>
        <Tooltip label={t('panels:browser.find.close')}><button type="button" aria-label={t('panels:browser.find.close')} onClick={closeFind} className="rounded p-1 text-muted hover:bg-hover"><X size={14} /></button></Tooltip>
      </div>}
      {/* Webview + overlays container */}
      <div
        ref={viewportContainerRef}
        className="flex flex-1 items-start justify-start overflow-hidden relative"
      >
        {/* Error state overlay */}
        {loadError && (
          <WebviewErrorOverlay
            pending={typeof loadError !== 'string'}
            title={typeof loadError !== 'string'
              ? t('panels:browser.loadError.retrying', { attempt: loadError.attempt })
              : hostedHere && routeUnavailableRef.current ? t('panels:browser.picture.cantRunTitleHere') : t('panels:browser.loadError.title')}
            description={typeof loadError === 'string' ? loadError : null}
            buttonLabel={t('panels:browser.loadError.retry')}
            onRetry={handleReload}
          />
        )}

        {/* Crash state overlay — guest renderer process died (OOM/GPU/native). */}
        {crashed && !loadError && (
          <WebviewErrorOverlay
            title={t('panels:browser.crash.title')}
            description={t('panels:browser.crash.description')}
            buttonLabel={t('panels:browser.crash.reload')}
            onRetry={handleReload}
          />
        )}

        {showsPicture && (
          <BrowserPicture
            initialTab={page}
            key={`${panelId}:picture`}
            panelId={panelId}
            workspaceId={workspaceId}
            jar={browserJar ?? DEFAULT_BROWSER_JAR}
            src={webviewSrcRef.current}
            active={visible}
            hidden={Boolean(covered || loadError || crashed || isStartPageUrl(page.url) || autofillPopup || showSuggestions || screenshot)}
            inControl={controlView?.inControl ?? true}
            server={remoteConnection ? runtimeServerName(remoteConnection) : joinedServer || null}
            onElement={attachWebview}
            overlay={scale => (
              <AgentCursorOverlay panelId={panelId} ownerId={ownerId} scale={scale} onVisibilityChange={setAgentOverlayActive} />
            )}
          />
        )}
        {!pictureRoute && proxyReady && routeReady && !isBrowserInternalPage(page.url) && (
          <BrowserWebviewSlot
            initialTab={page}
            panelId={panelId}
            key={`${panelId}:${partition}:${hostedHere}`}
            hosted={hostedHere === true}
            src={webviewSrcRef.current}
            partition={partition}
            workspaceId={workspaceId}
            jar={browserJar ?? DEFAULT_BROWSER_JAR}
            storeKey={remote || hostedHere ? `${workspaceId}:${routeAttempt}` : ''}
            onUnavailable={remote ? onRouteUnavailable : hostedHere ? onHostedUnavailable : undefined}
            active={visible}
            hidden={Boolean(
              covered
              || loadError
              || crashed
              || isStartPageUrl(page.url)
              || autofillPopup
              || showSuggestions
              || screenshot
              || agentOverlayActive
            )}
            viewport={browserViewport}
            displayScale={viewportDisplayScale}
            browserZoomFactor={browserZoomFactor}
            canvasBacked={canvasBacked}
            nodeId={nodeId}
            focused={visible && isFocused}
            alwaysLive={agentCreated || hostedHere === true}
            onElement={attachWebview}
          />
        )}

        {/* The start page visually replaces the active tab's about:blank guest.
            Keeping that guest mounted mirrors Codex's hidden bootstrap host:
            automation has a live target before the user navigates anywhere. */}
        {isStartPageUrl(currentUrl) && (
          <div className="absolute inset-0">
            <StartPage />
          </div>
        )}
        {isBrowserInternalPage(currentUrl) && <BrowserPasswordManagerPage workspaceId={workspaceId} />}

        {/* Host-rendered password suggestions. Only usernames cross renderer
            IPC; the selected password is decrypted and filled in main. */}
        {autofillPopup && (
          <div
            className="absolute z-40 min-w-56 max-w-[calc(100%-1rem)] overflow-hidden rounded-lg border border-subtle bg-surface-2 shadow-2xl"
            style={{
              left: Math.max(
                8,
                autofillPopup.rect.left * browserZoomFactor * viewportDisplayScale,
              ),
              top: Math.max(
                8,
                autofillPopup.rect.bottom * browserZoomFactor * viewportDisplayScale + 6,
              ),
            }}
          >
            <div className="flex items-center gap-2 border-b border-subtle px-3 py-2 text-xs text-muted">
              <Key size={13} />
              {t('panels:browser.autofill.title')}
            </div>
            {autofillPopup.suggestions.map((suggestion) => (
              <button
                key={suggestion.id}
                className="flex w-full flex-col px-3 py-2 text-left hover:bg-hover"
                onMouseDown={(event) => {
                  event.preventDefault()
                  void fillCredential(suggestion.id)
                }}
              >
                <span className="max-w-72 truncate text-sm text-primary">
                  {suggestion.username || t('panels:browser.autofill.noUsername')}
                </span>
                <span className="max-w-72 truncate text-[11px] text-muted">{suggestion.origin}</span>
              </button>
            ))}
          </div>
        )}

        {/* Agent activity — ghost pointer, target highlight and action label for
            `cate.browser.*` input, which is otherwise indistinguishable from the
            user's own. Sits above the webview and never takes pointer events.
            Over a server's picture it is the picture's own (laid over it, at its scale). */}
        {!showsPicture && (
          <AgentCursorOverlay
            panelId={panelId}
            ownerId={ownerId}
            scale={browserZoomFactor * viewportDisplayScale}
            onVisibilityChange={setAgentOverlayActive}
          />
        )}

        {/* Screenshot thumbnail */}
        {screenshot && (
          <div
            className="absolute bottom-3 right-3 z-20 group cursor-grab active:cursor-grabbing"
            style={{ animation: 'screenshot-in 0.3s ease-out' }}
          >
            <div
              className="relative w-44 rounded-lg overflow-hidden shadow-2xl border border-subtle hover:border-strong transition-all"
              draggable
              onMouseDown={(e) => e.stopPropagation()}
              onDragStart={handleScreenshotDragStart}
            >
              <img
                src={screenshot.dataUrl}
                alt={t('panels:browser.screenshot.alt')}
                className="w-full h-auto block pointer-events-none"
                draggable={false}
              />
              <button
                onClick={dismissScreenshot}
                className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center rounded-full bg-black/60 text-primary hover:bg-black/80 text-xs opacity-0 group-hover:opacity-100 transition-opacity"
              >
                ×
              </button>
            </div>
          </div>
        )}

      </div>
      </div>
      {settingsOpen && <BrowserSettingsSheet
        fill={covered} remote={remote}
        onNavigate={url => { if (covered) setSettingsOpen(false); navigateTo(url) }} onOpenPasswordManager={() => { void humanWrite('navigate', () => createBrowserTabBeside(workspaceId, panelId, BROWSER_PASSWORD_MANAGER_URL)) }}
        zoomPercent={Math.round(browserZoomFactor * 100)} onZoomOut={() => adjustBrowserZoom(-1)}
        onZoomIn={() => adjustBrowserZoom(1)} onZoomReset={() => applyBrowserZoom(1)}
        onClose={() => setSettingsOpen(false)} />}
      </div>
    </div>
  )
}
