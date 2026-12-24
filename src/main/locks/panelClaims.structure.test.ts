// Test Plan: phase-5-multi-agent-research §4.1
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('T-U-5.1.05 panel claim lock application', () => {
  it('keeps lock ownership in the common store and projection cleanup in a subscriber', () => {
    const source = readFileSync(new URL('../extensions/extensionHostReverse.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/\bpanelClaims\b/)
    expect(source).toContain('getWorkspaceLockStore(workspaceId)')
    expect(source).toContain('store.acquire(`panel:${panelId}`')
    expect(source).toContain('store.subscribe(')
    expect(source).toContain('projection.clearOwner()')
    expect(source).toContain('releaseSessionLocks(sessionKey)')
  })
})
