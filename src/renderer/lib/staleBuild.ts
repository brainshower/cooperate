// A window that was open across a rebuild still asks for the old code-split
// files, which the build deleted. The browser caches that failed import, so
// re-mounting the panel fails the same way; only a window reload fetches the
// new files.

const STALE_BUILD_MESSAGES = [
  'Failed to fetch dynamically imported module', // Chromium
  'error loading dynamically imported module', // Firefox
  'Importing a module script failed', // Safari
  'Unable to preload CSS', // Vite's CSS preload
]

export function isStaleBuildError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return STALE_BUILD_MESSAGES.some((text) => message.includes(text))
}

export function reloadWindow(): void {
  window.location.reload()
}
