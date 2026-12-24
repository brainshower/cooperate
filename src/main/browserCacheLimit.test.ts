// Phase 20 (CoOperate Rename), REQ-026. Test Plan: cooperate-rename
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { applyBrowserCacheLimit, BROWSER_CACHE_LIMIT_BYTES } from './browserCacheLimit'

describe('browser cache cap', () => {
  it('T-U-20.1.53 sets --disk-cache-size to 100 MB', () => {
    const appendSwitch = vi.fn()
    applyBrowserCacheLimit({ appendSwitch })
    expect(BROWSER_CACHE_LIMIT_BYTES).toBe(104_857_600)
    expect(appendSwitch).toHaveBeenCalledExactlyOnceWith('disk-cache-size', '104857600')
  })

  it('T-U-20.1.53 the main process applies it at module load, before app-ready, in every build', () => {
    const source = readFileSync(path.join(__dirname, 'index.ts'), 'utf8')
    const call = source.indexOf('applyBrowserCacheLimit(app.commandLine)')
    expect(call, 'index.ts calls applyBrowserCacheLimit(app.commandLine)').toBeGreaterThan(-1)
    // Top level (no indentation): not inside a build-, platform- or e2e-only block, nor a ready handler.
    expect(source.slice(source.lastIndexOf('\n', call) + 1, call)).toBe('')
    const ready = source.search(/app\.whenReady\(\)|app\.on\('ready'/)
    expect(ready === -1 || call < ready).toBe(true)
  })
})
