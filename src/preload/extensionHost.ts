import type { WorkspaceSearchResult, WorkspaceReadResult, WorkspaceSearchStatus, WorkspaceOutlineResult } from '../shared/workspaceSearch'
// =============================================================================
// cateHost preload — injected into extension webview guests. Exposes the host
// API global (`window.<extensionGlobal>`, src/shared/extensionHostNames.ts),
// a thin promise-returning shim over the CATE_HOST_INVOKE IPC channel.
//
// The guest identity (extensionId / workspaceId / panelId) is read from the
// webview URL's query string (set by proxyServer.getProxyUrlFor, parameter
// names from the registry's extensionParamPrefix: <prefix>Ext, <prefix>Ws, <prefix>Panel).
//
// Methods not yet supported in Phase 1 still exist and resolve with an
// { error: 'unsupported' } result rather than being absent, so feature
// detection via cate.version works.
// =============================================================================

import { contextBridge, ipcRenderer } from 'electron'
import { trackHeldPointer } from '../shared/heldPointer'
import { measurePanelFit } from '../shared/panelOverflow'
import { cliText } from '../shared/i18n/cliText'
import { EXTENSION_GLOBAL, readExtensionPanelQuery } from '../shared/extensionHostNames'
import type {
  CodingTurnResult,
  CateBrowserSnapshot,
  CateData,
  CateDataChange,
  CateDroppedFile,
  CateHost,
  CateHostTheme,
  CateHostWorkspace,
  CatePanelContext,
  CatePanelInfo,
  CateRecordReveal,
} from '../shared/extension-host-api'

// Channel names are inlined (NOT imported from ../shared/ipc-channels) on
// purpose: this is a SECOND preload entry, and sharing a runtime module with
// src/preload/index.ts makes the bundler hoist it into a shared chunk that a
// sandboxed preload can't load — which breaks the main window's electronAPI.
// Keep these in sync with the CATE_HOST_* constants in src/shared/ipc-channels.ts.
const CATE_HOST_INVOKE = 'cate:invoke'
const CATE_HOST_SUBSCRIBE = 'cate:subscribe'
const CATE_HOST_UNSUBSCRIBE = 'cate:unsubscribe'
const CATE_HOST_EVENT = 'cate:event'

// Keep this block in sync with artifactFrame.ts and webviewWheel.ts. Each sandboxed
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

/** How this page tells its frame it refused an input. */
function reportRefusedInput(): void {
  try { ipcRenderer.sendToHost('cooperate:refused-input') } catch { /* not in a webview (an off-screen render) */ }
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

const { extensionId, workspaceId, panelId } = readExtensionPanelQuery(window.location.search)

// Also inlined, for the same reason: keep in sync with DATA_COMMAND_NAMES in
// src/shared/dataCommands.ts (extensionHost.test.tsx checks it).
const DATA_COMMANDS = ['list', 'describe', 'show', 'records', 'read', 'history', 'join', 'new', 'set', 'add', 'edit', 'remove',
  'attach', 'detach', 'apply', 'archive', 'restore', 'backups', 'revert', 'sheets', 'switch'] as const
const CATE_THEME_SYNC = 'cate:themeSync'
/** How the panel tells its frame it is on screen (`<webview>` ipc-message). */
const CATE_PANEL_READY = 'cate:panelReady'
const CATE_PANEL_CONTENT_SIZE = 'cate:panelContentSize'
ipcRenderer.on('cate:measurePanelContent', (_event, requestId: unknown) => {
  if (typeof requestId === 'string' && document.readyState !== 'loading') {
    ipcRenderer.sendToHost('cate:panelContentMeasured', { requestId, ...measurePanelFit() })
  }
})
const CATE_PANEL_DEFER_UPDATE = 'cate:panelDeferUpdate'
const CATE_PANEL_APPLY_UPDATE = 'cate:panelApplyUpdate'
const CATE_PANEL_UPDATE_RESULT = 'cate:panelUpdateResult'
/** How the frame tells the panel the pointer was released outside it. */
const CATE_POINTER_RELEASED = 'cate:pointerReleased'

// A press that began in the panel and was released over the app's own page: end it for the panel.
const heldPointer = trackHeldPointer(document)
ipcRenderer.on(CATE_POINTER_RELEASED, () => { heldPointer.release() })

let updateNonce = 0
let deferredUpdate: { id: number; apply: () => void | Promise<void> } | undefined
const beforeUpdates = new Set<() => void | Promise<void>>()
ipcRenderer.on(CATE_PANEL_APPLY_UPDATE, async (_event, requestId: unknown, updateId: unknown) => {
  const pending = deferredUpdate
  if (typeof requestId !== 'number') return
  try {
    if (updateId === undefined) await Promise.all([...beforeUpdates].map(prepare => Promise.resolve().then(prepare)))
    else if (pending && updateId === pending.id) {
      await pending.apply()
      if (deferredUpdate === pending) deferredUpdate = undefined
    }
    ipcRenderer.sendToHost(CATE_PANEL_UPDATE_RESULT, requestId, true)
  } catch {
    ipcRenderer.sendToHost(CATE_PANEL_UPDATE_RESULT, requestId, false)
  }
})

/** One reverse-API call to main. */
function invoke(method: string, args?: unknown): Promise<unknown> {
  return ipcRenderer.invoke(CATE_HOST_INVOKE, { extensionId, workspaceId, panelId, method, args })
}

// One host subscription per topic, however many listeners the page has: the host is asked when the
// first listener arrives and told to stop only when the last one leaves, so removing one listener
// never silences the others (REQ-014.3).
const topicListeners = new Map<string, Set<(payload: unknown) => void>>()
/** A record to land on that arrived while nothing was listening: the next `onOpenRecord` listener hears it, once. */
let unheardRecord: { record: string } | null = null
ipcRenderer.on(CATE_HOST_EVENT, (_e: Electron.IpcRendererEvent, event: { panelId: string; topic: string; payload?: unknown }): void => {
  if (!event || event.panelId !== panelId) return
  const listeners = topicListeners.get(event.topic)
  if (!listeners?.size) {
    if (event.topic === 'panel.record') unheardRecord = event.payload as { record: string }
    return
  }
  if (event.topic === 'panel.record') unheardRecord = null
  for (const listener of [...listeners]) { try { listener(event.payload) } catch { /* one listener must not stop the rest */ } }
})

/** Listen for one topic of host events addressed to this panel. */
function subscribe<Payload>(topic: string, cb: (payload: Payload) => void): () => void {
  // Each call is its own listener, even when a page passes the same function twice.
  const listener = (payload: unknown): void => cb(payload as Payload)
  let listeners = topicListeners.get(topic)
  if (!listeners) topicListeners.set(topic, listeners = new Set())
  listeners.add(listener)
  if (listeners.size === 1) void ipcRenderer.invoke(CATE_HOST_SUBSCRIBE, { extensionId, workspaceId, panelId, topic })
  if (topic === 'panel.record' && unheardRecord) {
    // After the caller has its unsubscribe function. Whoever is listening by then hears it (they all started
    // after it arrived); if nobody is, it goes on waiting.
    queueMicrotask(() => {
      const waiting = unheardRecord
      if (!waiting || listeners.size === 0) return
      unheardRecord = null
      for (const each of [...listeners]) { try { each(waiting) } catch { /* one listener must not stop the rest */ } }
    })
  }
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return
    void ipcRenderer.invoke(CATE_HOST_UNSUBSCRIBE, { panelId, topic })
  }
}

// The frame knows which item this panel shows a moment after the page starts.
// Calls that depend on it wait for that, so a panel may call them at once.
const attached: Promise<unknown> = invoke('cate.panel.attach').catch(() => undefined)
const afterAttach = (method: string, args?: unknown): Promise<unknown> => attached.then(() => invoke(method, args))

type LinkAnswer = Awaited<ReturnType<CateHost['links']['open']>>
/** `links.open` always answers `{ ok, … }` (Panel Links REQ-006): the host's
 *  general refusals (`{ error }`, an extension that was turned off) become
 *  `not-opened`, with what the host said as the message. */
function linkAnswer(result: unknown): LinkAnswer {
  const answer = result && typeof result === 'object' ? result as Record<string, unknown> : {}
  if (answer.ok === true || (answer.ok === false && typeof answer.code === 'string')) return answer as LinkAnswer
  return { ok: false, code: 'not-opened', ...(typeof answer.error === 'string' ? { message: answer.error } : {}) }
}

// The theme is on the page before the first paint: the shadcn variables the
// UI kit reads, and the `dark` class. A theme change replaces them in place.
type PanelTheme = CateHostTheme & { type?: 'dark' | 'light'; vars?: Record<string, string> }
function applyTheme(theme: PanelTheme | null | undefined): void {
  const root = document.documentElement
  if (!theme?.vars || !root) return
  for (const [name, value] of Object.entries(theme.vars)) root.style.setProperty(name, value)
  root.classList.toggle('dark', theme.type === 'dark')
  root.style.colorScheme = theme.type === 'dark' ? 'dark' : 'light'
  // What the UI kit's drawn components (Mermaid) redraw on, as in an artifact frame.
  try { window.dispatchEvent(new Event('artifact:theme')) } catch { /* no window yet */ }
}
function applyThemeWhenPossible(theme: PanelTheme | null | undefined): void {
  if (document.documentElement) { applyTheme(theme); return }
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return
    observer.disconnect()
    applyTheme(theme)
  })
  observer.observe(document, { childList: true })
}
try { applyThemeWhenPossible(ipcRenderer.sendSync(CATE_THEME_SYNC, { extensionId, workspaceId, panelId }) as PanelTheme | null) } catch { /* no theme yet: the page keeps its own colours */ }
const themeListeners = new Set<(theme: CateHostTheme) => void>()
subscribe<PanelTheme>('theme.change', (theme) => {
  applyTheme(theme)
  for (const listener of themeListeners) { try { listener(theme) } catch { /* one listener must not stop the rest */ } }
})

const data = {
  ...Object.fromEntries(DATA_COMMANDS.map((command) => [command, (args?: Record<string, unknown>) => afterAttach(`cate.data.${command}`, args ?? {})])),
  onChange: (cb: (change: CateDataChange) => void) => subscribe<CateDataChange>('data.change', cb),
  attachmentUrl: (args: { item: string; record: string; name: string }) => afterAttach('cate.data.attachmentUrl', args) as Promise<string>,
} as CateData

let undoNoticeUntil = 0
function panelActed() {
  if (Date.now() >= undoNoticeUntil) return
  undoNoticeUntil = 0
  try { ipcRenderer.sendToHost('cate:sourcePanelInteraction') } catch { /* offscreen preview */ }
}
document.addEventListener('pointerdown',panelActed,true)
document.addEventListener('keydown',panelActed,true)
const api: CateHost = {
  version: () => invoke('cate.version') as Promise<number>,

  panel: {
    id: panelId,
    setTitle: (title: string) => invoke('cate.panel.setTitle', { title }).then(() => undefined),
    list: () => invoke('cate.panel.list') as Promise<CatePanelInfo[]>,
    focus: (targetPanelId: string) => invoke('cate.panel.focus', { panelId: targetPanelId }),
    close: (targetPanelId: string) => invoke('cate.panel.close', { panelId: targetPanelId }),
    context: () => afterAttach('cate.panel.context') as Promise<CatePanelContext>,
    onOpenRecord: (cb: (record: string) => void) => subscribe<{ record: string }>('panel.record', (payload) => cb(payload.record)),
    onRevealRecord: (cb: (record: string) => CateRecordReveal | Promise<CateRecordReveal>) => subscribe<{ record: string; requestId: string }>('panel.revealRecord', (payload) => {
      void Promise.resolve().then(() => cb(payload.record)).then(result => invoke('cate.panel.revealRecordResult', { requestId: payload.requestId, shown: result === true || (typeof result === 'object' && result?.shown === true), ...(typeof result === 'object' && result?.shown === true ? { bounds: result.bounds } : {}) }),
        () => invoke('cate.panel.revealRecordResult', { requestId: payload.requestId, shown: false })).catch(() => undefined)
    }),
    onContextChange: (cb: (context: CatePanelContext) => void) => subscribe<CatePanelContext>('panel.context', cb),
    setContentSize: (size) => {
      try { ipcRenderer.sendToHost(CATE_PANEL_CONTENT_SIZE, size) } catch { /* off-screen render */ }
    },
    deferUpdate: apply => {
      const pending = { id: ++updateNonce, apply }
      deferredUpdate = pending
      ipcRenderer.sendToHost(CATE_PANEL_DEFER_UPDATE, pending.id, true)
      return () => {
        if (deferredUpdate !== pending) return
        deferredUpdate = undefined
        ipcRenderer.sendToHost(CATE_PANEL_DEFER_UPDATE, pending.id, false)
      }
    },
    onBeforeUpdate: prepare => {
      beforeUpdates.add(prepare)
      return () => { beforeUpdates.delete(prepare) }
    },
    ready: () => {
      try { ipcRenderer.sendToHost(CATE_PANEL_READY) } catch { /* not in a webview (an off-screen render) */ }
      void invoke('cate.panel.ready').catch(() => undefined)
    },
  },

  workspace: {
    get: () => invoke('cate.workspace.get') as Promise<CateHostWorkspace>,
    search: options => invoke('cate.workspace.search', options) as Promise<WorkspaceSearchResult>,
    read: (path, opts) => invoke('cate.workspace.read', { path, ...opts }) as Promise<WorkspaceReadResult>,
    status: () => invoke('cate.workspace.status') as Promise<WorkspaceSearchStatus>,
    outline: path => invoke('cate.workspace.outline', { path }) as Promise<WorkspaceOutlineResult>,
  },

  theme: {
    get: () => invoke('cate.theme.get') as Promise<CateHostTheme>,
    onChange: (cb: (theme: CateHostTheme) => void) => { themeListeners.add(cb); return () => { themeListeners.delete(cb) } },
  },

  data,

  actions: {
    call: async (action, input = {}, options = {}) => {
      const reply = await afterAttach('cate.extension.call', {action, input, item: options.item, dryRun: options.dryRun}) as Awaited<ReturnType<CateHost['actions']['call']>>
      if (reply?.ok && reply.change) undoNoticeUntil = Date.now() + 8000
      return reply
    },
    askToFix: (source, row, problem) => navigator.userActivation?.isActive
      ? afterAttach('cate.extension.askToFix', {source, row, problem}) as ReturnType<CateHost['actions']['askToFix']>
      : Promise.resolve({ok:false,code:'no-access',message:cliText('app.askToFixFromRow')}),
    undo: change => afterAttach('cate.extension.call', {action: 'undo', input: {change}}) as ReturnType<CateHost['actions']['undo']>,
    refresh: () => afterAttach('cate.extension.call', {action: 'refresh'}) as ReturnType<CateHost['actions']['refresh']>,
    describe: () => afterAttach('cate.extension.describeActions') as ReturnType<CateHost['actions']['describe']>,
  },

  extension: {
    open: (args: { item: string; record?: string }) => afterAttach('cate.extension.open', { target: args.item, ...(args.record ? { record: args.record } : {}) }),
  },

  editor: {
    openFile: (path: string, opts?: { page?: number; line?: number; column?: number }) => invoke('cate.editor.openFile', { path, ...opts }),
  },

  // Only during the user's own click (or key press) in the panel: a panel can't open links on its own.
  links: {
    open: (href: string) => navigator.userActivation?.isActive
      ? afterAttach('cate.links.open', { href }).then(linkAnswer, () => ({ ok: false as const, code: 'not-opened' }))
      : Promise.resolve({ ok: false as const, code: 'no-user-action' }),
  },

  canvas: {
    createPanel: (
      type: string,
      opts?: {
        position?: { x: number; y: number }
        url?: string
        filePath?: string
        extensionId?: string
        extensionPanelId?: string
      },
    ) => invoke('cate.canvas.createPanel', { type, ...(opts ?? {}) }),
  },

  ui: {
    notify: (message: string, level?: 'info' | 'warn' | 'error') =>
      invoke('cate.ui.notify', { message, level }),
  },

  agent: {
    open: (opts?: { resume?: string }) =>
      invoke('cate.agent.open', { resume: opts?.resume }) as Promise<{ sessionId: string } | { error: string }>,
    send: (sessionId: string, prompt: string) =>
      invoke('cate.agent.send', { sessionId, prompt }) as Promise<CodingTurnResult | { error: string }>,
    dispose: (sessionId: string) => invoke('cate.agent.dispose', { sessionId }),
    cancel: () => invoke('cate.agent.cancel'),
  },

  browser: {
    open: (opts: { url: string; panelId?: string }) =>
      invoke('cate.browser.open', opts) as Promise<{ panelId: string; url: string }>,
    reload: (opts?: { panelId?: string }) => invoke('cate.browser.reload', opts) as Promise<{ ok: true }>,
    screenshot: (opts?: { panelId?: string }) =>
      invoke('cate.browser.screenshot', opts) as Promise<{ path: string }>,
    snapshot: (opts?: { panelId?: string }) =>
      invoke('cate.browser.snapshot', opts) as Promise<CateBrowserSnapshot>,
    click: (opts) => invoke('cate.browser.click', opts) as ReturnType<CateHost['browser']['click']>,
    fill: (opts) => invoke('cate.browser.fill', opts) as ReturnType<CateHost['browser']['fill']>,
    type: (opts) => invoke('cate.browser.type', opts) as ReturnType<CateHost['browser']['type']>,
    wait: (opts) => invoke('cate.browser.wait', opts) as ReturnType<CateHost['browser']['wait']>,
    press: (opts) => invoke('cate.browser.press', opts) as ReturnType<CateHost['browser']['press']>,
  },

  files: {
    onDrop: (cb: (files: CateDroppedFile[]) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        payload: { panelId: string; topic: string; payload?: { files?: CateDroppedFile[] } },
      ): void => {
        if (payload?.topic === 'files.drop' && payload.panelId === panelId) {
          cb(Array.isArray(payload.payload?.files) ? (payload.payload!.files as CateDroppedFile[]) : [])
        }
      }
      ipcRenderer.on(CATE_HOST_EVENT, listener)
      return () => ipcRenderer.removeListener(CATE_HOST_EVENT, listener)
    },
  },

  storage: {
    get: (key: string) => invoke('cate.storage.get', { key }),
    set: (key: string, value: unknown) => invoke('cate.storage.set', { key, value }).then(() => undefined),
    delete: (key: string) => invoke('cate.storage.delete', { key }).then(() => undefined),
    keys: () => invoke('cate.storage.keys') as Promise<string[]>,
    panel: {
      get: (key: string) => invoke('cate.storage.panel.get', { key }),
      set: (key: string, value: unknown) =>
        invoke('cate.storage.panel.set', { key, value }).then(() => undefined),
    },
    onChange: (cb: (key?: string) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        payload: { panelId: string; topic: string; payload?: { key?: string } },
      ): void => {
        if (payload?.topic === 'storage.change' && payload.panelId === panelId) {
          cb(payload.payload?.key)
        }
      }
      ipcRenderer.on(CATE_HOST_EVENT, listener)
      void ipcRenderer.invoke(CATE_HOST_SUBSCRIBE, {
        extensionId,
        workspaceId,
        panelId,
        topic: 'storage.change',
      })
      return () => {
        ipcRenderer.removeListener(CATE_HOST_EVENT, listener)
        void ipcRenderer.invoke(CATE_HOST_UNSUBSCRIBE, { panelId, topic: 'storage.change' })
      }
    },
  },
}

contextBridge.exposeInMainWorld(EXTENSION_GLOBAL, api)
