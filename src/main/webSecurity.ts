import { VOICE_ESCAPE, VOICE_SEND } from '../shared/ipc-channels'
import { installAppWindowOpenHandler } from './windows/navigatorWindow'
import { isVoiceRecording } from './voice/recordingState'
import { captureGuestDictation } from './voice/guestDictation'
import { app, session, type Session, type WebContents } from 'electron'
import path from 'path'
import { fileURLToPath } from 'url'
import log from './logger'
import { t } from '../shared/i18n'
import { disableWebviewHardening } from './featureFlags'
import { ARTIFACT_SEND_KEY, BROWSER_SHORTCUT, CANVAS_SWITCHER_KEY, CONTEXT_ACTION, CONTEXT_GUEST_FOCUS, CONTEXT_READOUT_CLOSE } from '../shared/ipc-channels'
import { isReadoutOpen } from './context/readoutState'
import { trackGuestSelectionTarget } from './context/guestSelection'
import { isSwitcherOpen } from './canvas/switcherState'
import { isSwitcherKey, type GuestSwitcherKey } from '../shared/switcherKeys'
import { isAgentBrowserAutomationActive } from './browser/automationRegistry'
import { isAllowedGuestUrl } from '../shared/guestUrl'
import { normaliseShortcutKey, resolveShortcuts, type BrowserShortcutAction } from '../shared/types'
import { GUEST_FORWARDED_ACTIONS, REPEAT_FORWARDED_ACTIONS, detectShortcutPlatform, shortcutMatches, type GuestForwardedAction } from '../shared/shortcutPlatform'
import { getSetting } from './settingsFile'
import { flagKeyEnabled } from './journal/servedFlagKey'
import { getProxyOrigin, getCateHostPreloadPath } from './extensions/proxyServer'
import { forgetPage, markPageRequests } from './extensions/joinedLoadProgress'
import { getArtifactFramePreloadPath, restrictArtifactFrameWebRTC } from './artifacts/artifactFrameProtocol'
import { ARTIFACT_FRAME_PARTITION, isArtifactFrameUrl } from '../shared/artifacts'
import { clearBrowserChallengeResponse, watchBrowserChallengeResponses } from './browser/challengeSignals'
import { revealWindow } from './windows/reveal'
import { handleWindowSwitcherInput } from './windows/windowSwitcher'

/** True for the guest of an artifact viewer: it runs in the artifact
 *  partition's session, the only one that serves the frame scheme. */
function isArtifactFrameSession(target: Session | undefined): boolean {
  try { return !!target && target === session.fromPartition(ARTIFACT_FRAME_PARTITION) } catch { return false }
}

/** ⌘⇧⏎ (Ctrl+Shift+Enter elsewhere): Release, then Send, in the viewer's
 *  pending strip (Artifacts REQ-029.3/.4, Build Spec §B.6). */
export function isArtifactSendChord(input: Electron.Input): boolean {
  return input.type === 'keyDown' && input.key === 'Enter' && !!input.shift && !input.alt && (!!input.meta || !!input.control)
}

/** Artifact frames (Artifacts REQ-002): the frame never navigates (its runtime
 *  turns link clicks into requests to the viewer) and never opens windows.
 *  Global shortcuts still reach the app through the usual key forwarding. */
function installArtifactGuestContents(contents: WebContents): void {
  restrictArtifactFrameWebRTC(contents)
  contents.on('will-navigate', (event, url) => {
    log.warn('[artifact] Blocked frame navigation to %s', url)
    event.preventDefault()
  })
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame) return
    if (!isArtifactFrameUrl(event.url)) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    log.warn('[artifact] Blocked frame popup to %s', url)
    return { action: 'deny' }
  })
  contents.on('before-input-event', (event, input) => {
    // The user has just changed something inside the artifact, so the key
    // that sends it is pressed there. Main sees the key and tells the viewer;
    // the frame itself gets no new message to send (INV-01).
    if (isArtifactSendChord(input)) {
      event.preventDefault()
      if (input.isAutoRepeat) return
      try { contents.hostWebContents?.send(ARTIFACT_SEND_KEY, { webContentsId: contents.id }) } catch { /* host gone */ }
      return
    }
    handleGuestInput(event, input, () => contents.hostWebContents ?? undefined, false, contents)
  })
  contents.on('before-mouse-event', (_event, input) => {
    if (input.type !== 'mouseDown') return
    try { contents.hostWebContents?.send(CONTEXT_GUEST_FOCUS, { webContentsId: contents.id }) } catch { /* host gone */ }
  })
}

/** True iff `url` is served by the local extension proxy (an extension guest).
 *  Such guests keep their extension host preload (the reverse-API bridge) rather than
 *  having it stripped like a plain browser-panel webview. */
function isExtensionProxyUrl(url: string): boolean {
  const origin = getProxyOrigin()
  if (!origin) return false
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

function getBrowserGuestPreloadPath(): string {
  const base =
    typeof __dirname !== 'undefined'
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url))
  return path.join(base, '../preload/browserGuest.js')
}

export { getBrowserGuestPreloadPath }

/** Map a webview guest key event to a browser navigation action. Returns null
 *  for keys we don't own, so the guest page handles them normally. Uses
 *  `input.code` (layout-independent) rather than `input.key`. */
function browserActionForInput(input: Electron.Input): BrowserShortcutAction | null {
  if (input.type !== 'keyDown') return null
  const mod = process.platform === 'darwin' ? input.meta : input.control
  if (!mod) return null
  switch (input.code) {
    case 'KeyF':
      return input.shift || input.alt ? null : 'find'
    case 'KeyR':
      if (input.alt || (process.platform === 'darwin' ? input.control : input.meta)) return null
      return input.shift ? 'reloadHard' : 'reload'
    case 'KeyL':
      return input.shift ? null : 'focusUrl'
    case 'BracketLeft':
      return input.shift ? null : 'back'
    case 'BracketRight':
      return input.shift ? null : 'forward'
    default:
      return null
  }
}

/** Map a guest key event to a forwarded action: a context or voice action
 *  (Context Service REQ-023 AC2–AC4) or a Phase 13 canvas chord (REQ-008 —
 *  Release to Canvas, the switcher and the tab keys). Reads the resolved
 *  per-platform bindings on every key, so a rebinding in Settings takes effect
 *  without a restart. Auto-repeat keydowns of a held chord still match: the
 *  caller prevents them and forwards only the first, except for the actions
 *  in REPEAT_FORWARDED_ACTIONS (INV-07, GAP-003, REQ-008.3). Exported for the
 *  unit tests. */
export function contextActionForInput(input: Electron.Input, raw: unknown = getSetting('customShortcuts'), hostId?: number): GuestForwardedAction | null {
  if (input.type !== 'keyDown') return null
  if (!input.meta && !input.control && !input.alt) return null
  const resolved = resolveShortcuts(raw)
  const pressed = {
    key: normaliseShortcutKey(input.key, input.code, {shiftKey:!!input.shift,altKey:!!input.alt}),
    command: !!input.meta,
    control: !!input.control,
    option: !!input.alt,
    shift: !!input.shift,
  }
  const platform = detectShortcutPlatform()
  for (const action of GUEST_FORWARDED_ACTIONS) {
    // The flag key works when this computer's capture or the host window's joined server's is on (REQ-037 AC10).
    if (action === 'contextFlag' && !flagKeyEnabled(hostId)) continue
    const stored = resolved[action]
    // Command is the primary modifier in legacy settings: Ctrl on Linux/Windows,
    // matching the renderer and Electron menu accelerators. Never match Super.
    const effective = platform === 'darwin' ? stored : { ...stored, command: false, control: stored.command || stored.control }
    if (shortcutMatches(effective, pressed)) return action
  }
  return null
}

/** Phase 13 REQ-009.4: while the host's switcher is open, the keys that drive
 *  it (Tab, Shift+Tab, Up, Down, Escape — any modifiers) and every key-up
 *  (so the host can see the hold modifier release) are the host's, never
 *  the page's. Returns the payload to forward, or null to leave the key alone. */
export function switcherKeyForInput(input: Electron.Input): GuestSwitcherKey | null {
  if (input.type !== 'keyDown' && input.type !== 'keyUp') return null
  if (input.type === 'keyDown' && !isSwitcherKey(input.key)) return null
  return {
    type: input.type,
    key: input.key,
    meta: !!input.meta,
    control: !!input.control,
    alt: !!input.alt,
    shift: !!input.shift,
  }
}

/** A plain Escape keydown (no modifiers), first press only. */
function isPlainEscape(input: Electron.Input): boolean {
  return input.type === 'keyDown' && input.key === 'Escape' && !input.isAutoRepeat
    && !input.meta && !input.control && !input.alt && !input.shift
}

/** The shared before-input-event body for both guest kinds: a context binding
 *  is prevented and forwarded as CONTEXT_ACTION (exactly once, INV-07 — the
 *  auto-repeats of a held chord are prevented but not forwarded); Escape while
 *  the host's floating readout is open is prevented and closes it (REQ-025
 *  AC3); a browser navigation key is prevented and forwarded as
 *  BROWSER_SHORTCUT. Everything else reaches the page untouched. */
function handleGuestInput(event: Electron.Event, input: Electron.Input, host: () => WebContents | undefined, browserView = false, guest?: WebContents, inputContents = guest): void {
  if (handleWindowSwitcherInput(event, input, host(), inputContents)) return
  const context = contextActionForInput(input, undefined, host()?.id)
  if (context) {
    event.preventDefault()
    if (input.isAutoRepeat && !REPEAT_FORWARDED_ACTIONS.has(context)) return
    const target = host()
    try {
      if (target && guest && context === 'dictate') {
        const eligible = () => !guest.isDestroyed() && guest.hostWebContents === target
          && (isArtifactFrameSession(guest.session) ? isArtifactFrameUrl(guest.getURL()) : isExtensionProxyUrl(guest.getURL()))
        if (eligible()) {
          target.send(CONTEXT_ACTION, context, captureGuestDictation(target, guest, eligible))
          return
        }
      }
      target?.send(CONTEXT_ACTION, context)
    } catch { /* host gone — ignore */ }
    return
  }
  // Phase 13 REQ-009: the open switcher owns its keys and every key-up.
  {
    const target = host()
    if (target && isSwitcherOpen(target.id)) {
      const switcherKey = switcherKeyForInput(input)
      if (switcherKey) {
        event.preventDefault()
        try { target.send(CANVAS_SWITCHER_KEY, switcherKey) } catch { /* host gone — ignore */ }
        return
      }
    }
  }
  if (input.type === 'keyDown' && input.key === 'Enter' && !input.isComposing
    && !input.meta && !input.control && !input.alt && !input.shift) {
    const target = host()
    if (target && isVoiceRecording(target.id)) {
      event.preventDefault()
      if (!input.isAutoRepeat) {
        try { target.send(VOICE_SEND) } catch { /* host gone */ }
      }
      return
    }
  }
  if (isPlainEscape(input)) {
    const target = host()
    if (target && isVoiceRecording(target.id)) {
      event.preventDefault()
      try { target.send(VOICE_ESCAPE) } catch { /* host gone */ }
      return
    }
    if (!target || !isReadoutOpen(target.id)) return
    event.preventDefault()
    try { target.send(CONTEXT_READOUT_CLOSE) } catch { /* host gone — ignore */ }
    return
  }
  const action = browserActionForInput(input)
  if (action === 'find' && !browserView) return
  if (!action) return
  event.preventDefault()
  try { host()?.send(BROWSER_SHORTCUT, action) } catch { /* host gone — ignore */ }
}

const configuredGuestSessions = new WeakSet<Session>()
const browserGuestSessions = new WeakSet<Session>()
const browserGuestSessionPaths = new Set<string>()
const browserPopupContents = new WeakSet<WebContents>()

function isBrowserGuestSession(targetSession: Session): boolean {
  return browserGuestSessions.has(targetSession)
    || Boolean(targetSession.storagePath && browserGuestSessionPaths.has(targetSession.storagePath))
}

function isTrustedAppUrl(url: string): boolean {
  if (url.startsWith('file://')) return true
  if (!process.env.ELECTRON_RENDERER_URL) return false
  try {
    return new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
  } catch {
    return false
  }
}


function headerName(headers: Record<string, string[] | string>, wanted: string): string {
  return Object.keys(headers).find((name) => name.toLowerCase() === wanted.toLowerCase()) ?? wanted
}

function browserUserAgent(targetSession: Session): string {
  const product = app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return targetSession.getUserAgent()
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(new RegExp(`\\s${product}/[^\\s]+`, 'g'), '')
}

function configureBrowserIdentity(targetSession: Session): void {
  browserGuestSessions.add(targetSession)
  if (targetSession.storagePath) browserGuestSessionPaths.add(targetSession.storagePath)
  const userAgent = browserUserAgent(targetSession)
  targetSession.setUserAgent(userAgent, app.getLocale())

  targetSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders }
    headers[headerName(headers, 'User-Agent')] = userAgent
    const chromeMajor = /\b(?:Chrome|Chromium)\/(\d+)\./.exec(userAgent)?.[1]
    if (chromeMajor) {
      headers[headerName(headers, 'sec-ch-ua')] =
        `"Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}", "Not=A?Brand";v="24"`
      headers[headerName(headers, 'sec-ch-ua-mobile')] = '?0'
      headers[headerName(headers, 'sec-ch-ua-platform')] =
        process.platform === 'darwin' ? '"macOS"' : process.platform === 'win32' ? '"Windows"' : '"Linux"'
    }
    callback({ requestHeaders: headers })
  })
}

function configureGuestSessionPolicies(
  targetSession: Session,
  browserGuest: boolean,
): void {
  if (configuredGuestSessions.has(targetSession)) return
  configuredGuestSessions.add(targetSession)

  if (browserGuest) configureBrowserIdentity(targetSession)
  else markPageRequests(targetSession)

  const allowedPermissions = new Set(['cookies', 'storage-access'])

  targetSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (allowedPermissions.has(permission)) {
      callback(true)
      return
    }
    log.warn('[webview] Denied guest permission request: %s', permission)
    callback(false)
  })

  targetSession.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission))

  targetSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.resourceType === 'mainFrame' && !isAllowedGuestUrl(details.url)) {
      log.warn('[webview] Blocked guest navigation to %s', details.url)
      callback({ cancel: true })
      return
    }
    callback({})
  })
}

/** Apply the browser-panel session policy to a main-owned WebContentsView. */
export function configureBrowserGuestSession(targetSession: Session): void {
  configureGuestSessionPolicies(targetSession, true)
  watchBrowserChallengeResponses(targetSession)
}

/** Apply browser guest navigation, popup and shortcut policy to non-webview
 *  embedded contents. WebContentsView has no hostWebContents, so its owning
 *  Cate renderer is supplied explicitly for shortcut forwarding. */
export function installBrowserGuestContents(
  contents: WebContents,
  host: WebContents | (() => WebContents),
  openBackgroundTab?: (url: string) => boolean,
): void {
  contents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) clearBrowserChallengeResponse(contents.id)
  })
  contents.on('destroyed', () => clearBrowserChallengeResponse(contents.id))
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedGuestUrl(url)) {
      log.warn('[browser] Blocked guest navigation to %s', url)
      event.preventDefault()
    }
  })
  installBrowserPopupHandler(contents, openBackgroundTab)
  contents.on('before-input-event', (event, input) => {
    const owner = typeof host === 'function' ? host() : host
    handleGuestInput(event, input, () => (owner.isDestroyed() ? undefined : owner), true, undefined, contents)
  })
}

function installBrowserPopupHandler(contents: WebContents, openBackgroundTab?: (url: string) => boolean): void {
  contents.setWindowOpenHandler(({ url, disposition, postBody }) => {
    if (!isBrowserGuestSession(contents.session) || !isAllowedGuestUrl(url)) {
      log.warn('[browser] Blocked popup navigation to %s', url)
      return { action: 'deny' }
    }
    if (disposition === 'background-tab' && !postBody && openBackgroundTab?.(url)) {
      return { action: 'deny' }
    }
    return {
      action: 'allow',
      outlivesOpener: false,
      overrideBrowserWindowOptions: {
        width: 520,
        height: 720,
        show: false,
        autoHideMenuBar: true,
        title: t('main:browser.signInWindow.title'),
        webPreferences: {
          session: contents.session,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      },
    }
  })

  contents.on('did-create-window', (popup) => {
    browserPopupContents.add(popup.webContents)
    installBrowserPopupHandler(popup.webContents)
    popup.setMenuBarVisibility(false)
    popup.once('ready-to-show', () => {
      if (!popup.isDestroyed()) revealWindow(popup)
    })
  })
}

function guestSessionFor(contents: WebContents, partition?: string): Session {
  if (partition) return session.fromPartition(partition)
  return contents.session
}

export function installWebContentsSecurity(): void {
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'webview') trackGuestSelectionTarget(contents)
    if (contents.getType() === 'webview' && isArtifactFrameSession(contents.session)) {
      installArtifactGuestContents(contents)
    } else if (contents.getType() === 'webview') {
      contents.once('destroyed', () => forgetPage(contents.id))
      contents.on('will-navigate', (event, url) => {
        if (!isAllowedGuestUrl(url)) {
          log.warn('[browser] Blocked guest navigation to %s', url)
          event.preventDefault()
        }
      })

      installBrowserPopupHandler(contents)

      // Capture browser navigation keys (Cmd+R/[/]/L) even when the guest page
      // has keyboard focus, and forward them to the embedding renderer so the
      // focused BrowserPanel can act. Scoped to webview guests, so Monaco's
      // Cmd+[ / Cmd+] / Cmd+L are never affected.
      contents.on('before-input-event', (event, input) => {
        handleGuestInput(event, input, () => contents.hostWebContents ?? undefined, false, contents)
      })

      // Context Service [ASSUMPTION-01] fallback (REQ-019 AC2): tell the host
      // which guest the user clicked into so its panel becomes the active
      // panel. Only a human mouse press adopts (GAP-026, as the browser path
      // does in browserViews.ts): the guest's own `focus` event is NOT
      // forwarded, so an extension that focuses itself on load cannot take the
      // active panel from the user, and a press the agent browser injects
      // while it is driving this guest does not count either.
      const reportGuestFocus = (): void => {
        try { contents.hostWebContents?.send(CONTEXT_GUEST_FOCUS, { webContentsId: contents.id }) } catch { /* host gone */ }
      }
      contents.on('before-mouse-event', (_event, input) => {
        if (input.type === 'mouseDown' && !isAgentBrowserAutomationActive(contents.id)) reportGuestFocus()
      })
    } else {
      installAppWindowOpenHandler(contents)
    }

    if (contents.getType() === 'window') {
      contents.on('will-navigate', (event, url) => {
        // WebContentsView currently reports `window` here too. Its session is
        // configured before construction, so use that identity to keep remote
        // browser navigation out of the app-window allowlist.
        const allowed = browserPopupContents.has(contents) || isBrowserGuestSession(contents.session)
          ? isAllowedGuestUrl(url)
          : isTrustedAppUrl(url)
        if (!allowed) {
          log.warn('[security] Blocked app-window navigation to %s', url)
          event.preventDefault()
        }
      })
    }

    contents.on('will-attach-webview', (event, webPreferences, params) => {
      const src = typeof params.src === 'string' ? params.src : 'about:blank'
      const requestedPartition = typeof webPreferences.partition === 'string' ? webPreferences.partition : undefined
      // Artifact frames (REQ-002.9): the frame URL only in the artifact
      // partition, and the artifact partition only for the frame URL. Hardened
      // even when webview hardening is turned off for development.
      if (isArtifactFrameUrl(src) || requestedPartition === ARTIFACT_FRAME_PARTITION) {
        if (!isArtifactFrameUrl(src) || requestedPartition !== ARTIFACT_FRAME_PARTITION) {
          log.warn('[webview] Blocked artifact frame attach for %s in partition %s', src, requestedPartition ?? '(default)')
          event.preventDefault()
          return
        }
        ;(webPreferences as { preload?: string }).preload = getArtifactFramePreloadPath()
        delete (webPreferences as { preloadURL?: string }).preloadURL
        webPreferences.nodeIntegration = false
        ;(webPreferences as { nodeIntegrationInSubFrames?: boolean }).nodeIntegrationInSubFrames = false
        webPreferences.contextIsolation = true
        webPreferences.sandbox = true
        webPreferences.webSecurity = true
        ;(webPreferences as { allowRunningInsecureContent?: boolean }).allowRunningInsecureContent = false
        delete params.allowpopups
        return
      }

      if (disableWebviewHardening()) return

      if (!isAllowedGuestUrl(src)) {
        log.warn('[webview] Blocked guest attach for URL %s', src)
        event.preventDefault()
        return
      }

      // Never trust the preload path supplied by the renderer. Extension guests
      // get the canonical extension host bridge; ordinary browser guests get a
      // separate one-way focus observer used by password autofill. Neither
      // preload exposes Node or app APIs to remote page JavaScript.
      const extensionGuest = isExtensionProxyUrl(src)
      if (extensionGuest) {
        ;(webPreferences as { preload?: string }).preload = getCateHostPreloadPath()
        delete (webPreferences as { preloadURL?: string }).preloadURL
        log.info('[webview] Pinned extension host preload for extension guest %s', src)
      } else {
        ;(webPreferences as { preload?: string }).preload = getBrowserGuestPreloadPath()
        delete (webPreferences as { preloadURL?: string }).preloadURL
      }
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      webPreferences.webSecurity = true
      ;(webPreferences as { allowRunningInsecureContent?: boolean }).allowRunningInsecureContent = false

      // Allow `window.open()` from webview content so we can track OAuth /
      // Sign-In popups via Cate's popup registry. The setWindowOpenHandler
      // installed when the guest's webContents is created strictly filters
      // which URLs are actually allowed; this just removes the blanket veto.
      if (!extensionGuest) params.allowpopups = 'true'

      const partition = typeof webPreferences.partition === 'string' ? webPreferences.partition : undefined
      const targetSession = guestSessionFor(contents, partition)
      configureGuestSessionPolicies(targetSession, !extensionGuest)
    })
  })
}
