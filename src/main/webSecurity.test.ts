// Web contents — guest isolation and keyboard forwarding
// NO-TRACE: Additional guest security checks predate the phased case IDs.
// =============================================================================
// webSecurity.installWebContentsSecurity — the will-attach-webview hardening.
// Focus: the preload pinning for extension-proxy guests. An extension guest must
// run the CANONICAL cateHost preload, never whatever preload path the renderer
// supplied (a compromised renderer could point it at an arbitrary file). A plain
// guest receives only the canonical one-way browser focus observer.
// Test Plans: hotkey-review §4.1, agent-ui-redesign §4.7.5
// =============================================================================

import { setVoiceRecordingQuery } from './voice/recordingState'
import { describe, it, expect, vi, beforeEach, test } from 'vitest'
import type { Session } from 'electron'
import { BRAND } from '../shared/brand'

const PROXY_ORIGIN = 'http://127.0.0.1:5555'
const CANONICAL_PRELOAD = '/app/dist/preload/extensionHost.js'

vi.mock('./extensions/proxyServer', () => ({
  getProxyOrigin: () => PROXY_ORIGIN,
  getCateHostPreloadPath: () => CANONICAL_PRELOAD,
}))
vi.mock('./featureFlags', () => ({ disableWebviewHardening: () => false }))
const { settingsFixture } = vi.hoisted(() => ({ settingsFixture: { customShortcuts: {} as Record<string, unknown> } }))
vi.mock('./settingsFile', () => ({ getSetting: (key: string) => (key === 'customShortcuts' ? settingsFixture.customShortcuts : undefined) }))
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

// Capture the app.on('web-contents-created') callback so we can drive it.
const { createdHandlers } = vi.hoisted(() => ({ createdHandlers: [] as Array<(e: unknown, c: unknown) => void> }))
vi.mock('electron', () => ({
  app: {
    getName: () => BRAND.name,
    getLocale: () => 'en-US',
    on: (ev: string, cb: (e: unknown, c: unknown) => void) => {
      if (ev === 'web-contents-created') createdHandlers.push(cb)
    },
  },
  session: { fromPartition: (partition: string) => (partition === 'cooperate-artifact-frame' ? artifactSession : makeSession()) },
}))
const { artifactSession } = vi.hoisted(() => ({ artifactSession: {} as Record<string, unknown> }))
vi.mock('./artifacts/artifactFrameProtocol', () => ({
  getArtifactFramePreloadPath: () => '/app/dist/preload/artifactFrame.js',
  restrictArtifactFrameWebRTC: (contents: { setWebRTCIPHandlingPolicy(policy: string): void }) => contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'),
}))

function makeSession(): Record<string, unknown> {
  return {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    getUserAgent: vi.fn(() => `Mozilla/5.0 Chrome/142.0.0.0 Electron/41.0.0 ${BRAND.name}/1.0.0 Safari/537.36`),
    setUserAgent: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn(), onHeadersReceived: vi.fn() },
  }
}

import { configureBrowserGuestSession, contextActionForInput, installBrowserGuestContents, installWebContentsSecurity, isArtifactSendChord, switcherKeyForInput } from './webSecurity'
import { loadProgress, PAGE_HEADER, pageTally } from './extensions/joinedLoadProgress'
import { ARTIFACT_SEND_KEY, CANVAS_SWITCHER_KEY } from '../shared/ipc-channels'
import { resetSwitcherState, setSwitcherOpen } from './canvas/switcherState'
import { storedShortcut } from '../shared/types'
import { BROWSER_SHORTCUT, CONTEXT_ACTION, CONTEXT_GUEST_FOCUS, CONTEXT_READOUT_CLOSE } from '../shared/ipc-channels'
import { beginAgentBrowserAutomation, endAgentBrowserAutomation } from './browser/automationRegistry'
import { browserChallengeHint, recordBrowserChallengeResponse } from './browser/challengeSignals'
import { resetReadoutState, setReadoutOpen } from './context/readoutState'
import { noteServedCaptureRead, resetServedFlagKeyForTests, SERVED_CAPTURE_FRESH_MS } from './journal/servedFlagKey'

/** Build a fake webview WebContents, run the created-handlers over it, and
 *  return its captured will-attach-webview handler. */
function webviewHarness() {
  const listeners: Record<string, (...a: unknown[]) => void> = {}
  const contents = {
    id: 41,
    getType: () => 'webview',
    on: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb },
    once: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb },
    setWindowOpenHandler: vi.fn(),
    session: makeSession(),
  }
  for (const cb of createdHandlers) cb({}, contents)
  return { contents, listeners }
}

function attachHandlerForWebview(): (event: unknown, wp: Record<string, unknown>, params: Record<string, unknown>) => void {
  return webviewHarness().listeners['will-attach-webview'] as never
}

beforeEach(() => {
  createdHandlers.length = 0
  installWebContentsSecurity()
})

describe('will-attach-webview — extension-proxy preload pinning', () => {
  it('overwrites an attacker-supplied preload with the canonical cateHost path for a proxy-origin guest', () => {
    const handler = attachHandlerForWebview()
    const webPreferences: Record<string, unknown> = { preload: '/tmp/evil.js', preloadURL: 'file:///tmp/evil.js' }
    const params: Record<string, unknown> = { src: `${PROXY_ORIGIN}/ext/abc123/index.html` }
    handler({ preventDefault: vi.fn() }, webPreferences, params)
    expect(webPreferences.preload).toBe(CANONICAL_PRELOAD)
    expect(webPreferences.preloadURL).toBeUndefined()
    // Standard hardening still applied.
    expect(webPreferences.nodeIntegration).toBe(false)
    expect(webPreferences.contextIsolation).toBe(true)
    expect(webPreferences.sandbox).toBe(true)
  })

  it('pins the minimal browser preload for a plain guest', () => {
    const handler = attachHandlerForWebview()
    const webPreferences: Record<string, unknown> = { preload: '/tmp/evil.js', preloadURL: 'file:///tmp/evil.js' }
    const params: Record<string, unknown> = { src: 'https://example.com/page.html' }
    handler({ preventDefault: vi.fn() }, webPreferences, params)
    expect(webPreferences.preload).toMatch(/[/\\]preload[/\\]browserGuest\.js$/)
    expect(webPreferences.preloadURL).toBeUndefined()
  })

  it('allows a sandboxed data URL to attach and navigate in a browser guest', () => {
    const { listeners } = webviewHarness()
    const attachEvent = { preventDefault: vi.fn() }
    listeners['will-attach-webview'](
      attachEvent,
      {},
      { src: 'data:text/html,%3Ch1%3EFixture%3C%2Fh1%3E' },
    )
    expect(attachEvent.preventDefault).not.toHaveBeenCalled()

    const navigateEvent = { preventDefault: vi.fn() }
    listeners['will-navigate'](
      navigateEvent,
      'data:text/html,%3Ch1%3EFixture%3C%2Fh1%3E',
    )
    expect(navigateEvent.preventDefault).not.toHaveBeenCalled()
  })
})

describe('browser popup policy', () => {
  it('routes background links through the owning browser pane after checking the URL', () => {
    const { contents } = webviewHarness()
    configureBrowserGuestSession(contents.session as unknown as Session)
    const openBackgroundTab = vi.fn(() => true)
    installBrowserGuestContents(contents as never, { isDestroyed: () => false } as never, openBackgroundTab)
    const handler = contents.setWindowOpenHandler.mock.lastCall![0]
    const link = { url: 'https://example.com/destination', disposition: 'background-tab' }

    expect(handler(link)).toStrictEqual({ action: 'deny' })
    expect(openBackgroundTab).toHaveBeenCalledOnce()
    expect(openBackgroundTab).toHaveBeenCalledWith(link.url)
    expect(handler({ ...link, url: 'javascript:alert(1)' })).toStrictEqual({ action: 'deny' })
    expect(handler({ ...link, disposition: 'foreground-tab' })).toMatchObject({ action: 'allow' })
    expect(handler({ ...link, disposition: 'new-window' })).toMatchObject({ action: 'allow', outlivesOpener: false })
    expect(handler({ ...link, postBody: {} })).toMatchObject({ action: 'allow' })
    expect(openBackgroundTab).toHaveBeenCalledOnce()

    openBackgroundTab.mockReturnValueOnce(false)
    expect(handler(link)).toMatchObject({ action: 'allow' })
  })

  it('keeps HTTPS sign-in popups inside the app and blocks unsafe schemes', () => {
    const { contents, listeners } = webviewHarness()
    listeners['will-attach-webview'](
      { preventDefault: vi.fn() },
      {},
      { src: 'https://example.com' },
    )
    const handler = contents.setWindowOpenHandler.mock.calls[0][0] as (details: { url: string }) => {
      action: 'allow' | 'deny'
      outlivesOpener?: boolean
    }

    expect(handler({ url: 'https://accounts.google.com/o/oauth2/auth' })).toMatchObject({
      action: 'allow',
      outlivesOpener: false,
    })
    expect(handler({ url: 'javascript:alert(1)' })).toStrictEqual({ action: 'deny' })
  })

  it('does not grant browser popups to extension webviews', () => {
    const { contents, listeners } = webviewHarness()
    const params: Record<string, unknown> = { src: `${PROXY_ORIGIN}/ext/abc123/index.html` }
    listeners['will-attach-webview']({ preventDefault: vi.fn() }, {}, params)
    const handler = contents.setWindowOpenHandler.mock.calls[0][0] as
      (details: { url: string }) => { action: 'allow' | 'deny' }

    expect(handler({ url: 'https://example.com' })).toStrictEqual({ action: 'deny' })
    expect(params.allowpopups).toBeUndefined()
  })
})

describe('main-owned browser view navigation', () => {
  it('uses the browser allowlist for a WebContentsView reported as a window', () => {
    const targetSession = makeSession()
    configureBrowserGuestSession(targetSession as unknown as Session)
    const listeners: Record<string, (...args: unknown[]) => void> = {}
    const contents = {
      id: 42,
      getType: () => 'window',
      on: (event: string, callback: (...args: unknown[]) => void) => { listeners[event] = callback },
      once: (event: string, callback: (...args: unknown[]) => void) => { listeners[event] = callback },
      setWindowOpenHandler: vi.fn(),
      session: targetSession,
    }
    for (const callback of createdHandlers) callback({}, contents)
    installBrowserGuestContents(contents as never, { isDestroyed: () => false, send: vi.fn() } as never)

    recordBrowserChallengeResponse({
      resourceType: 'mainFrame', webContentsId: contents.id,
      url: 'https://de.wikipedia.org/', responseHeaders: { 'cf-mitigated': ['challenge'] },
    } as never)
    expect(browserChallengeHint(contents.id, 'https://de.wikipedia.org/')).toBe('cloudflare')
    listeners['did-start-navigation']({}, 'https://example.com/', false, true)
    expect(browserChallengeHint(contents.id, 'https://de.wikipedia.org/')).toBeUndefined()

    const httpsNavigation = { preventDefault: vi.fn() }
    listeners['will-navigate'](httpsNavigation, 'https://de.wikipedia.org/')
    expect(httpsNavigation.preventDefault).not.toHaveBeenCalled()

    const unsafeNavigation = { preventDefault: vi.fn() }
    listeners['will-navigate'](unsafeNavigation, 'javascript:alert(1)')
    expect(unsafeNavigation.preventDefault).toHaveBeenCalledOnce()
  })
})

// REQ-032: citations have a narrower policy than the browser address bar.
import { isAllowedGuestUrl } from '../shared/guestUrl'
test('T-U-5B.1.65 refuses active and local URL schemes in board/map citations', () => {
  for (const url of ['javascript:alert(1)', 'file:///tmp/private.html', 'data:text/html,hello', 'about:blank', 'not a url']) {
    expect(isAllowedGuestUrl(url, { citation: true })).toBe(false)
  }
  for (const url of ['https://example.com/source', 'http://localhost:8000/source']) {
    expect(isAllowedGuestUrl(url, { citation: true })).toBe(true)
  }
  expect(isAllowedGuestUrl('file:///tmp/local.html')).toBe(true)
  expect(isAllowedGuestUrl('data:text/html,fixture')).toBe(true)
})

// ---------------------------------------------------------------------------
// Context Service — guest recogniser (REQ-023 AC2–AC4, INV-07)
// ---------------------------------------------------------------------------

const isMac = process.platform === 'darwin'
const isWindows = process.platform === 'win32'

function keyDown(key: string, mods: Partial<{ meta: boolean; control: boolean; alt: boolean; shift: boolean; isAutoRepeat: boolean }> = {}): Electron.Input {
  return {
    type: 'keyDown', key, code: `Key${key.toUpperCase()}`, isAutoRepeat: false, isComposing: false, location: 0, modifiers: [],
    meta: false, control: false, alt: false, shift: false, ...mods,
  } as unknown as Electron.Input
}

/** The host platform's default readout chord. */
const readoutChord = (): Electron.Input => (isMac ? keyDown('e', { meta: true, control: true }) : keyDown('e', { control: true, alt: true }))
const copyChord = (): Electron.Input => (isMac ? keyDown('c', { meta: true, control: true }) : keyDown('c', { control: true, alt: true }))

describe(contextActionForInput, () => {
  it('T-U-041 maps the resolved context bindings to actions and ignores other chords, key-up and auto-repeat', () => {
    settingsFixture.customShortcuts = {}
    if (isWindows) {
      // Unbound by default on Windows (OQ-18): nothing is recognised.
      expect(contextActionForInput(keyDown('e', { control: true, alt: true }))).toBeNull()
      expect(contextActionForInput(keyDown('e', { meta: true, control: true }))).toBeNull()
    } else {
      expect(contextActionForInput(readoutChord())).toBe('contextReadout')
      expect(contextActionForInput(copyChord())).toBe('contextCopy')
      // The other platform's default does nothing here (T-E-020's premise).
      expect(contextActionForInput(isMac ? keyDown('e', { control: true, alt: true }) : keyDown('e', { meta: true, control: true }))).toBeNull()
    }
    expect(contextActionForInput({ ...readoutChord(), type: 'keyUp' } as Electron.Input)).toBeNull()
    // An auto-repeat of the chord is still recognised (so the hook can
    // prevent it); the hook, not the matcher, decides not to forward it.
    if (!isWindows) expect(contextActionForInput({ ...readoutChord(), isAutoRepeat: true } as Electron.Input)).toBe('contextReadout')
    expect(contextActionForInput(keyDown('e'))).toBeNull()
    expect(contextActionForInput(keyDown('c', { control: true }))).toBeNull()
    expect(contextActionForInput(keyDown('r', { meta: true }))).toBeNull()
  })

  it('T-U-041 picks up a rebinding from settings without a restart', () => {
    const platform = isMac ? 'darwin' : isWindows ? 'win32' : 'linux'
    settingsFixture.customShortcuts = { contextReadout: { ...storedShortcut('k', { control: true, option: true }), platform } }
    expect(contextActionForInput(keyDown('k', { control: true, alt: true }))).toBe('contextReadout')
    if (!isWindows) expect(contextActionForInput(readoutChord())).toBeNull()
    settingsFixture.customShortcuts = {}
  })
})

describe('guest before-input-event hooks', () => {
  function guestContents(url = 'https://example.com/') {
    const listeners: Record<string, (...a: unknown[]) => void> = {}
    const host = { id: 41, send: vi.fn(), isDestroyed: () => false, on: vi.fn(), once: vi.fn() }
    const contents = {
      on: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb },
      once: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb },
      setWindowOpenHandler: vi.fn(),
      session: makeSession(),
      hostWebContents: host,
      getType: () => 'webview',
      getURL: () => url,
      isDestroyed: () => false,
      executeJavaScriptInIsolatedWorld: vi.fn(async () => false),
    }
    return { contents, listeners, host }
  }

  it('forwards pointer zoom taps and repeats to the owning renderer', () => {
    settingsFixture.customShortcuts = {}
    for (const extension of [false, true]) {
      const { contents, listeners, host } = guestContents()
      if (extension) { for (const cb of createdHandlers) cb({}, contents) }
      else installBrowserGuestContents(contents as never, host as never)
      const event = { preventDefault: vi.fn() }
      const input = keyDown('3', isMac ? { meta: true } : { control: true })
      listeners['before-input-event'](event, input)
      listeners['before-input-event'](event, { ...input, isAutoRepeat: true })
      expect(event.preventDefault).toHaveBeenCalledTimes(2)
      expect(host.send.mock.calls).toStrictEqual([[CONTEXT_ACTION, 'zoomToPointer'], [CONTEXT_ACTION, 'zoomToPointer']])
    }
  })

  it.skipIf(isWindows)('T-I-24.1.17 browser and extension guests forward the flag chord when only the joined server\'s capture is on', () => {
    settingsFixture.customShortcuts = {}
    const chord = isMac ? keyDown('E', { meta: true, control: true, shift: true }) : keyDown('E', { control: true, alt: true, shift: true })
    for (const extension of [false, true]) {
      resetServedFlagKeyForTests()
      const { contents, listeners, host } = guestContents()
      if (extension) { for (const cb of createdHandlers) cb({}, contents) }
      else installBrowserGuestContents(contents as never, host as never)
      const before = { preventDefault: vi.fn() }
      listeners['before-input-event'](before, chord)
      // Both captures off: the page keeps the chord.
      expect(before.preventDefault).not.toHaveBeenCalled()
      expect(host.send).not.toHaveBeenCalled()
      noteServedCaptureRead(host.id, { settings: { enabled: true }, status: 'recording' })
      const after = { preventDefault: vi.fn() }
      listeners['before-input-event'](after, chord)
      expect(after.preventDefault).toHaveBeenCalledOnce()
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'contextFlag')
    }
    resetServedFlagKeyForTests()
  })

  it.skipIf(isWindows)('T-I-24.1.17 the flag chord follows the window\'s own server reads: another window, an off read and a lapsed read do not forward it', () => {
    settingsFixture.customShortcuts = {}
    const chord = isMac ? keyDown('E', { meta: true, control: true, shift: true }) : keyDown('E', { control: true, alt: true, shift: true })
    resetServedFlagKeyForTests()
    expect(contextActionForInput(chord, undefined, 7)).toBeNull()
    noteServedCaptureRead(7, { settings: { enabled: true }, status: 'paused' })
    expect(contextActionForInput(chord, undefined, 7)).toBe('contextFlag')
    expect(contextActionForInput(chord, undefined, 8)).toBeNull()
    expect(contextActionForInput(chord)).toBeNull()
    noteServedCaptureRead(7, { settings: { enabled: false }, status: 'off' })
    expect(contextActionForInput(chord, undefined, 7)).toBeNull()
    vi.useFakeTimers()
    try {
      noteServedCaptureRead(7, { settings: { enabled: true }, status: 'recording' })
      vi.advanceTimersByTime(SERVED_CAPTURE_FRESH_MS - 1)
      expect(contextActionForInput(chord, undefined, 7)).toBe('contextFlag')
      vi.advanceTimersByTime(2)
      expect(contextActionForInput(chord, undefined, 7)).toBeNull()
    } finally { vi.useRealTimers() }
    noteServedCaptureRead(7, null)
    expect(contextActionForInput(chord, undefined, 7)).toBeNull()
    resetServedFlagKeyForTests()
  })

  it.skipIf(isWindows)('T-U-042 both guest types deliver voice chords once and swallow repeats', () => {
    settingsFixture.customShortcuts = {}
    for (const extension of [false,true]) {
      const {contents,listeners,host} = guestContents()
      if (extension) { for (const cb of createdHandlers) cb({},contents) }
      else installBrowserGuestContents(contents as never,host as never)
      for (const [key,action] of [['v','voiceNew'],['v','voiceContinue'],['a','dictate']]) {
        const input = keyDown(key,{control:true,meta:isMac,alt:!isMac,shift:action === 'voiceContinue'})
        expect(contextActionForInput(input)).toBe(action)
        const event = {preventDefault:vi.fn()}
        host.send.mockClear()
        listeners['before-input-event'](event,input)
        listeners['before-input-event'](event,{...input,isAutoRepeat:true})
        expect(event.preventDefault).toHaveBeenCalledTimes(2)
        expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION,action)
        expect(contextActionForInput({...input,type:'keyUp'} as Electron.Input)).toBeNull()
      }
    }
  })

  // Requirement: REQ-037: In an extension, artifact or browser page, the quick chat shortcut shall be held back from the page and handed to the window once per press; its auto-repeats shall be held back and not handed on.
  it.skipIf(isWindows).each([
    ['a browser', (contents: unknown, host: unknown) => installBrowserGuestContents(contents as never, host as never)],
    ['an extension', (contents: unknown) => createdHandlers.forEach(cb => cb({}, contents))],
  ])('T-U-26.2.25 %s guest hands the quick chat chord to the window once and swallows its repeats', (_, install) => {
    settingsFixture.customShortcuts = {}
    const input = keyDown('k', isMac ? { meta: true, control: true } : { control: true, alt: true })
    const { contents, listeners, host } = guestContents()
    install(contents, host)
    const event = { preventDefault: vi.fn<() => void>() }
    listeners['before-input-event'](event, input)
    listeners['before-input-event'](event, { ...input, isAutoRepeat: true })
    expect(event.preventDefault).toHaveBeenCalledTimes(2)
    expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'quickChat')
  })

  it.skipIf(isWindows)('captures only an eligible extension or artifact guest on the dictation shortcut', async () => {
    settingsFixture.customShortcuts = {}
    const input = keyDown('a', isMac ? {meta:true,control:true} : {control:true,alt:true})
    for (const [url, isArtifact] of [[`${PROXY_ORIGIN}/ext/abc/index.html`, false], ['cooperate-artifact://frame/index.html', true]] as const) {
      const { contents, listeners, host } = guestContents(url)
      const guest = isArtifact ? { ...contents, session: artifactSession, setWebRTCIPHandlingPolicy: vi.fn() } : contents
      for (const cb of createdHandlers) cb({}, guest)
      listeners['before-input-event']({ preventDefault: vi.fn() }, input)
      expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1)
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'dictate', expect.any(String))
    }
    const { contents, listeners, host } = guestContents()
    for (const cb of createdHandlers) cb({}, contents)
    listeners['before-input-event']({ preventDefault: vi.fn() }, input)
    expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'dictate')
  })

  it.skipIf(isWindows)('T-U-041 the browser WebContentsView hook prevents a context chord once and forwards it, and still maps browser keys', () => {
    settingsFixture.customShortcuts = {}
    const { contents, listeners, host } = guestContents()
    installBrowserGuestContents(contents as never, host as never)
    const prevented = { preventDefault: vi.fn() }
    listeners['before-input-event'](prevented, readoutChord())
    expect(prevented.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledWith(CONTEXT_ACTION, 'contextReadout')

    const reload = { preventDefault: vi.fn() }
    listeners['before-input-event'](reload, keyDown('r', isMac ? { meta: true } : { control: true }))
    expect(reload.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenLastCalledWith(BROWSER_SHORTCUT, 'reload')

    const plain = { preventDefault: vi.fn() }
    listeners['before-input-event'](plain, keyDown('e'))
    expect(plain.preventDefault).not.toHaveBeenCalled()
    expect(host.send).toHaveBeenCalledTimes(2)

    // INV-07: the auto-repeats of a held chord are prevented (they
    // never reach the page) but not forwarded — one press, one run.
    const repeat = { preventDefault: vi.fn() }
    listeners['before-input-event'](repeat, { ...readoutChord(), isAutoRepeat: true })
    expect(repeat.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledTimes(2)
  })

  it('forwards find from browser views but leaves extension find shortcuts alone', () => {
    for (const extension of [false, true]) {
      const { contents, listeners, host } = guestContents()
      if (extension) { for (const cb of createdHandlers) cb({}, contents) }
      else installBrowserGuestContents(contents as never, host as never)
      const event = { preventDefault: vi.fn() }
      listeners['before-input-event'](event, keyDown('f', isMac ? { meta: true } : { control: true }))
      if (extension) {
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(host.send).not.toHaveBeenCalledWith(BROWSER_SHORTCUT, 'find')
      } else {
        expect(event.preventDefault).toHaveBeenCalledOnce()
        expect(host.send).toHaveBeenCalledWith(BROWSER_SHORTCUT, 'find')
      }
    }
  })

  it.each([false,true])('plain Enter sends only the owning host recording in a guest (extension=%s)', extension => {
    const {contents,listeners,host}=guestContents()
    Object.assign(host,{id:42})
    if(extension) {for(const cb of createdHandlers) cb({},contents)}
    else installBrowserGuestContents(contents as never,host as never)
    const fire=(extra:Partial<Electron.Input>={})=>{
      const event={preventDefault:vi.fn()}
      listeners['before-input-event'](event,{type:'keyDown',key:'Enter',code:'Enter',isAutoRepeat:false,isComposing:false,meta:false,control:false,alt:false,shift:false,...extra})
      return event
    }
    setVoiceRecordingQuery(owner=>owner===42)
    try {
      expect(fire().preventDefault).toHaveBeenCalledOnce()
      expect(host.send).toHaveBeenCalledExactlyOnceWith('voice:send')
      host.send.mockClear()
      expect(fire({isAutoRepeat:true}).preventDefault).toHaveBeenCalledOnce()
      expect(host.send).not.toHaveBeenCalled()
      for(const extra of [{meta:true},{control:true},{alt:true},{shift:true},{isComposing:true},{type:'keyUp'}] as Partial<Electron.Input>[]) {
        expect(fire(extra).preventDefault).not.toHaveBeenCalled()
      }
      expect(host.send).not.toHaveBeenCalled()
      setVoiceRecordingQuery(owner=>owner===43)
      expect(fire().preventDefault).not.toHaveBeenCalled()
      setVoiceRecordingQuery(()=>false)
      expect(fire().preventDefault).not.toHaveBeenCalled()
      expect(host.send).not.toHaveBeenCalled()
    } finally {setVoiceRecordingQuery(()=>false)}
  })

  it('voice Escape takes priority over a guest context readout', () => {
    resetReadoutState()
    const {contents,listeners,host}=guestContents()
    Object.assign(host,{id:42})
    installBrowserGuestContents(contents as never,host as never)
    setReadoutOpen(42,true);setVoiceRecordingQuery(owner=>owner===42)
    try {
      const event={preventDefault:vi.fn()}
      listeners['before-input-event'](event,{type:'keyDown',key:'Escape',isAutoRepeat:false})
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(host.send).toHaveBeenCalledExactlyOnceWith('voice:escape')
    } finally {setVoiceRecordingQuery(()=>false);resetReadoutState()}
  })

  it('T-U-041 Escape in a guest closes the host\'s floating readout while it is open and reaches the page otherwise', () => {
    resetReadoutState()
    const { contents, listeners, host } = guestContents()
    const hostWithId = Object.assign(host, { id: 41 })
    installBrowserGuestContents(contents as never, hostWithId as never)
    const escape = (): Electron.Input => ({ type: 'keyDown', key: 'Escape', code: 'Escape', isAutoRepeat: false, meta: false, control: false, alt: false, shift: false } as Electron.Input)

    // Closed: Escape is the page's.
    const closed = { preventDefault: vi.fn() }
    listeners['before-input-event'](closed, escape())
    expect(closed.preventDefault).not.toHaveBeenCalled()
    expect(hostWithId.send).not.toHaveBeenCalled()

    // Open: Escape is consumed and closes the readout.
    setReadoutOpen(41, true)
    const open = { preventDefault: vi.fn() }
    listeners['before-input-event'](open, escape())
    expect(open.preventDefault).toHaveBeenCalledTimes(1)
    expect(hostWithId.send).toHaveBeenCalledWith(CONTEXT_READOUT_CLOSE)
    // A repeat or a modified Escape is not the close gesture.
    const repeat = { preventDefault: vi.fn() }
    listeners['before-input-event'](repeat, { ...escape(), isAutoRepeat: true })
    expect(repeat.preventDefault).not.toHaveBeenCalled()
    const shifted = { preventDefault: vi.fn() }
    listeners['before-input-event'](shifted, { ...escape(), shift: true })
    expect(shifted.preventDefault).not.toHaveBeenCalled()
    expect(hostWithId.send).toHaveBeenCalledTimes(1)

    // Closed again: back to the page.
    setReadoutOpen(41, false)
    const after = { preventDefault: vi.fn() }
    listeners['before-input-event'](after, escape())
    expect(after.preventDefault).not.toHaveBeenCalled()
    expect(hostWithId.send).toHaveBeenCalledTimes(1)
  })

  it('an extension <webview> guest adopts the active panel on a human mouseDown only: never on its own focus event, never under agent-browser automation', () => {
    createdHandlers.length = 0
    installWebContentsSecurity()
    const { contents, listeners, host } = guestContents()
    Object.assign(contents, { id: 4242 })
    for (const cb of createdHandlers) cb({}, contents)
    // The guest's own focus event (an extension focusing itself on load) is not listened to.
    expect(listeners['focus']).toBeUndefined()
    // A human press adopts.
    listeners['before-mouse-event']({}, { type: 'mouseDown' })
    expect(host.send).toHaveBeenCalledWith(CONTEXT_GUEST_FOCUS, { webContentsId: 4242 })
    host.send.mockClear()
    listeners['before-mouse-event']({}, { type: 'mouseMove' })
    listeners['before-mouse-event']({}, { type: 'mouseUp' })
    expect(host.send).not.toHaveBeenCalled()
    // A press injected while the agent browser drives this guest does not.
    beginAgentBrowserAutomation(4242)
    listeners['before-mouse-event']({}, { type: 'mouseDown' })
    expect(host.send).not.toHaveBeenCalled()
    endAgentBrowserAutomation(4242)
    listeners['before-mouse-event']({}, { type: 'mouseDown' })
    expect(host.send).toHaveBeenCalledTimes(1)
  })

  it.skipIf(isWindows)('T-U-041 the extension <webview> hook does the same through hostWebContents', () => {
    settingsFixture.customShortcuts = {}
    createdHandlers.length = 0
    installWebContentsSecurity()
    const { contents, listeners, host } = guestContents()
    for (const cb of createdHandlers) cb({}, contents)
    const event = { preventDefault: vi.fn() }
    listeners['before-input-event'](event, copyChord())
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledWith(CONTEXT_ACTION, 'contextCopy')
  })
})

test('T-U-004 browser and extension guest sessions still deny microphone media requests', () => {
  const browser = makeSession()
  configureBrowserGuestSession(browser as unknown as Session)
  const guest = webviewHarness()
  guest.listeners['will-attach-webview']({ preventDefault: vi.fn() }, {}, { src: `${PROXY_ORIGIN}/ext/test` })
  const extension = guest.contents.session
  for (const target of [browser, extension]) {
    const request = vi.mocked(target.setPermissionRequestHandler as ReturnType<typeof vi.fn>).mock.calls[0][0]
    const check = vi.mocked(target.setPermissionCheckHandler as ReturnType<typeof vi.fn>).mock.calls[0][0]
    const answer = vi.fn()
    request(null, 'media', answer, { mediaTypes: ['audio'] })
    expect(answer).toHaveBeenCalledWith(false)
    expect(check(null, 'media', 'https://guest.test', { mediaType: 'audio' })).toBe(false)
  }
})

test('an extension page\'s requests to this app say which page asks, whatever the page says; its count goes with the page', () => {
  const guest = webviewHarness()
  guest.listeners['will-attach-webview']({ preventDefault: vi.fn() }, {}, { src: `${PROXY_ORIGIN}/ext/test` })
  const stamp = vi.mocked((guest.contents.session.webRequest as { onBeforeSendHeaders: ReturnType<typeof vi.fn> }).onBeforeSendHeaders).mock.calls[0][0] as (details: unknown, callback: (answer: { requestHeaders: Record<string, string> }) => void) => void
  const sent = (url: string) => {
    const callback = vi.fn()
    stamp({ url, webContentsId: 41, resourceType: 'script', requestHeaders: { 'X-Page-Load': '7 image', accept: '*/*' } }, callback)
    return callback.mock.calls[0][0].requestHeaders
  }
  expect(sent(`${PROXY_ORIGIN}/ext/test/main.js`)).toStrictEqual({ accept: '*/*', [PAGE_HEADER]: '41 script' })
  expect(sent('https://example.com/x.js')).toStrictEqual({ accept: '*/*' })

  pageTally(41).requested('main.js')
  guest.listeners.destroyed()
  expect(loadProgress(41)).toBeNull()
})

// ---------------------------------------------------------------------------
// Phase 13 — REQ-008 (canvas chords from a guest) and REQ-009 (switcher keys)
// ---------------------------------------------------------------------------

describe('Phase 13 guest forwarding', () => {
  function hostedGuest(id = 11) {
    const listeners: Record<string, (...a: unknown[]) => void> = {}
    const host = { id, send: vi.fn(), focus: vi.fn(), isDestroyed: () => false }
    const contents = { on: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb }, setWindowOpenHandler: vi.fn(), session: makeSession() }
    installBrowserGuestContents(contents as never, host as never)
    const fire = (input: Partial<Electron.Input> & { type: string; key: string }) => {
      const event = { preventDefault: vi.fn() }
      listeners['before-input-event'](event, { isAutoRepeat: false, meta: false, control: false, alt: false, shift: false, code: '', ...input })
      return event
    }
    return { host, fire }
  }

  // Requirement: REQ-007 AC2. A browser page shall forward Control Space to the canvas tool.
  it.each(['darwin', 'linux'])('T-I-27A.7.04 Control Space from a %s page switches the tool once', platform => {
    vi.stubGlobal('location', { search: '?platform=' + platform })
    try {
      settingsFixture.customShortcuts = {}
      resetSwitcherState()
      const { host, fire } = hostedGuest()
      const chord = { ...keyDown(' ', { control: true }), code: 'Space' }
      expect(fire(chord).preventDefault).toHaveBeenCalledExactlyOnceWith()
      fire({ ...chord, isAutoRepeat: true })
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'toggleTool')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // Requirement: REQ-001 AC6. A page shall hand both voice commands and activity to the host.
  it.each(['darwin', 'linux'].flatMap(platform =>
    [['v', 'voiceNew'], ['v', 'voiceContinue'], ['r', 'showRelated']].map(([key, action]) => ({ platform, key, action }))
  ))('T-I-27A.1.01 forwards $platform $action once', ({ platform, key, action }) => {
    vi.stubGlobal('location', { search: '?platform=' + platform })
    try {
      settingsFixture.customShortcuts = {}
      resetSwitcherState()
      const { host, fire } = hostedGuest()
      const event = fire(keyDown(key, { control: true, meta: platform === 'darwin', alt: platform === 'linux', shift: action === 'voiceContinue' }))
      expect(event.preventDefault).toHaveBeenCalledExactlyOnceWith()
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, action)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // Requirement: REQ-001 AC4. The former voice shortcut shall reach the page.
  it('T-I-27A.1.02 a page keeps Control Command S', () => {
    vi.stubGlobal('location', { search: '?platform=darwin' })
    try {
      settingsFixture.customShortcuts = {}
      resetSwitcherState()
      const { host, fire } = hostedGuest()
      expect(fire(keyDown('s', { meta: true, control: true })).preventDefault).not.toHaveBeenCalled()
      expect(host.send).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.skipIf(isWindows)('T-U-008 Show Related forwards once and consumes repeats', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState()
    const { host, fire } = hostedGuest()
    const chord = keyDown('r', isMac ? { meta: true, control: true } : { control: true, alt: true })
    expect(fire(chord).preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'showRelated')
    expect(fire({ ...chord, isAutoRepeat: true }).preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledTimes(1)
  })
  it.skipIf(isWindows)('T-U-009 honors rebinding', () => {
    resetSwitcherState()
    const { host, fire } = hostedGuest()
    const chord = keyDown('r', isMac ? { meta: true, control: true } : { control: true, alt: true })
    settingsFixture.customShortcuts = { showRelated: { ...storedShortcut('q', { control: true, option: true }), platform: isMac ? 'darwin' : 'linux' } }
    host.send.mockClear()
    expect(fire(chord).preventDefault).not.toHaveBeenCalled()
    expect(host.send).not.toHaveBeenCalled()
    expect(fire(keyDown('q', { control: true, alt: true })).preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'showRelated')
  })
  const cmd = (mods: Record<string, boolean> = {}) => (isMac ? { meta: true, ...mods } : { control: true, ...mods })

  it.each(['darwin', 'linux', 'win32'])('%s guest release uses the same primary modifier as the renderer', platform => {
    vi.stubGlobal('location', { search: '?platform=' + platform })
    try {
      const primary = platform === 'darwin' ? { meta: true } : { control: true }
      expect(contextActionForInput(keyDown('Escape', primary), {})).toBe('releaseToCanvas')
      const other = platform === 'darwin' ? { control: true } : { meta: true }
      expect(contextActionForInput(keyDown('Escape', other), {})).toBeNull()
      const overrides = { releaseToCanvas: storedShortcut('q', { command: true, option: true }) }
      expect(contextActionForInput(keyDown('q', { ...primary, alt: true }), overrides)).toBe('releaseToCanvas')
      expect(contextActionForInput(keyDown('Escape', primary), overrides)).toBeNull()
    } finally { vi.unstubAllGlobals() }
  })

  it.skipIf(isWindows)('T-U-019 default canvas chords in a guest are prevented and forwarded once with the right action', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState()
    const { host, fire } = hostedGuest()
    const chords: Array<[string, Electron.Input]> = [
      ['releaseToCanvas', keyDown('Escape', cmd())],
      ['focusNext', keyDown('Tab', { control: true })],
      ['focusPrevious', keyDown('Tab', { control: true, shift: true })],
      ['nextTab', isMac ? keyDown(']', { meta: true, shift: true }) : keyDown('PageDown', { control: true })],
      ['previousTab', isMac ? keyDown('[', { meta: true, shift: true }) : keyDown('PageUp', { control: true })],
      ['fitToContents', keyDown('4', cmd())],
    ]
    for (const [action, input] of chords) {
      host.send.mockClear(); host.focus.mockClear()
      expect(contextActionForInput(input)).toBe(action)
      const event = fire(input)
      expect(event.preventDefault).toHaveBeenCalledTimes(1)
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, action)
      // Forwarding alone cannot know whether the renderer will run or ignore
      // the action. Focus remains in the guest until the renderer claims it.
      expect(host.focus).not.toHaveBeenCalled()
    }
  })

  it.skipIf(isWindows)('T-U-020 after customShortcuts rebinds releaseToCanvas, the new chord forwards and the old one reaches the page, with no restart', () => {
    resetSwitcherState()
    const platform = isMac ? 'darwin' : 'linux'
    settingsFixture.customShortcuts = { releaseToCanvas: storedShortcut('q', { command: true, option: true }) }
    const { host, fire } = hostedGuest()
    const rebound = fire(keyDown('q', { ...cmd(), alt: true }))
    expect(rebound.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'releaseToCanvas')
    host.send.mockClear()
    const old = fire(keyDown('Escape', cmd()))
    expect(old.preventDefault).not.toHaveBeenCalled()
    expect(host.send).not.toHaveBeenCalled()
    settingsFixture.customShortcuts = {}
    void platform
  })

  it.skipIf(isWindows)('T-U-021 auto-repeat: releaseToCanvas repeats are prevented and not forwarded; focusNext and nextTab repeats are forwarded', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState()
    const { host, fire } = hostedGuest()
    const release = fire({ ...keyDown('Escape', cmd()), isAutoRepeat: true })
    expect(release.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).not.toHaveBeenCalled()
    const next = fire({ ...keyDown('Tab', { control: true }), isAutoRepeat: true })
    expect(next.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenLastCalledWith(CONTEXT_ACTION, 'focusNext')
    const tab = fire({ ...(isMac ? keyDown(']', { meta: true, shift: true }) : keyDown('PageDown', { control: true })), isAutoRepeat: true })
    expect(tab.preventDefault).toHaveBeenCalledTimes(1)
    expect(host.send).toHaveBeenLastCalledWith(CONTEXT_ACTION, 'nextTab')
    expect(host.send).toHaveBeenCalledTimes(2)
  })

  it.skipIf(!isMac)('T-U-022 Cmd+[ / Cmd+] still map to back / forward; Cmd+Shift+[ is previousTab, not back', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState()
    const { host, fire } = hostedGuest()
    // A physical Cmd+Shift+] reports key '}' with code BracketRight: still Next Tab.
    fire({ ...keyDown('}', { meta: true, shift: true }), code: 'BracketRight' })
    expect(host.send).toHaveBeenLastCalledWith(CONTEXT_ACTION, 'nextTab')
    fire({ ...keyDown('{', { meta: true, shift: true }), code: 'BracketLeft' })
    expect(host.send).toHaveBeenLastCalledWith(CONTEXT_ACTION, 'previousTab')
    fire({ ...keyDown('[', { meta: true }), code: 'BracketLeft' })
    expect(host.send).toHaveBeenLastCalledWith(BROWSER_SHORTCUT, 'back')
    fire({ ...keyDown(']', { meta: true }), code: 'BracketRight' })
    expect(host.send).toHaveBeenLastCalledWith(BROWSER_SHORTCUT, 'forward')
    fire({ ...keyDown('[', { meta: true, shift: true }), code: 'BracketLeft' })
    expect(host.send).toHaveBeenLastCalledWith(CONTEXT_ACTION, 'previousTab')
    fire({ ...keyDown('r', { meta: true }), code: 'KeyR' })
    expect(host.send).toHaveBeenLastCalledWith(BROWSER_SHORTCUT, 'reload')
  })

  it('T-U-023 plain Escape with no readout, voice or switcher flag is not prevented (INV-01)', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState(); resetReadoutState()
    const { host, fire } = hostedGuest(12)
    const event = fire(keyDown('Escape'))
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(host.send).not.toHaveBeenCalled()
  })

  it('T-U-025 with the flag set, Tab, Shift+Tab, Up, Down and Escape keydowns are prevented and forwarded as switcher keys; a Control keyUp is forwarded with its modifier state', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState()
    const { host, fire } = hostedGuest(21)
    setSwitcherOpen(21, true)
    try {
      const keys: Array<[string, Partial<Electron.Input>]> = [['Tab', {}], ['Tab', { shift: true }], ['ArrowUp', {}], ['ArrowDown', {}], ['Escape', {}]]
      for (const [key, mods] of keys) {
        host.send.mockClear()
        const event = fire({ type: 'keyDown', key, ...mods })
        expect(event.preventDefault).toHaveBeenCalledTimes(1)
        expect(host.send).toHaveBeenCalledExactlyOnceWith(CANVAS_SWITCHER_KEY, { type: 'keyDown', key, meta: false, control: false, alt: false, shift: mods.shift === true })
      }
      host.send.mockClear()
      const up = fire({ type: 'keyUp', key: 'Control', control: false })
      expect(up.preventDefault).toHaveBeenCalledTimes(1)
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CANVAS_SWITCHER_KEY, { type: 'keyUp', key: 'Control', meta: false, control: false, alt: false, shift: false })
      // A key-up with Control still held reports it held.
      host.send.mockClear()
      fire({ type: 'keyUp', key: 'Shift', control: true })
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CANVAS_SWITCHER_KEY, expect.objectContaining({ type: 'keyUp', key: 'Shift', control: true }))
      // The chord itself still goes as an action (one dispatch, REQ-018.8).
      host.send.mockClear()
      fire(keyDown('Tab', { control: true }))
      expect(host.send).toHaveBeenCalledExactlyOnceWith(CONTEXT_ACTION, 'focusNext')
      expect(switcherKeyForInput(keyDown('a'))).toBeNull()
    } finally { resetSwitcherState() }
  })

  it('T-U-026 with the flag clear, key-ups and Tab / arrows / Escape are neither prevented nor forwarded', () => {
    settingsFixture.customShortcuts = {}
    resetSwitcherState(); resetReadoutState()
    const { host, fire } = hostedGuest(22)
    for (const input of [{ type: 'keyDown', key: 'Tab' }, { type: 'keyDown', key: 'ArrowDown' }, { type: 'keyDown', key: 'Escape' }, { type: 'keyUp', key: 'Control' }, { type: 'keyUp', key: 'Tab' }]) {
      const event = fire(input as never)
      expect(event.preventDefault).not.toHaveBeenCalled()
    }
    expect(host.send).not.toHaveBeenCalled()
  })
})

describe('T-U-004 artifact frames attach only as artifact guests', () => {
  const FRAME = 'cooperate-artifact://frame/index.html'
  const harden = (webPreferences: Record<string, unknown>) => {
    expect(webPreferences.nodeIntegration).toBe(false)
    expect(webPreferences.contextIsolation).toBe(true)
    expect(webPreferences.sandbox).toBe(true)
    expect(webPreferences.webSecurity).toBe(true)
  }

  it('pins the artifact preload and refuses popups for the frame in the artifact partition', () => {
    const event = { preventDefault: vi.fn() }
    const webPreferences: Record<string, unknown> = { partition: 'cooperate-artifact-frame', preload: '/tmp/evil.js', preloadURL: 'file:///tmp/evil.js', nodeIntegration: true }
    const params: Record<string, unknown> = { src: FRAME, allowpopups: 'true' }
    attachHandlerForWebview()(event, webPreferences, params)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(webPreferences.preload).toBe('/app/dist/preload/artifactFrame.js')
    expect(webPreferences.preloadURL).toBeUndefined()
    expect(params.allowpopups).toBeUndefined()
    harden(webPreferences)
  })

  it('blocks the frame URL in a browser or extension partition', () => {
    for (const partition of [undefined, 'persist:browser', 'persist:extension-abc']) {
      const event = { preventDefault: vi.fn() }
      attachHandlerForWebview()(event, partition ? { partition } : {}, { src: FRAME })
      expect(event.preventDefault).toHaveBeenCalled()
    }
  })

  it('blocks any other page in the artifact partition', () => {
    for (const src of ['https://example.com/', 'file:///etc/passwd', 'about:blank', `${PROXY_ORIGIN}/ext/abc/index.html`]) {
      const event = { preventDefault: vi.fn() }
      attachHandlerForWebview()(event, { partition: 'cooperate-artifact-frame' }, { src })
      expect(event.preventDefault).toHaveBeenCalled()
    }
  })

  it('rejects the frame scheme as an ordinary guest URL and a traversal-looking host', async () => {
    const { isAllowedGuestUrl } = await import('../shared/guestUrl')
    expect(isAllowedGuestUrl(FRAME)).toBe(false)
    expect(isAllowedGuestUrl('cooperate-artifact://frame/../../etc/passwd')).toBe(false)
    const event = { preventDefault: vi.fn() }
    attachHandlerForWebview()(event, { partition: 'cooperate-artifact-frame' }, { src: 'cooperate-artifact://evil/index.html' })
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('never lets an artifact guest navigate or open a window, and still forwards its focus', () => {
    const listeners: Record<string, (...a: unknown[]) => void> = {}
    const send = vi.fn()
    const contents = {
      id: 42,
      getType: () => 'webview',
      on: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb },
      setWindowOpenHandler: vi.fn(),
      setWebRTCIPHandlingPolicy: vi.fn(),
      session: artifactSession,
      hostWebContents: { send },
    }
    for (const cb of createdHandlers) cb({}, contents)
    // WebRTC in the guest may not use UDP (INV-01).
    expect(contents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
    const navigate = { preventDefault: vi.fn() }
    listeners['will-navigate'](navigate, 'https://example.com/')
    expect(navigate.preventDefault).toHaveBeenCalled()
    const frameNavigate = { preventDefault: vi.fn(), isMainFrame: true, url: 'https://example.com/' }
    listeners['will-frame-navigate'](frameNavigate)
    expect(frameNavigate.preventDefault).toHaveBeenCalled()
    const openHandler = contents.setWindowOpenHandler.mock.calls[0][0] as (details: { url: string }) => { action: string }
    expect(openHandler({ url: 'https://example.com/' })).toStrictEqual({ action: 'deny' })
    listeners['before-mouse-event']({}, { type: 'mouseDown' })
    expect(send).toHaveBeenCalledWith(CONTEXT_GUEST_FOCUS, { webContentsId: 42 })
  })

  function artifactGuest() {
    const listeners: Record<string, (...a: unknown[]) => void> = {}
    const send = vi.fn()
    const contents = {
      id: 42, getType: () => 'webview', on: (ev: string, cb: (...a: unknown[]) => void) => { listeners[ev] = cb },
      setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(), session: artifactSession, hostWebContents: { send },
    }
    for (const cb of createdHandlers) cb({}, contents)
    const press = (input: Partial<Electron.Input>) => {
      const event = { preventDefault: vi.fn() }
      listeners['before-input-event'](event, { type: 'keyDown', key: 'Enter', code: 'Enter', isAutoRepeat: false, meta: false, control: false, alt: false, shift: false, ...input })
      return event
    }
    return { send, press }
  }

  it('T-U-060 ⌘⇧⏎ and Ctrl+Shift+Enter pressed inside an artifact are kept from it and reported to its window once', () => {
    settingsFixture.customShortcuts = {}
    for (const modifier of [{ meta: true }, { control: true }]) {
      const { send, press } = artifactGuest()
      expect(press({ ...modifier, shift: true }).preventDefault).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledExactlyOnceWith(ARTIFACT_SEND_KEY, { webContentsId: 42 })
      // A held chord is still kept from the artifact, and is not reported again.
      expect(press({ ...modifier, shift: true, isAutoRepeat: true }).preventDefault).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(1)
    }
  })

  it('T-U-060 every other Enter stays the artifact\'s own, and only artifact guests report the chord', () => {
    settingsFixture.customShortcuts = {}
    const { send, press } = artifactGuest()
    for (const input of [{}, { shift: true }, { meta: true }, { control: true }, { meta: true, shift: true, alt: true }, { meta: true, shift: true, type: 'keyUp' as const }, { meta: true, shift: true, key: 'a', code: 'KeyA' }]) {
      expect(press(input).preventDefault).not.toHaveBeenCalled()
    }
    expect(send).not.toHaveBeenCalled()
    expect(isArtifactSendChord({ type: 'keyDown', key: 'Enter', meta: true, shift: true } as Electron.Input)).toBe(true)
    // An extension guest pressing the same keys reports nothing of the kind.
    const other = webviewHarness()
    const hostSend = vi.fn()
    ;(other.contents as unknown as { hostWebContents: unknown }).hostWebContents = { id: 7, send: hostSend }
    other.listeners['before-input-event']({ preventDefault: vi.fn() }, { type: 'keyDown', key: 'Enter', code: 'Enter', isAutoRepeat: false, meta: true, control: false, alt: false, shift: true })
    expect(hostSend).not.toHaveBeenCalledWith(ARTIFACT_SEND_KEY, expect.anything())
  })
})
