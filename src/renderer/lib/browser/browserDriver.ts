import { englishT } from '../../../shared/i18n'
import { NAVIGATION_WAIT_MS, PAGE_LOAD_WAIT_MS, STALE_SECTION, validatePageSearch, type PageSearchAction, type PageSearchTicket } from '../../../shared/browserPageSearch'
// =============================================================================
// browserDriver — renderer routing for the `cate.browser.*` reverse API.
//
// The renderer owns browser panel selection, tab state, and visible agent
// activity. All page observation and interaction is performed by the required
// main-process agent-browser service. No automation JavaScript is injected into
// the guest and there is no secondary input backend.
// =============================================================================

import { useAppStore } from '../../stores/appStore'
import { portalRegistry, type PortalWebview } from '../portalRegistry'
import {
  getCanvasOpsById,
  placementForBackgroundPanel,
  resolvePanelLocation,
} from '../workspace/canvasAccess'
import { emitAgentCursor, emitBrowserContentChanged } from './agentCursor'
import { extractReadable } from './extraction/extract'
import { createBrowserTabBeside, panelStack } from '../workspace/panelStack'
import { closePanelWithConfirm } from '../closePanelWithConfirm'
import { resolveTabId } from '../../../shared/browserTabIds'
import { isBrowserInternalPage } from './internalPages'
import { browserCreationPlacement } from './browserCreationPlacement'
import { PANEL_MINIMUM_SIZES, activeBrowserTab, isStartPageUrl, type ActorAttribution } from '../../../shared/types'
import {
  agentBrowserActivityLabel,
  agentBrowserCommandShowsActivity,
  isReadOnlyAgentBrowserCommand,
  validateAgentBrowserCommand,
} from '../../../shared/agentBrowserCommand'

export type BrowserOutcome = { ok: true; result?: unknown } | { ok: false; error: string }

const ACTING_METHODS = new Set([
  'click',
  'dblclick',
  'hover',
  'fill',
  'type',
  'press',
  'select',
  'check',
  'uncheck',
  'drag',
  'scroll',
  'mouse',
])

export function findBrowserPanelId(workspaceId: string): string | null {
  const workspace = useAppStore.getState().workspaces.find((item) => item.id === workspaceId)
  if (!workspace) return null
  for (const panel of Object.values(workspace.panels)) {
    if (panel.type === 'browser') return panel.id
  }
  return null
}

function resolveTargetPanelId(
  workspaceId: string,
  args: Record<string, unknown>,
): { panelId: string } | { error: string } {
  const workspace = useAppStore.getState().workspaces.find((item) => item.id === workspaceId)
  const explicit = typeof args.panelId === 'string' ? args.panelId : undefined
  if (explicit) {
    const panel = workspace?.panels?.[explicit]
    return panel?.type === 'browser' ? { panelId: explicit } : { error: 'panel-not-in-window' }
  }
  return { error: englishT('panels:browserDriver.noClaim') }
}

async function waitForWebview(
  panelId: string,
  timeoutMs = 8_000,
): Promise<PortalWebview | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const webview = portalRegistry.get(panelId)
    if (webview) return webview
    if (Date.now() >= deadline) return null
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function navigateAndReadUrl(
  webview: PortalWebview,
  navigate: () => void,
  timeoutMs = NAVIGATION_WAIT_MS,
): Promise<{ url: string } | { error: 'navigation-timeout' }> {
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      webview.removeEventListener('did-navigate', onNavigate)
      webview.removeEventListener('did-navigate-in-page', onNavigate)
    }
    const onNavigate = (event: { url?: string }) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ url: event.url ?? webview.getURL() })
    }
    webview.addEventListener('did-navigate', onNavigate)
    webview.addEventListener('did-navigate-in-page', onNavigate)
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ error: 'navigation-timeout' })
    }, timeoutMs)
    try {
      navigate()
    } catch (error) {
      settled = true
      cleanup()
      reject(error)
    }
  })
}

async function waitForGuestReady(
  webview: PortalWebview,
  requestedUrl: string,
  timeoutMs = NAVIGATION_WAIT_MS,
): Promise<{ url: string } | { error: 'navigation-timeout' }> {
  const needsNavigation = requestedUrl !== 'about:blank'
  return new Promise((resolve) => {
    let settled = false
    let navigated = !needsNavigation || webview.getURL() !== 'about:blank'
    const cleanup = () => {
      clearTimeout(timer)
      webview.removeEventListener('did-navigate', onNavigate)
      webview.removeEventListener('did-navigate-in-page', onNavigate)
      webview.removeEventListener('did-stop-loading', onLoadStop)
    }
    const finishIfReady = () => {
      if (settled || !navigated || webview.isLoading()) return
      settled = true
      cleanup()
      resolve({ url: webview.getURL() })
    }
    const onNavigate = (event: { url?: string }) => {
      if (!needsNavigation || (event.url ?? webview.getURL()) !== 'about:blank') navigated = true
      finishIfReady()
    }
    const onLoadStop = () => finishIfReady()
    webview.addEventListener('did-navigate', onNavigate)
    webview.addEventListener('did-navigate-in-page', onNavigate)
    webview.addEventListener('did-stop-loading', onLoadStop)
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ error: 'navigation-timeout' })
    }, timeoutMs)
    finishIfReady()
  })
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  return typeof args[key] === 'string' ? args[key] as string : undefined
}

function positiveNumberArg(args: Record<string, unknown>, key: string): number | null {
  const value = args[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

async function openBrowserTab(workspaceId: string, sourcePanelId: string, args: Record<string, unknown>): Promise<BrowserOutcome> {
  const url = stringArg(args, 'url')
  const panelId = createBrowserTabBeside(workspaceId, sourcePanelId, url, stringArg(args, 'creatorActorId'))
  if (!panelId) return { ok: false, error: 'panel-not-mounted' }
  // An off-screen window or a navigation failure still has the new tab.
  // Return its identity and let page commands check whether the guest is ready.
  let currentUrl = url
  if (url && !isStartPageUrl(url) && !isBrowserInternalPage(url)) {
    const deadline = Date.now() + 8_000
    const mounted = await waitForWebview(panelId)
    if (mounted) {
      const ready = await waitForGuestReady(mounted, url, Math.max(0, deadline - Date.now()))
      if ('url' in ready) currentUrl = ready.url
    }
  }
  return { ok: true, result: { panelId, tabId: panelId, url: currentUrl } }
}

async function control(
  webview: PortalWebview,
  request: Omit<Parameters<typeof window.electronAPI.browserControl>[0], 'webContentsId'>,
): Promise<Awaited<ReturnType<typeof window.electronAPI.browserControl>>> {
  return window.electronAPI.browserControl({ ...request, webContentsId: webview.getWebContentsId() })
}

/** E2E-only observation seam: inspect a mounted guest without entering the CLI
 * actor/visibility path that the security tests are intended to exercise. */
export function browserGuestReady(panelId: string): boolean {
  const webview = portalRegistry.get(panelId)
  return webview != null && !webview.isLoading()
}

/** E2E-only direct guest text reader. The guest DOM is serialized by the same
 * main-process bridge as normal extraction, then queried in a detached document. */
export async function browserGuestText(panelId: string, selector: string): Promise<string | null> {
  const webview = portalRegistry.get(panelId) ?? await waitForWebview(panelId)
  if (!webview) return null
  const response = await control(webview, { op: 'extract' })
  if (response.error || typeof response.html !== 'string') return null
  const document = new DOMParser().parseFromString(response.html, 'text/html')
  return document.querySelector(selector)?.textContent?.trim() ?? null
}

function activityLabel(method: string, args: Record<string, unknown>): string {
  if (method === 'fill' || method === 'type') {
    const text = typeof args.text === 'string' ? args.text.replace(/\s+/g, ' ').trim() : ''
    const short = text.length > 28 ? `${text.slice(0, 27)}…` : text
    return `${method} ${JSON.stringify(short)}`
  }
  if (method === 'press') return `press ${String(args.key ?? '')}`.trim()
  return method
}

/** `read --selector <css>` → the selector, if given. */
function readOption(command: readonly string[], option: string): string | undefined {
  for (let index = 1; index < command.length; index += 1) {
    if (command[index] === option) return command[index + 1]
    if (command[index].startsWith(`${option}=`)) return command[index].slice(option.length + 1)
  }
  return undefined
}

/**
 * `read` is Cate's own extraction, not a passthrough.
 *
 * agent-browser ships a `read` verb of its own that fetches a URL over the
 * network. Forwarding ours to it would put a network request behind a Read-tier
 * verb and lose the selector, empty-reason and size contracts, so `read` is
 * intercepted here and never reaches the service.
 */
async function executeRead(
  webview: PortalWebview,
  command: readonly string[],
): Promise<BrowserOutcome> {
  const response = await control(webview, { op: 'extract' })
  if (response.error) return { ok: false, error: response.error }
  if (typeof response.html !== 'string') return { ok: false, error: 'guest-dom-unavailable' }
  const url = response.url ?? webview.getURL()
  const result = extractReadable({
    html: response.html,
    url,
    selector: readOption(command, '--selector'),
    challengeHint: response.challengeHint,
  })
  return { ok: true, result: result.empty ? result : { ...result, url, title: response.title ?? webview.getTitle() } }
}

/** Wait, up to `PAGE_LOAD_WAIT_MS`, for a page still loading; a page that doesn't finish is
 *  `page-loading` (review 2026-12-16, part 2). Main owns the page, so main waits. */
async function settlePage(webview: PortalWebview, panelId: string): Promise<void> {
  const settled = await pageSearchRequest(webview, panelId, { type: 'settle', waitMs: PAGE_LOAD_WAIT_MS }) as { loaded?: unknown }
  if (settled.loaded !== true) throw new Error('page-loading')
}

const pendingPageExtractions = new Map<string, Promise<void>>()
async function pageSearchRequest(webview: PortalWebview, panelId: string, action: PageSearchAction): Promise<unknown> {
  const result = await window.electronAPI.browserViewCommand(panelId, webview.getWebContentsId(), { op: 'pageSearch', action })
  if (!result) throw new Error('page-search-unavailable')
  if (typeof result === 'object' && 'error' in result) throw new Error(String(result.error))
  // A cached response belongs to the view that was active when the call began.
  if (portalRegistry.get(panelId) !== webview) throw new Error(STALE_SECTION)
  return result
}
async function executePageSearch(webview: PortalWebview, panelId: string, args: Record<string, unknown>): Promise<BrowserOutcome> {
  try {
    const limit = args.limit ?? 5
    validatePageSearch(args.query, limit)
    if (args.refresh !== undefined && typeof args.refresh !== 'boolean') throw new Error('invalid-search-refresh')
    await settlePage(webview, panelId)
    const ticket = await pageSearchRequest(webview, panelId, { type: 'begin', refresh: args.refresh === true }) as PageSearchTicket
    if (!ticket.cached) {
      // Include the main-issued revision: a new navigation/refresh must not join
      // an extraction still running for an invalidated document in this guest.
      const key = `${panelId}:${webview.getWebContentsId()}:${ticket.snapshot}`
      let pending = pendingPageExtractions.get(key)
      if (!pending) {
        pending = (async () => {
          const extraction = await executeRead(webview, ['read'])
          if (!extraction.ok) throw new Error(extraction.error)
          await pageSearchRequest(webview, panelId, { type: 'commit', snapshot: ticket.snapshot, extraction: extraction.result as import('../../../shared/browserPageSearch').PageExtraction })
        })()
        pendingPageExtractions.set(key, pending)
        const current = pending
        void pending.finally(() => { if (pendingPageExtractions.get(key) === current) pendingPageExtractions.delete(key) }).catch(() => {})
      }
      await pending
    }
    return { ok: true, result: await pageSearchRequest(webview, panelId, { type: 'query', snapshot: ticket.snapshot, query: args.query, limit: limit as number }) }
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'page-search-unavailable' } }
}

async function executeAgentBrowser(
  webview: PortalWebview,
  panelId: string,
  method: string,
  args: Record<string, unknown>,
  actor?: ActorAttribution,
): Promise<BrowserOutcome> {
  let commandActivity: string[] | null = null
  if (method === 'command' || method === 'readCommand') {
    try {
      commandActivity = validateAgentBrowserCommand(args.command)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'invalid-browser-command' }
    }
    // Non-acting, so it emits no agent cursor (§6.3) and no content-changed event.
    if (commandActivity[0] === 'read') {
      const section = readOption(commandActivity, '--section')
      if (section !== undefined) {
        try { return { ok: true, result: await pageSearchRequest(webview, panelId, { type: 'read', section }) } }
        catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'page-search-unavailable' } }
      }
      // A page main can't wait for (a page shown from the server) is read as it is. A page still
      // loading after the wait is read too, as far as it got, and the reply says it was still
      // loading: a slow page's partial text is more use to the agent than no text.
      let stillLoading = false
      try { await settlePage(webview, panelId) }
      catch (error) { if (error instanceof Error && error.message === 'page-loading') stillLoading = true }
      const outcome = await executeRead(webview, commandActivity)
      if (stillLoading && outcome.ok && outcome.result && typeof outcome.result === 'object') {
        return { ok: true, result: { ...(outcome.result as Record<string, unknown>), stillLoading: true } }
      }
      return outcome
    }
  }
  if (ACTING_METHODS.has(method) || (commandActivity && agentBrowserCommandShowsActivity(commandActivity))) {
    emitAgentCursor(panelId, {
      kind: method === 'press' ? 'press' : method === 'scroll' ? 'scroll' : 'move',
      label: commandActivity ? agentBrowserActivityLabel(commandActivity) : activityLabel(method, args),
      ...(actor ? { actor } : {}),
    })
  }
  const response = await control(webview, { op: 'agentBrowser', method, args })
  if (response.error) return { ok: false, error: response.error }
  if (response.cursor) emitAgentCursor(panelId, {
    ...response.cursor,
    ...(actor ? { actor } : {}),
  })
  if (
    ACTING_METHODS.has(method)
    || method === 'evaluate'
    || method === 'dialogPolicy'
    || (commandActivity !== null && !isReadOnlyAgentBrowserCommand(commandActivity))
  ) {
    emitBrowserContentChanged(panelId)
  }
  return response.result === undefined ? { ok: true } : { ok: true, result: response.result }
}

export async function handleBrowserMethod(
  workspaceId: string,
  method: string,
  args: Record<string, unknown>,
  actor?: ActorAttribution,
): Promise<BrowserOutcome> {
  const name = method.slice('cate.browser.'.length)

  if (name === 'open') {
    const url = stringArg(args, 'url')
    if (!url) return { ok: false, error: 'url-required' }
    if (args.size !== undefined && args.newPanel !== true) return { ok: false, error: 'browser-size-requires-new-panel' }
    if (args.newTab === true && args.newPanel !== true) {
      const target = resolveTargetPanelId(workspaceId, args)
      if ('error' in target) return { ok: false, error: target.error }
      return openBrowserTab(workspaceId, target.panelId, args)
    }
    let panelId: string
    if (args.newPanel === true) {
      const creation = browserCreationPlacement(workspaceId, placementForBackgroundPanel(workspaceId, stringArg(args, 'placementGroupId')), args.size)
      if ('error' in creation) return { ok: false, error: creation.error }
      panelId = useAppStore.getState().createBrowser(
        workspaceId,
        url,
        undefined,
        creation.placement,
        undefined,
        // Reached only from cate.browser.* — an agent-opened panel, so the
        // research jar (REQ-027). Not caller-selectable: no argument here is
        // read from `args`, which is what stops a CLI verb choosing a jar
        // (REQ-028).
        'research',
      )
      const creatorActorId = stringArg(args, 'creatorActorId')
      if (creatorActorId) {
        useAppStore.getState().initializePanelCreatorActorId(workspaceId, panelId, creatorActorId)
      }
      const panelName = stringArg(args, 'name')?.trim()
      if (panelName) useAppStore.getState().updatePanelName(workspaceId, panelId, panelName)
    } else {
      const target = resolveTargetPanelId(workspaceId, args)
      if ('error' in target) {
        if (target.error !== 'no-browser') return { ok: false, error: target.error }
        panelId = useAppStore.getState().createBrowser(
          workspaceId,
          url,
          undefined,
          placementForBackgroundPanel(workspaceId, stringArg(args, 'placementGroupId')),
          undefined,
          'research',
        )
      } else {
        panelId = target.panelId
      }
    }

    useAppStore.getState().updateBrowserActiveTabUrl(workspaceId, panelId, url)
    const existing = portalRegistry.get(panelId)
    if (existing) {
      try {
        const result = await navigateAndReadUrl(existing, () => existing.loadURL(url))
        return 'error' in result ? { ok: false, error: result.error } : { ok: true, result: { panelId, url: result.url } }
      } catch {
        return { ok: false, error: 'webview-not-ready' }
      }
    }

    portalRegistry.getController(panelId)?.navigate(url)
    const mounted = await waitForWebview(panelId)
    if (!mounted) {
      return {
        ok: false,
        error: portalRegistry.getController(panelId) ? 'webview-not-ready' : 'panel-not-mounted',
      }
    }
    try {
      const result = await navigateAndReadUrl(mounted, () => mounted.loadURL(url))
      return 'error' in result ? { ok: false, error: result.error } : { ok: true, result: { panelId, url: result.url } }
    } catch {
      return { ok: false, error: 'webview-not-ready' }
    }
  }

  if (name === 'tabs' || name === 'tabNew' || name === 'tabSelect' || name === 'tabClose') {
    const target = resolveTargetPanelId(workspaceId, args)
    if ('error' in target) return { ok: false, error: target.error }
    if (name === 'tabNew') return openBrowserTab(workspaceId, target.panelId, args)
    const destination = panelStack(workspaceId, target.panelId)
    if (!destination) return { ok: false, error: 'panel-not-mounted' }
    const { stack } = destination
    const panels = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.panels
    const tabs = stack.panelIds.flatMap((id, index) => {
      const panel = panels?.[id]
      if (panel?.type !== 'browser') return []
      const page = activeBrowserTab(panel)
      return [{ id, url: page && !isStartPageUrl(page.url) ? page.url : '', title: page?.title || panel.title, active: index === stack.activeIndex }]
    })
    if (name === 'tabs') return { ok: true, result: { panelId: target.panelId, tabs } }

    // Main authorizes the exact target. Recheck membership in case it moved
    // between listing the stack and dispatching the mutation.
    const requested = stringArg(args, 'tabId')
    if (!requested) return { ok: false, error: 'tabId-required' }
    const resolved = args.exactTabId === true ? { tabId: requested } : resolveTabId(tabs, requested)
    if ('error' in resolved) return { ok: false, error: resolved.error }
    const { tabId } = resolved
    if (!tabs.some(tab => tab.id === tabId)) return { ok: false, error: 'no-such-tab' }
    const changed = name === 'tabSelect'
      ? destination.select(tabId)
      : await closePanelWithConfirm(workspaceId, tabId, { actor: 'agent' })
    return changed
      ? { ok: true, result: { tabId } }
      : { ok: false, error: 'no-such-tab' }
  }

  const target = resolveTargetPanelId(workspaceId, args)
  if ('error' in target) return { ok: false, error: target.error }

  if (name === 'viewport') {
    const controller = portalRegistry.getController(target.panelId)
    if (!controller) return { ok: false, error: 'panel-not-mounted' }
    const preset = stringArg(args, 'preset')
    if (preset === 'compact') {
      controller.setViewport({ preset })
      return { ok: true, result: { preset } }
    }
    const width = positiveNumberArg(args, 'width')
    const height = positiveNumberArg(args, 'height')
    if (
      !width
      || !height
      || (preset !== 'desktop' && preset !== 'mobile' && preset !== 'custom')
    ) {
      return { ok: false, error: 'invalid-browser-viewport' }
    }
    controller.setViewport({ preset, width, height })
    return { ok: true, result: { preset, width, height } }
  }

  if (name === 'resize') {
    const width = positiveNumberArg(args, 'width')
    const height = positiveNumberArg(args, 'height')
    if (!width || !height) return { ok: false, error: 'width-and-height-required' }
    const minimum = PANEL_MINIMUM_SIZES.browser
    if (width < minimum.width || height < minimum.height) {
      return {
        ok: false,
        error: `minimum-browser-panel-size-${minimum.width}x${minimum.height}`,
      }
    }
    const location = resolvePanelLocation(workspaceId, target.panelId)
    if (!location) return { ok: false, error: 'panel-not-mounted' }
    if (location.kind !== 'canvas') return { ok: false, error: 'browser-panel-is-docked' }
    const store = getCanvasOpsById(location.canvasPanelId)?.storeApi
    const nodeId = store?.getState().nodeForPanel(target.panelId)
    if (!store || !nodeId) return { ok: false, error: 'panel-not-mounted' }
    store.getState().resizeNode(nodeId, { width, height })
    return { ok: true, result: { panelId: target.panelId, width, height } }
  }

  const webview = portalRegistry.get(target.panelId) ?? await waitForWebview(target.panelId)
  if (!webview) {
    return {
      ok: false,
      error: portalRegistry.getController(target.panelId) ? 'webview-not-ready' : 'panel-not-mounted',
    }
  }

  if (name === 'search') return executePageSearch(webview, target.panelId, args)

  try {
    if (name === 'reload') {
      webview.reload()
      return { ok: true }
    }
    if (name === 'back' || name === 'forward') {
      const available = name === 'back' ? webview.canGoBack() : webview.canGoForward()
      if (!available) return { ok: false, error: 'no-history' }
      const result = await navigateAndReadUrl(webview, () => name === 'back' ? webview.goBack() : webview.goForward())
      return 'error' in result ? { ok: false, error: result.error } : { ok: true, result }
    }
    if (name === 'current') {
      return {
        ok: true,
        result: {
          panelId: target.panelId,
          url: webview.getURL(),
          title: webview.getTitle(),
          loading: webview.isLoading(),
          canGoBack: webview.canGoBack(),
          canGoForward: webview.canGoForward(),
        },
      }
    }
    if (name === 'downloads') {
      const response = await control(webview, { op: 'downloads' })
      return response.error
        ? { ok: false, error: response.error }
        : { ok: true, result: { downloads: response.downloads ?? [] } }
    }
    const { panelId: _routingPanelId, ...engineArgs } = args
    return executeAgentBrowser(webview, target.panelId, name, engineArgs, actor)
  } catch {
    return { ok: false, error: 'agent-browser-unavailable' }
  }
}
