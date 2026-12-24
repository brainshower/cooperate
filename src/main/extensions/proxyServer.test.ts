// =============================================================================
// proxyServer.getProxyUrlFor — the panel URL names its guest with the registry's
// parameter names (Phase 20 REQ-010), the same names the cateHost preload reads.
// =============================================================================
// Test Plan: cooperate-rename §4.1.10

import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from '../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'

const EXT_ID = 'cate.frontendkit'

vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    isKnown: (id: string) => id === EXT_ID,
    isEnabled: () => true,
    getManifest: () => ({ id: EXT_ID, name: 'Frontend Kit', frontend: 'index.html', panels: [{ id: 'main', label: 'Frontend Kit' }] }),
    ensureProvisioned: async () => '/tmp/does-not-matter',
  },
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: {} }))
vi.mock('./installedExtensions', () => ({ installedExtensions: () => ({ installed: () => undefined }) }))
vi.mock('./serverTunnel', () => ({ openTunnelDuplex: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/ws/root' }) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ id: 'local', file: {} }) } }))

type ProxyServer = typeof import('./proxyServer')

async function load(swapped: boolean): Promise<ProxyServer> {
  vi.resetModules()
  if (swapped) vi.doMock('../../shared/brand', () => swappedBrandModule())
  return import('./proxyServer')
}

afterEach(() => { vi.doUnmock('../../shared/brand') })

async function panelUrl(proxy: ProxyServer): Promise<URL> {
  const resolved = await proxy.getProxyUrlFor({ extensionId: EXT_ID, workspaceId: 'ws/1 a', panelId: 'main' })
  if (!resolved || !('url' in resolved)) throw new Error(`no url: ${JSON.stringify(resolved)}`)
  return new URL(resolved.url)
}

describe('getProxyUrlFor — panel parameters', () => {
  it('T-U-20.1.22 the panel URL carries the configured parameter names', async () => {
    const url = await panelUrl(await load(true))
    const p = SWAPPED_PINNED.extensionParamPrefix
    expect([...url.searchParams.keys()]).toStrictEqual([`${p}Ext`, `${p}Ws`, `${p}Panel`])
    expect(url.searchParams.get(`${p}Ext`)).toBe(EXT_ID)
    expect(url.searchParams.get(`${p}Ws`)).toBe('ws/1 a')
    expect(url.searchParams.get(`${p}Panel`)).toBe('main')
    expect(url.search).not.toMatch(/cate(Ext|Ws|Panel)=/)
  })

  it('T-U-20.1.22 with the registry as shipped, the URL uses its prefix and encodes each value', async () => {
    const url = await panelUrl(await load(false))
    const p = BRAND.pinned.extensionParamPrefix
    expect(url.search).toBe(`?${p}Ext=${encodeURIComponent(EXT_ID)}&${p}Ws=${encodeURIComponent('ws/1 a')}&${p}Panel=main`)
  })
})
