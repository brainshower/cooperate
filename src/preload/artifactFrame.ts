// Pinned preload for artifact frames (Requirements REQ-002, §7.4). It exposes
// exactly one narrow channel to the page — `artifactHost.send/onMessage` —
// and nothing of Node, Electron or {{appName}}'s own APIs (INV-01).
//
// In a viewer the frame is a <webview>, so messages go to the embedding page
// with sendToHost. The off-screen screenshot window (`?mode=offscreen`) has no
// host page, so it sends to the main process instead.
import { contextBridge, ipcRenderer } from 'electron'

// Literal, not imported: a sandboxed preload must be one self-contained file,
// and a shared import could be split into a chunk it cannot load. Equal to
// ARTIFACT_FRAME_CHANNEL (checked by artifactFramePreload.test.ts).
const ARTIFACT_FRAME_CHANNEL = 'artifact-frame'

// Keep this block in sync with extensionHost.ts and webviewWheel.ts. Each sandboxed
// preload is a standalone bundle, so it cannot import a shared runtime chunk.
let canvasWheelEnabled = false
let wheelDestination: 'guest' | 'canvas' = 'guest'
let lastWheelAt = -Infinity
let canvasZoom: number | undefined
ipcRenderer.on('cooperate:canvas-zoom', (_event, scale: unknown) => {
  const zoom = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1
  const changed = canvasZoom !== undefined && zoom !== canvasZoom
  canvasZoom = zoom
  if (changed) window.dispatchEvent(new Event('cooperate:canvas-zoom-changed'))
  document.documentElement.style.setProperty('--cooperate-canvas-zoom', String(zoom))
})
ipcRenderer.on('cooperate:canvas-wheel-enabled', (_event, enabled: unknown) => {
  canvasWheelEnabled = enabled === true
  lastWheelAt = -Infinity
})

function canScrollGuest(event: WheelEvent): boolean {
  const root = document.scrollingElement ?? null
  const html = document.documentElement
  const htmlStyle = getComputedStyle(html)
  // When HTML leaves overflow visible, BODY's overflow applies to the
  // viewport. Its own scroll position then stays zero even at the edge.
  const viewportBody = htmlStyle.overflowX === 'visible' && htmlStyle.overflowY === 'visible'
    ? document.body : null
  const canScroll = (element: Element, viewport: boolean) => {
    const style = viewport ? getComputedStyle(viewportBody ?? html) : getComputedStyle(element)
    const axis = (delta: number, position: number, range: number, overflow: string) =>
      delta !== 0 && (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay'
        || (viewport && overflow === 'visible'))
      && (delta < 0 ? position > 1 : position < range - 1)
    const width = viewport ? html.clientWidth : element.clientWidth
    const height = viewport ? html.clientHeight : element.clientHeight
    const rangeX = element.scrollWidth - width
    const left = style.direction === 'rtl' ? rangeX + element.scrollLeft : element.scrollLeft
    return axis(event.deltaX, left, rangeX, style.overflowX)
      || axis(event.deltaY, element.scrollTop, element.scrollHeight - height, style.overflowY)
  }
  return event.composedPath().some(element => element instanceof Element && element !== root && element !== viewportBody
    && canScroll(element, false))
    || (root !== null && canScroll(root, true))
}

function forwardCanvasWheel(event: WheelEvent): void {
  event.preventDefault()
  event.stopImmediatePropagation()
  ipcRenderer.sendToHost('cooperate:canvas-wheel', {
    deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
    wheelDeltaY: (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY,
    ctrlKey: event.ctrlKey, metaKey: event.metaKey,
    x: event.clientX / window.innerWidth, y: event.clientY / window.innerHeight,
  })
}

window.addEventListener('wheel', (event) => {
  if (canvasWheelEnabled && event.isTrusted && (event.ctrlKey || event.metaKey) && event.deltaY) {
    forwardCanvasWheel(event)
  }
}, { capture: true, passive: false })

// Give guest widgets first refusal on ordinary input. As in the canvas's DOM
// panels, decide once per gesture so reaching a scroll edge doesn't pan.
window.addEventListener('wheel', (event) => {
  if (!canvasWheelEnabled || !event.isTrusted || event.ctrlKey || event.metaKey
    || (!event.deltaX && !event.deltaY)) return
  const now = performance.now()
  if (now - lastWheelAt >= 150) {
    wheelDestination = event.defaultPrevented || canScrollGuest(event) ? 'guest' : 'canvas'
  }
  lastWheelAt = now
  if (wheelDestination === 'canvas' && !event.defaultPrevented) forwardCanvasWheel(event)
}, { passive: false })

/** How this page tells its viewer it refused an input. */
function reportRefusedInput(): void {
  try { ipcRenderer.sendToHost('cooperate:refused-input') } catch { /* the off-screen screenshot window has no host */ }
}

// Keep this block the same in extensionHost.ts, artifactFrame.ts and browserGuest.ts
// (guestWatching.test.ts checks it); renderer/canvas/webviewWatching.ts sends the
// state. While this screen watches (Always-On Server Fixes REQ-012 AC3), the page
// takes no input: its own handlers never see a press, key, paste or drop, so its
// program is never asked. The wheel passes, unless the state gives a `wheelGap`
// (a local browser panel's page, REQ-013 AC5: its page is the server's, shared by
// every screen); then it is refused and reported once per gesture, a gesture
// ending after `wheelGap` ms of quiet. Modifiers, copy and the keys of the actions
// that change nothing (`pass`) pass. Each refused gesture is reported once.
type WatchingChord = { key: string; command: boolean; shift: boolean; option: boolean; control: boolean }
let watchingInput = false
let watchingPass: WatchingChord[] = []
let watchingMac = true
let watchingWheelGap = 0
let watchingWheelAt = Number.NEGATIVE_INFINITY
ipcRenderer.on('cooperate:watching', (_event, state: unknown) => {
  const next = state && typeof state === 'object' ? state as { watching?: unknown; pass?: unknown; platform?: unknown; wheelGap?: unknown } : {}
  watchingInput = next.watching === true
  watchingPass = Array.isArray(next.pass) ? next.pass as WatchingChord[] : []
  watchingMac = next.platform !== 'linux' && next.platform !== 'win32'
  watchingWheelGap = typeof next.wheelGap === 'number' && next.wheelGap > 0 ? next.wheelGap : 0
  if (watchingInput && document.activeElement instanceof HTMLElement) document.activeElement.blur()
})
const WATCHING_CODES: Record<string, string> = {
  Equal: '=', Minus: '-', Comma: ',', Period: '.', Slash: '/', Backquote: '`', BracketLeft: '[', BracketRight: ']',
  Semicolon: ';', Quote: "'", Backslash: '\\', Space: ' ', Tab: '\t', Enter: '\r',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
}
function watchingKeyPasses(event: KeyboardEvent): boolean {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return true
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c') return true
  if (event.type !== 'keydown') return false
  const code = event.code ?? ''
  const key = code.startsWith('Key') ? code.slice(3).toLowerCase()
    : code.startsWith('Digit') ? code.slice(5) : WATCHING_CODES[code] ?? event.key
  return watchingPass.some(chord => chord.key === key && chord.shift === event.shiftKey && chord.option === event.altKey
    && (watchingMac ? chord.command === event.metaKey && chord.control === event.ctrlKey
      : !event.metaKey && (chord.command || chord.control) === event.ctrlKey))
}
const WATCHING_REFUSED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu',
  'touchstart', 'touchend', 'keydown', 'keypress', 'keyup', 'beforeinput', 'paste', 'cut', 'drop', 'dragstart', 'dragover']
const WATCHING_FLASHES = new Set(['pointerdown', 'keydown', 'paste', 'drop', 'contextmenu'])
window.addEventListener('wheel', (event) => {
  if (!watchingInput || watchingWheelGap === 0) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (event.timeStamp - watchingWheelAt > watchingWheelGap) reportRefusedInput()
  watchingWheelAt = event.timeStamp
}, { capture: true, passive: false })
for (const type of WATCHING_REFUSED) {
  window.addEventListener(type, (event) => {
    if (!watchingInput || (event instanceof KeyboardEvent && watchingKeyPasses(event))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (WATCHING_FLASHES.has(type) && !(event instanceof KeyboardEvent && event.repeat)) reportRefusedInput()
  }, { capture: true, passive: false })
}

// Decided per message, not at preload time: the page URL may not be final
// while the preload runs. The screenshot window also passes a command-line flag.
const OFFSCREEN_FLAG = '--artifact-frame-offscreen'
function isOffscreen(): boolean {
  try { if (process.argv.includes(OFFSCREEN_FLAG)) return true } catch { /* no argv */ }
  try { return new URLSearchParams(window.location.search).get('mode') === 'offscreen' } catch { return false }
}
const queue: unknown[] = []
let handler: ((message: unknown) => void) | null = null

ipcRenderer.on(ARTIFACT_FRAME_CHANNEL, (_event, message: unknown) => {
  if (handler) handler(message)
  else queue.push(message)
})

contextBridge.exposeInMainWorld('artifactHost', {
  send(message: unknown) {
    // Only plain data crosses; the viewer validates every message again.
    let copy: unknown
    try { copy = JSON.parse(JSON.stringify(message)) } catch { return }
    if (isOffscreen()) ipcRenderer.send(ARTIFACT_FRAME_CHANNEL, copy)
    else ipcRenderer.sendToHost(ARTIFACT_FRAME_CHANNEL, copy)
  },
  onMessage(callback: (message: unknown) => void) {
    if (typeof callback !== 'function' || handler) return
    handler = callback
    for (const message of queue.splice(0)) callback(message)
  },
})
