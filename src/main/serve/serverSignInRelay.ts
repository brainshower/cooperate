// =============================================================================
// Finishing a joined server's sign-in from this computer's browser (Always-On
// Server REQ-012 AC3). The server starts the provider's sign-in and its page
// opens here. When the person finishes, the provider sends this browser back to
// a loopback address (e.g. http://localhost:53692/callback) that the sign-in on
// the server is listening on: on the server, not here. So, while a server's
// sign-in is open, this computer listens on that same loopback address, and
// hands the address the browser came back to to the server, as the answer to
// the sign-in's "paste the final address" prompt. The session is made and kept
// on the server only.
//
// A choice of sign-in method (ChatGPT asks "browser or device code") is
// answered with the browser sign-in, as a sign-in started here would be.
// =============================================================================

import http from 'http'
import type { OAuthFlowEvent } from '../../shared/types'
import { t } from '../../shared/i18n'
import log from '../logger'

export interface SignInRelayDeps {
  /** Answer a prompt of the server's sign-in (chatsServed `auth.answerPrompt`). */
  answer(promptId: string, value: string): Promise<unknown>
  /** How long a listener waits for the browser, in ms (tests shorten it). */
  waitMs?: number
}

interface OpenSignIn {
  server?: http.Server
  /** The server's "paste the final address" prompt, once it is asked. */
  promptId?: string
  /** The address the browser came back to, if it came before the prompt. */
  arrived?: string
  timer?: ReturnType<typeof setTimeout>
}

/** The loopback port and path the provider sends the browser back to, or null. */
export function loopbackCallback(authUrl: string): { port: number; path: string } | null {
  let redirect: URL
  try {
    const target = new URL(authUrl).searchParams.get('redirect_uri')
    if (!target) return null
    redirect = new URL(target)
  } catch { return null }
  if (redirect.protocol !== 'http:') return null
  if (!['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)) return null
  const port = Number(redirect.port)
  if (!Number.isInteger(port) || port <= 0) return null
  return { port, path: redirect.pathname || '/' }
}

function donePage(): string {
  const title = t('main:serve.signInRelay.title')
  const body = t('main:serve.signInRelay.body')
  const esc = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head>`
    + `<body style="font-family: -apple-system, system-ui, sans-serif; padding: 48px; text-align: center">`
    + `<h1 style="font-size: 20px; font-weight: 600">${esc(title)}</h1><p>${esc(body)}</p></body></html>`
}

export function createSignInRelay(deps: SignInRelayDeps) {
  const open = new Map<string, OpenSignIn>()
  const waitMs = deps.waitMs ?? 15 * 60_000

  const close = (providerId: string): void => {
    const entry = open.get(providerId)
    if (!entry) return
    open.delete(providerId)
    if (entry.timer) clearTimeout(entry.timer)
    entry.server?.close()
    entry.server?.closeAllConnections?.()
  }

  const handOver = (providerId: string, entry: OpenSignIn): void => {
    if (!entry.promptId || !entry.arrived) return
    const { promptId, arrived } = entry
    close(providerId)
    deps.answer(promptId, arrived).catch(error => log.warn('[sign-in relay] the server did not take the sign-in for %s: %O', providerId, error))
  }

  const listen = (providerId: string, entry: OpenSignIn, port: number, path: string): void => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://localhost:${port}`)
      if (url.pathname !== path) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }).end(donePage())
      entry.arrived = url.toString()
      handOver(providerId, entry)
    })
    server.on('error', error => {
      // The port is busy here (this computer's own sign-in, say): the page can't
      // come back by itself, and the server's sign-in waits as it would anyway.
      log.warn('[sign-in relay] could not listen on localhost:%d for %s: %O', port, providerId, error)
      if (open.get(providerId) === entry) close(providerId)
    })
    server.listen(port, '127.0.0.1')
    entry.server = server
    entry.timer = setTimeout(() => { if (open.get(providerId) === entry) close(providerId) }, waitMs)
    entry.timer.unref?.()
  }

  return {
    /** A flow event of the server's sign-in for `providerId`, as it reaches this computer. */
    onFlowEvent(providerId: string, flow: OAuthFlowEvent | undefined): void {
      if (!flow || typeof providerId !== 'string') return
      if (flow.type === 'select') {
        const browser = flow.options.find(option => /browser/i.test(option.id))
        if (browser) deps.answer(flow.promptId, browser.id).catch(error => log.warn('[sign-in relay] could not choose the browser sign-in for %s: %O', providerId, error))
        return
      }
      if (flow.type === 'auth') {
        close(providerId)
        const callback = loopbackCallback(flow.url)
        if (!callback) return
        const entry: OpenSignIn = {}
        open.set(providerId, entry)
        listen(providerId, entry, callback.port, callback.path)
        return
      }
      if (flow.type === 'done' || flow.type === 'error') {
        close(providerId)
        return
      }
      if (flow.type === 'manualCode') {
        const entry = open.get(providerId)
        if (!entry) return
        entry.promptId = flow.promptId
        handOver(providerId, entry)
      }
    },
    /** Stop listening for every open sign-in (tests). */
    closeAll(): void {
      for (const providerId of [...open.keys()]) close(providerId)
    },
  }
}
