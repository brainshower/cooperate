// =============================================================================
// pageLoadWait — wait, within a limit, for a browser page to stop loading, so
// `browser_search` and `browser_read` read a finished page instead of answering
// `page-loading` (review 2026-12-16, part 2).
// =============================================================================

/** What a page's contents offer for the wait: Electron's `WebContents` has it. */
export interface LoadingContents {
  isLoading(): boolean
  isDestroyed(): boolean
  on(event: 'did-stop-loading', listener: () => void): unknown
  removeListener(event: 'did-stop-loading', listener: () => void): unknown
}

export interface PageLoadWait { loaded: boolean; waitedMs: number }

/** Resolves when the page stops loading, or after `waitMs` with `loaded: false`. A page closed
 *  while waiting is not loaded. Polls as well as listening: a stop can come between checks. */
export function waitForPageLoad(contents: LoadingContents, waitMs: number, now: () => number = () => performance.now()): Promise<PageLoadWait> {
  const started = now()
  if (contents.isDestroyed()) return Promise.resolve({ loaded: false, waitedMs: 0 })
  if (!contents.isLoading()) return Promise.resolve({ loaded: true, waitedMs: 0 })
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearInterval(poll)
      contents.removeListener('did-stop-loading', check)
      const gone = contents.isDestroyed()
      resolve({ loaded: !gone && !contents.isLoading(), waitedMs: Math.max(0, Math.round(now() - started)) })
    }
    const check = () => { if (contents.isDestroyed() || !contents.isLoading()) finish() }
    const timer = setTimeout(finish, Math.max(0, waitMs))
    const poll = setInterval(check, 200)
    contents.on('did-stop-loading', check)
  })
}
