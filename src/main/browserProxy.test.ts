// Remote Connection — the browser route's proxy — Phase: 23, sub-phase 1 (REQ-015, REQ-017)
// Test Plan: remote-connection §4.6.1

import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const sessions = new Map<string, { setProxy: ReturnType<typeof vi.fn> }>()
  return {
    sessions,
    session(partition: string) {
      let s = sessions.get(partition)
      if (!s) { s = { setProxy: vi.fn(async () => undefined) }; sessions.set(partition, s) }
      return s
    },
  }
})

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  session: { fromPartition: (partition: string) => h.session(partition) },
}))
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('./ipc/browserControl', () => ({ watchDownloadsForSession: vi.fn() }))

import { browserRouteProxyConfig, configureBrowserProxy, configureBrowserRoute } from './browserProxy'
import { BROWSER_PARTITION, remotePartitionFor } from '../shared/browserPartition'

describe('browserProxy: the route of a remote workspace (phase 23 REQ-015, REQ-017)', () => {
  beforeEach(() => h.sessions.clear())

  it('T-U-23.1.32 sends every request through the route, the server\'s localhost included, with no direct bypass', async () => {
    const config = browserRouteProxyConfig(41234)
    expect(config).toStrictEqual({ mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:41234', proxyBypassRules: '<-loopback>' })
    // One proxy, no DIRECT fallback in the rules, and nothing bypassed: `<-loopback>`
    // removes Chromium's implicit loopback bypass rather than adding one.
    expect(config.proxyRules).not.toMatch(/direct/i)
    expect(config.proxyRules!.split(/[;,]/)).toHaveLength(1)
    expect(config.proxyBypassRules).not.toMatch(/<local>|localhost|127\.0\.0\.1/)
    // SOCKS5, so names are sent to the server to resolve (not socks4/socks4a).
    expect(config.proxyRules!.startsWith('socks5://')).toBe(true)

    const store = remotePartitionFor('server:matt@nas.local:22')
    await configureBrowserRoute(store, 41234)
    expect(h.session(store).setProxy).toHaveBeenCalledWith(config)
  })

  it('T-U-23.1.32 a request to change a server\'s store proxy (even to direct) leaves the route; local stores still follow it', async () => {
    const store = remotePartitionFor('server:matt@nas.local:22', 'research')
    await configureBrowserProxy(store, undefined)
    await configureBrowserProxy(store, 'http://elsewhere:8080')
    expect(h.sessions.get(store)?.setProxy ?? vi.fn()).not.toHaveBeenCalled()

    // Local workspaces: as before (INV-02).
    await configureBrowserProxy(BROWSER_PARTITION, undefined)
    expect(h.session(BROWSER_PARTITION).setProxy).toHaveBeenCalledWith({ mode: 'direct' })
  })
})
