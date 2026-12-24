// =============================================================================
// did-fail-load classification for the BrowserPanel <webview>.
//
// Lives outside the React component so unit tests can import it without
// dragging Electron/React into the test environment.
// =============================================================================

import { t } from '../../shared/i18n'

/** Electron's errorCode for an aborted load (ERR_ABORTED) — fired when the
 *  user navigates away mid-load, a redirect supersedes the request, etc. */
const ERR_ABORTED = -3

export interface DidFailLoadEvent {
  errorCode: number
  errorDescription?: string
  isMainFrame?: boolean
}

/** Decide whether a did-fail-load event should surface the page-error overlay.
 *  Only main-frame failures matter — a blocked tracker or dead embed fails in a
 *  subframe while the page itself is fine. Aborted loads (ERR_ABORTED) are not
 *  real failures either. Returns the description to show, or null to ignore. */
export function pageLoadErrorFrom(event: DidFailLoadEvent): string | null {
  if (event.errorCode === ERR_ABORTED) return null
  // isMainFrame is absent on some older event shapes; treat absence as main
  // frame so we don't regress to silently swallowing genuine top-level errors.
  if (event.isMainFrame === false) return null
  return event.errorDescription || t('panels:browser.loadError.fallback')
}

/** Chromium's errors for a proxy that refused or couldn't carry a connection:
 *  ERR_TUNNEL_CONNECTION_FAILED, ERR_SOCKS_CONNECTION_FAILED,
 *  ERR_SOCKS_CONNECTION_HOST_UNREACHABLE, ERR_PROXY_CONNECTION_FAILED. */
const ROUTE_FAILURES: ReadonlySet<number> = new Set([-111, -120, -121, -130])

/** In a remote workspace, whether a failed load is the route through the
 *  server failing (phase 23 REQ-017 AC2): then the panel names the server
 *  instead of Chromium's proxy wording. Chromium reports every failure the
 *  route answers with (no connection, no such host, a closed port on the
 *  server) as one of these. */
export function isRemoteRouteFailure(event: DidFailLoadEvent): boolean {
  return ROUTE_FAILURES.has(event.errorCode)
}

/** A failed load of a remote workspace's panel, as main reports it. */
export interface RemoteDidFailLoadEvent extends DidFailLoadEvent {
  /** Main found the server program lacks the browser route feature. */
  serverNeedsUpdate?: boolean
}

/** The load error a remote workspace's panel shows, or null to ignore the
 *  failure (as `pageLoadErrorFrom`). A server program without the route
 *  feature says the server needs an update (phase 23 REQ-020 AC4); any other
 *  route failure names the server (REQ-017 AC2); everything else keeps
 *  Chromium's own words. */
export function remoteLoadErrorFrom(event: RemoteDidFailLoadEvent, server: string): string | null {
  const description = pageLoadErrorFrom(event)
  if (description === null) return null
  if (event.serverNeedsUpdate) return t('workspace:runtime.errors.serverNeedsUpdate')
  if (isRemoteRouteFailure(event)) return t('panels:browser.loadError.remoteRoute', { server })
  return description
}
