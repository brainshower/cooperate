// @vitest-environment jsdom
// =============================================================================
// cateHost preload under a registry swap (Phase 20 REQ-010): the host API is
// exposed under the registry's extension global and the guest identity is read
// from the registry's panel parameter names. The wire contract itself is
// covered by extensionHost.test.tsx.
// =============================================================================
// Test Plans: cooperate-rename §4.1.10, extension-sources §4.7.6, panel-links §4.1

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { BRAND } from '../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(async () => ({ ok: true })),
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { invoke: electron.invoke, on: vi.fn(), removeListener: vi.fn(), sendSync: vi.fn(() => null), sendToHost: vi.fn() },
}))

async function loadPreload(search: string, swapped: boolean): Promise<void> {
  vi.resetModules()
  electron.exposeInMainWorld.mockClear()
  electron.invoke.mockClear()
  if (swapped) vi.doMock('../shared/brand', () => swappedBrandModule())
  window.history.pushState({}, '', `/${search}`)
  await import('./extensionHost')
}

afterEach(() => { vi.doUnmock('../shared/brand') })

describe('cateHost preload — registry names', () => {
  it('T-U-20.1.21 exposes the API as the configured global and reads the configured panel parameters', async () => {
    await loadPreload('?zzparamExt=ext-z&zzparamWs=ws%2Fz&zzparamPanel=panel-z&cooperateExt=old&cooperateWs=old&cooperatePanel=old', true)
    expect(electron.exposeInMainWorld).toHaveBeenCalledTimes(1)
    const [name, api] = electron.exposeInMainWorld.mock.calls[0] as unknown as [string, { version: () => Promise<unknown> }]
    expect(name).toBe(SWAPPED_PINNED.extensionGlobal)
    expect(electron.exposeInMainWorld.mock.calls.map(call => call[0])).not.toContain('cate')
    await api.version()
    expect(electron.invoke).toHaveBeenCalledWith('cate:invoke', expect.objectContaining({ extensionId: 'ext-z', workspaceId: 'ws/z', panelId: 'panel-z', method: 'cate.version' }))
  })

  it('T-U-20.1.21 under the swap, the old parameter names name no guest', async () => {
    await loadPreload('?cooperateExt=ext-1&cooperateWs=ws-1&cooperatePanel=panel-1', true)
    const api = electron.exposeInMainWorld.mock.calls[0][1] as unknown as { version: () => Promise<unknown> }
    await api.version()
    expect(electron.invoke).toHaveBeenCalledWith('cate:invoke', expect.objectContaining({ extensionId: '', workspaceId: '', panelId: '' }))
  })

  it('T-U-20.1.21 with the registry as shipped, the global and parameters are the registry values', async () => {
    const prefix = BRAND.pinned.extensionParamPrefix
    await loadPreload(`?${prefix}Ext=ext-1&${prefix}Ws=ws-1&${prefix}Panel=panel-1`, false)
    expect(electron.exposeInMainWorld.mock.calls[0][0]).toBe(BRAND.pinned.extensionGlobal)
    const api = electron.exposeInMainWorld.mock.calls[0][1] as unknown as { version: () => Promise<unknown> }
    await api.version()
    expect(electron.invoke).toHaveBeenCalledWith('cate:invoke', expect.objectContaining({ extensionId: 'ext-1', workspaceId: 'ws-1', panelId: 'panel-1' }))
  })

  it('T-U-20.1.21 the host API typings declare Window.<extensionGlobal>', () => {
    // A .d.ts can't read the registry: this keeps its declared global in step with it.
    const typings = fs.readFileSync(path.resolve('src/shared/extension-host-api.d.ts'), 'utf8')
    const declared = /interface Window \{\s*([A-Za-z_$][\w$]*): CateHost\b/.exec(typings)
    expect(declared?.[1]).toBe(BRAND.pinned.extensionGlobal)
  })
})

test('T-U-099 all four panel actions return the authenticated workspace response', async () => {
  await loadPreload('', false)
  const {actions} = electron.exposeInMainWorld.mock.calls[0][1] as import('../shared/extension-host-api').CateHost
  for (const [method, args, reply] of [
    ['call', {action:'rename',input:{name:'New'},item:'item-1',dryRun:true}, actions.call('rename',{name:'New'},{item:'item-1',dryRun:true})],
    ['call', {action:'undo',input:{change:'ch_1'}}, actions.undo('ch_1')],
    ['call', {action:'refresh'}, actions.refresh()],
    ['describeActions', undefined, actions.describe()],
  ] as const) {
    await expect(reply).resolves.toStrictEqual({ok:true})
    expect(electron.invoke).toHaveBeenCalledWith('cate:invoke', expect.objectContaining({method:'cate.extension.'+method,args}))
  }
})

// Panel Links (panel-links §4.1)
describe('cateHost preload — links.open', () => {
  const clicking = (isActive: boolean | undefined) => Object.defineProperty(navigator, 'userActivation', {
    configurable: true, value: isActive === undefined ? undefined : { isActive, hasBeenActive: isActive },
  })
  afterEach(() => { clicking(undefined) })
  async function links(): Promise<import('../shared/extension-host-api').CateHost['links']> {
    await loadPreload('', false)
    return (electron.exposeInMainWorld.mock.calls[0][1] as import('../shared/extension-host-api').CateHost).links
  }
  const linkCalls = () => (electron.invoke.mock.calls as unknown as Array<[string, { method: string; args: unknown }]>)
    .filter(([, payload]) => payload.method === 'cate.links.open').map(([, payload]) => payload.args)

  it('T-U-015 during the user\'s click it asks the host to open the link and hands back its answer', async () => {
    const api = await links()
    clicking(true)
    electron.invoke.mockImplementation(async () => ({ ok: true, panelId: 'browser-1' }) as never)
    await expect(api.open('https://acme.com')).resolves.toStrictEqual({ ok: true, panelId: 'browser-1' })
    electron.invoke.mockImplementation(async () => ({ ok: false, code: 'not-found' }) as never)
    await expect(api.open('docs/gone.md')).resolves.toStrictEqual({ ok: false, code: 'not-found' })
    expect(linkCalls()).toStrictEqual([{ href: 'https://acme.com' }, { href: 'docs/gone.md' }])
    electron.invoke.mockImplementation(async () => ({ ok: true }))
  })

  it('T-U-015 outside a click or key press it answers no-user-action and sends nothing', async () => {
    const api = await links()
    for (const state of [false, undefined]) {
      clicking(state)
      await expect(api.open('https://acme.com'), String(state)).resolves.toStrictEqual({ ok: false, code: 'no-user-action' })
    }
    expect(linkCalls()).toStrictEqual([])
  })

  it('T-U-015 a host refusal of another shape, or a failed call, still answers { ok: false, code }', async () => {
    const api = await links()
    clicking(true)
    electron.invoke.mockImplementation(async () => ({ error: 'not-enabled', method: 'cate.links.open' }) as never)
    await expect(api.open('https://acme.com')).resolves.toStrictEqual({ ok: false, code: 'not-opened', message: 'not-enabled' })
    electron.invoke.mockImplementation(async () => undefined as never)
    await expect(api.open('https://acme.com')).resolves.toStrictEqual({ ok: false, code: 'not-opened' })
    // The panel attached when it loaded, so the next call to the host is this one.
    electron.invoke.mockRejectedValueOnce(new Error('IPC closed'))
    await expect(api.open('https://acme.com')).resolves.toStrictEqual({ ok: false, code: 'not-opened' })
    electron.invoke.mockImplementation(async () => ({ ok: true }))
  })
})
