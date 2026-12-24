// =============================================================================
// Browser cache cap (Requirements REQ-026). Chromium's --disk-cache-size caps
// the HTTP cache of every session: the app UI's default session and each
// persistent partition (shared, research, proxy, every extension). Measured on
// 2026-11-18 (ASSUMPTION-03): with a 10 MB cap, 40 MB loaded into each of the
// default, browser-shared, browser-research and an extension partition left
// each at 8–9 MB on disk; without it each held 40 MB. Chromium evicts old
// entries when a cache is full, so pages still load.
// Must be set before app-ready (command-line switches are read at startup).
// =============================================================================

export const BROWSER_CACHE_LIMIT_BYTES = 100 * 1024 * 1024

export function applyBrowserCacheLimit(commandLine: Pick<Electron.CommandLine, 'appendSwitch'>): void {
  commandLine.appendSwitch('disk-cache-size', String(BROWSER_CACHE_LIMIT_BYTES))
}
