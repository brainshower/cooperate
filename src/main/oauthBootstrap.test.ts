// Test Plan: phase-3b-pi-runtime §4.1
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'

const registerBunOAuthFlows = vi.hoisted(() => vi.fn())

vi.mock(import('@earendil-works/pi-ai/bun-oauth'), () => ({ registerBunOAuthFlows }))

describe('OAuth bootstrap', () => {
  beforeEach(() => {
    vi.resetModules()
    registerBunOAuthFlows.mockReset()
  })

  it('T-U-3b.1.20 registers bundled flows exactly once', async () => {
    const { registerOAuthFlows } = await import('./oauthBootstrap')
    registerOAuthFlows()
    registerOAuthFlows()
    expect(registerBunOAuthFlows).toHaveBeenCalledExactlyOnceWith()
  })

  it('T-U-3b.1.20 is called before auth and coding handlers can be registered', () => {
    const source = fs.readFileSync('src/main/index.ts', 'utf8')
    expect(source.indexOf('  registerOAuthFlows()')).toBeLessThan(source.indexOf('  registerCriticalHandlers()'))
    expect(source.indexOf('  registerOAuthFlows()')).toBeLessThan(source.indexOf('    registerDeferredHandlers()'))
  })
})
