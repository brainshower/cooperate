// =============================================================================
// browserProxy — HTTP/HTTPS/SOCKS5/PAC proxy for Browser panels
// (issue #241)
//
// Browser panels using the proxy configured in Cate settings share a
// proxy-derived persistent session (see BrowserPanel.tsx `partitionFor`). This
// module applies the proxy to that session and answers Chromium's proxy auth
// challenge for credentialed proxies (`user:pass@host`), since the credentials
// cannot be carried in the proxy rules string itself.
// =============================================================================

import { app, session, type Session } from 'electron'
import log from './logger'
import { watchDownloadsForSession } from './ipc/browserControl'
import { isRemoteBrowserPartition } from '../shared/browserPartition'

interface ProxyCredentials {
  username: string
  password: string
}

// Credentials are keyed by Session identity (not partition string): the `login`
// event hands us the guest's webContents, from which we recover the same Session
// instance `session.fromPartition` returned. A WeakMap lets dead sessions GC.
const proxyCredentials = new WeakMap<Session, ProxyCredentials>()

const PAC_PREFIX = 'pac://'

/** Configure proxy settings for an Electron session partition. Idempotent —
 *  safe to call again when the panel's proxy changes. */
export async function configureBrowserProxy(partition: string, proxyUrl?: string): Promise<void> {
  // A remote server's store keeps its route: neither the proxy setting nor a
  // renderer request may change it, least of all to direct (INV-03, INV-04).
  if (isRemoteBrowserPartition(partition)) return
  const ses = session.fromPartition(partition)
  // Browser panels call this before mounting their <webview>, which makes it the
  // one place guaranteed to see each browser session — so it is where the
  // download observer that backs `cate browser downloads` is attached.
  // Attaching later (on first query) would miss the download that prompted it.
  watchDownloadsForSession(ses)

  const trimmed = proxyUrl?.trim()
  if (!trimmed) {
    proxyCredentials.delete(ses)
    await ses.setProxy({ mode: 'direct' })
    return
  }

  if (trimmed.startsWith(PAC_PREFIX)) {
    // pac://file:///path/to/proxy.pac → pacScript expects the URL after `pac://`
    proxyCredentials.delete(ses)
    await ses.setProxy({ mode: 'pac_script', pacScript: trimmed.slice(PAC_PREFIX.length) })
    return
  }

  // Split an optional `;bypass=host1,host2` suffix off the server spec.
  const [serverPart, bypassPart] = trimmed.split(';bypass=')
  const bypassRules = bypassPart
    ? bypassPart.split(',').map((r) => r.trim()).filter(Boolean).join(',')
    : undefined

  // Extract and strip any `user:pass@` credentials — Chromium's proxyRules
  // string cannot carry them; they are supplied via the `login` event instead.
  const { rules, credentials } = parseProxyServer(serverPart)
  if (credentials) proxyCredentials.set(ses, credentials)
  else proxyCredentials.delete(ses)

  await ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: rules,
    proxyBypassRules: bypassRules,
  })
}

/** The proxy of a remote server's store (phase 23 REQ-015, REQ-017): every
 *  request goes to the route listening on this computer's `127.0.0.1:port`,
 *  which carries it to the server. SOCKS5, so host names resolve on the server
 *  (ASSUMPTION-02). No direct bypass at all: Chromium bypasses loopback names by
 *  default, and `<-loopback>` takes that away, so `localhost` is the server's. */
export function browserRouteProxyConfig(port: number): Electron.ProxyConfig {
  return { mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' }
}

/** Point a remote server's store at its route. Main only. */
export async function configureBrowserRoute(partition: string, port: number): Promise<void> {
  const ses = session.fromPartition(partition)
  watchDownloadsForSession(ses)
  proxyCredentials.delete(ses)
  await ses.setProxy(browserRouteProxyConfig(port))
}

/** Parse a proxy server spec, returning the credential-free rules string for
 *  Electron and any embedded credentials. Falls back to the raw input when the
 *  spec can't be parsed as a URL (e.g. bare `host:port`). */
function parseProxyServer(server: string): { rules: string; credentials: ProxyCredentials | null } {
  const spec = server.trim()
  try {
    const u = new URL(spec)
    const credentials = u.username
      ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }
      : null
    // protocol includes the trailing ':'; host includes the port when present.
    const rules = `${u.protocol}//${u.host}`
    return { rules, credentials }
  } catch {
    return { rules: spec, credentials: null }
  }
}

/** Install the single app-wide proxy auth handler. Answers Chromium's auth
 *  challenge for proxies configured with embedded credentials. Call once at
 *  startup. */
export function installProxyAuthHandler(): void {
  app.on('login', (event, webContents, _details, authInfo, callback) => {
    if (!authInfo.isProxy) return // let normal site auth fall through to default
    const creds = webContents ? proxyCredentials.get(webContents.session) : undefined
    if (!creds) return
    event.preventDefault()
    log.info('[browserProxy] Supplying proxy credentials for %s:%d', authInfo.host, authInfo.port)
    callback(creds.username, creds.password)
  })
}
