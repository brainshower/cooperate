import type { WebContents } from 'electron'
import { journalBrowserHost } from '../journal/browserHost'

// Chromium: timed out, connection timed out/reset/closed, network changed, offline.
const transient = new Set([-7, -118, -101, -100, -21, -106])
const delays = [2000, 5000]
const owners = new WeakMap<WebContents, { cancel(): void; pending(): number | undefined }>()

export function cancelRestore(contents: WebContents): void { owners.get(contents)?.cancel() }
export function pendingRetry(contents: WebContents): number | undefined { return owners.get(contents)?.pending() }

type Outcome = { host: string; code: 'attempt' | 'recovered' | 'exhausted'; attempt: number }

/** Arm just before the saved GET. A guest can pass between native and served
 * presentations, so its retry budget and lifetime belong to the WebContents. */
export function armRestore(contents: WebContents, url: string, record: (data: Outcome) => void): void {
  if (owners.has(contents) || !/^https?:\/\//i.test(url)) return
  const host = journalBrowserHost(url)
  let current = url
  let attempt = 0
  let expectingStart = true
  let timer: ReturnType<typeof setTimeout> | undefined

  function cancel() {
    clearTimeout(timer)
    owners.delete(contents)
    contents.removeListener('did-start-navigation', start)
    contents.removeListener('did-redirect-navigation', redirect)
    contents.removeListener('did-fail-load', fail)
    contents.removeListener('did-navigate', success)
    contents.removeListener('destroyed', cancel)
    contents.removeListener('render-process-gone', cancel)
  }
  function start(_event: unknown, target: string, _sameDocument: boolean, mainFrame: boolean) {
    if (!mainFrame) return
    if (!expectingStart) return cancel()
    current = target
    expectingStart = false
  }
  function redirect(_event: unknown, target: string, _sameDocument: boolean, mainFrame: boolean) {
    if (mainFrame) current = target
  }
  function success() {
    if (attempt) record({ host, code: 'recovered', attempt })
    cancel()
  }
  function fail(_event: unknown, code: number, _description: string, target: string, mainFrame: boolean) {
    if (!mainFrame || timer || target !== current) return
    if (!transient.has(code) || attempt >= delays.length) {
      if (attempt) record({ host, code: 'exhausted', attempt })
      cancel()
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      if (contents.isDestroyed()) return cancel()
      expectingStart = true
      record({ host, code: 'attempt', attempt: ++attempt })
      contents.reload()
    }, delays[attempt])
  }
  owners.set(contents, { cancel, pending: () => timer ? attempt + 1 : undefined })
  contents.on('did-start-navigation', start)
  contents.on('did-redirect-navigation', redirect)
  // Classify before either presentation forwards the failure to its screens.
  contents.prependListener('did-fail-load', fail)
  contents.on('did-navigate', success)
  contents.on('destroyed', cancel)
  contents.on('render-process-gone', cancel)
}
