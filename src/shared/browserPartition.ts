// =============================================================================
// Browser partition resolution — which Electron session partition a browser
// panel runs in.
//
// Extracted from BrowserPanel.tsx so the resolution rules are unit-testable
// on their own, without mounting a panel. In `shared/` rather than the renderer
// because main needs the jar names too — clearing the research jar (REQ-030)
// has to name the same partition the renderer opened it with, and two
// hand-copied strings are exactly the drift REQ-026 is about.
//
// Two axes compose here, and they can disagree:
//   - the cookie jar (REQ-026/REQ-027): authenticated vs research
//   - a configured proxy (issue #241), which needs a session of its own
// Where they conflict the proxy wins (REQ-029) — a proxied panel cannot share
// either jar's session without dragging every other panel through the proxy.
// The panel says which it landed in; see `browserPartitionKind`.
// =============================================================================

import type { BrowserJar } from './types'

// Single shared persistent session for all browser panels (issue #220 bug 2).
// Previously the partition was keyed to the runtime panelId
// (`persist:browser-${panelId}`), but panelId is regenerated as a fresh UUID on
// every session restore, so each restart pointed at a brand-new empty cookie
// jar and logins were lost (with an orphaned partition leaking on disk per
// restart). A single stable partition keeps cookies/logins across restarts and
// panel re-creation. Trade-off: all browser panels share one cookie store.
//
// This is the *authenticated* jar, and its name is unchanged from before the
// two-jar split so existing logins survive the upgrade (REQ-026).
export const BROWSER_PARTITION = 'persist:browser-shared'

// The research jar (REQ-026). A second stable, persistent partition holding no
// curated logins — the default for agent-opened panels. Persistent, not cleared
// on quit: isolation is what provides the benefit, and clearing breaks sites
// that soft-gate on a cookie. Cleared only on demand from Browser settings
// (REQ-030). Like the constant above, the name is fixed and never derived from
// a panelId.
export const RESEARCH_PARTITION = 'persist:browser-research'

/** The jar a panel with no recorded jar runs in. Panels persisted before
 *  `browserJar` existed were all using `persist:browser-shared`, so reading
 *  them as authenticated is what they were actually doing. */
export const DEFAULT_BROWSER_JAR: BrowserJar = 'authenticated'

// Per-panel proxy support (issue #241). A panel with a proxy configured can't
// share the global `persist:browser-shared` session (setting a proxy there would
// affect every browser panel), so it gets its own persistent partition. The key
// is derived from the *proxy URL* — which is persisted in PanelState — rather
// than the ephemeral panelId, so the session is stable across restarts (no
// orphaned partitions, no lost cookies; this is the #220 regression the naive
// `persist:browser-${panelId}` approach would reintroduce). Trade-off: two
// panels configured with the same proxy share a cookie jar, which matches
// "same environment" semantics.
export function stableHash(input: string): string {
  // FNV-1a 32-bit — small, dependency-free, good enough to key a partition name.
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/** The Electron session partition a browser panel should use, given its proxy
 *  and its jar. Proxy wins over the jar split (REQ-029). */
export function partitionFor(proxyUrl?: string, jar?: BrowserJar): string {
  const trimmed = proxyUrl?.trim()
  if (trimmed) return `persist:browser-proxy-${stableHash(trimmed)}`
  return (jar ?? DEFAULT_BROWSER_JAR) === 'research' ? RESEARCH_PARTITION : BROWSER_PARTITION
}

// A remote workspace's stores (phase 23 REQ-016). Each server (the same user,
// host and port, whatever the folder: `runtimeServerKey`) has its own
// signed-in and research store on this computer, so its sign-ins never mix
// with local workspaces' or another server's. Main picks these, never the
// renderer (INV-04), and their proxy is always the server's route (INV-03).
export const REMOTE_PARTITION_PREFIX = 'persist:browser-remote-'
const REMOTE_RESEARCH_PREFIX = `${REMOTE_PARTITION_PREFIX}research-`

/** The store of a remote server (`serverKey` from `runtimeServerKey`) for a
 *  jar. Two FNV hashes of the key make the name stable across restarts while
 *  keeping two servers' names from colliding in practice. */
export function remotePartitionFor(serverKey: string, jar?: BrowserJar): string {
  const id = `${stableHash(serverKey)}${stableHash(`server\0${serverKey}`)}`
  return (jar ?? DEFAULT_BROWSER_JAR) === 'research' ? `${REMOTE_RESEARCH_PREFIX}${id}` : `${REMOTE_PARTITION_PREFIX}${id}`
}

/** A remote server's store: only main may open or configure it. */
export function isRemoteBrowserPartition(partition: string): boolean {
  return partition.startsWith(REMOTE_PARTITION_PREFIX)
}

/** What the panel chrome tells the user about its session (REQ-028, REQ-029).
 *  `proxy` is its own answer rather than a jar because the proxy overrode the
 *  jar — reporting a jar the panel is not in would be a lie. */
export function browserPartitionKind(
  proxyUrl?: string,
  jar?: BrowserJar,
): BrowserJar | 'proxy' {
  if (proxyUrl?.trim()) return 'proxy'
  return jar ?? DEFAULT_BROWSER_JAR
}

/** What a clear-research-session run actually removed (REQ-030). Reported back
 *  to the user rather than a bare "done": the action is destructive and its
 *  whole point is that it did NOT touch the authenticated jar. */
export interface BrowserResearchClearReport {
  /** The partition cleared. Always the research jar. */
  partition: string
  /** Cookies present in the research jar immediately before clearing. */
  cookies: number
  /** Storage classes handed to clearStorageData, and the cache. Listed from
   *  the same constant the clear uses, so the report cannot claim more than
   *  was asked for. */
  cleared: string[]
}

/** Storage classes wiped from the research jar. Cache is cleared separately by
 *  clearCache and is named here so the report covers it. */
export const RESEARCH_CLEAR_STORAGES = [
  'cookies',
  'filesystem',
  'indexdb',
  'localstorage',
  'shadercache',
  'websql',
  'serviceworkers',
  'cachestorage',
] as const
