// The hidden window that holds the server app's hosted browser pages
// (servedPages.ts). A leaf module, so the app's window code can leave it out
// (closing every window for keep-running mode keeps it: its pages go on with
// nobody there, Always-On Server REQ-023 AC4) without loading the page code.

import type { BrowserWindow } from 'electron'

let host: BrowserWindow | null = null

export function setPageHostWindow(window: BrowserWindow | null): void {
  host = window
}

/** Whether `window` is the hidden page host (never one of the app's windows). */
export function isPageHostWindow(window: BrowserWindow): boolean {
  return host !== null && window === host
}
