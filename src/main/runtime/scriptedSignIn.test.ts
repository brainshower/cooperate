// Remote Works Like Local — the made-up server's reach: a slow reach ("Checking") and a
// Local Network block — Phase 23, sub-phase 4 (REQ-029 AC1, AC2)
// Test Plan: none — the E2E hook that lets the Design Gaps register's C-42 states be reached; not a plan row.

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/', getPath: () => '/' } }))

import { scriptedSignInEffects, setSignInScript } from './scriptedSignIn'

const effects = () => scriptedSignInEffects({ target: { host: 'studio.local', user: 'sam' }, record: undefined, save: async () => 'rec' })

afterEach(() => setSignInScript(null))

describe('the scripted reach', () => {
  it('reachMs holds the host-key scan and the probe that long, then answers', async () => {
    setSignInScript({ reachMs: 150 })
    let started = Date.now()
    await expect(effects().scanHostKey()).resolves.toMatchObject({ ok: true })
    expect(Date.now() - started).toBeGreaterThanOrEqual(140)
    started = Date.now()
    await expect(effects().probe('own')).resolves.toMatchObject({ ok: false })
    expect(Date.now() - started).toBeGreaterThanOrEqual(140)
  })

  it('with no reachMs it answers at once', async () => {
    setSignInScript({})
    const timer = vi.spyOn(globalThis, 'setTimeout')
    await expect(effects().scanHostKey()).resolves.toMatchObject({ ok: true })
    expect(timer).not.toHaveBeenCalled()
  })

  it('network-blocked fails as macOS blocking the local network, with its block', async () => {
    setSignInScript({ reach: 'network-blocked' })
    const block = { kind: 'local-network-blocked', platform: 'darwin' }
    await expect(effects().scanHostKey()).resolves.toStrictEqual({ ok: false, failure: 'failed', kind: 'network-blocked', networkBlock: block })
    await expect(effects().probe('computer-key')).resolves.toStrictEqual({ ok: false, failure: 'failed', kind: 'network-blocked', networkBlock: block })
  })
})
