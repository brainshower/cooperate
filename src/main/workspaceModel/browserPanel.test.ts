// Room for a browser on this device (Always-On Server Phase B, REQ-025 AC1–AC3;
// Spec §7.5). Test Plan §4.6.2:
// always-on-server
//
// T-U-23.2.21: a browser panel's record says where it runs (the server unless it
// says otherwise, and the server's browser service answers `runsOn: 'server'`);
// a panel that belongs to one screen shows on the others as open there, never a
// copy; an agent's browser command means the server's browser unless it names one.

import { describe, expect, it } from 'vitest'
import { agentBrowserTarget, browserRunsOn, browserShownOn } from '../../shared/browserRunsOn'
import { createServedBrowsers } from '../browser/serverBrowser'
import { fakeServedPages } from '../browser/fakeServedPages'
import type { ProjectPanelRef } from '../../shared/types'

describe('T-U-23.2.21 where a browser panel runs', () => {
  it('a browser panel’s record says where it runs; absent is the server (AC1)', async () => {
    const plain: ProjectPanelRef = { type: 'browser', title: 'Docs' }
    expect(browserRunsOn(plain)).toBe('server')
    expect(browserRunsOn({ ...plain, runsOn: 'device', onlyOn: 'work-laptop' })).toBe('device')
    // The record keeps the field through the workspace file (JSON).
    expect(JSON.parse(JSON.stringify({ ...plain, runsOn: 'server' })).runsOn).toBe('server')
    // The server's browser service opens it there and says so.
    const browsers = createServedBrowsers(fakeServedPages())
    const screen = browsers.forScreen({ screenId: 's', folder: '/tmp/x' }, () => {}, () => true)
    await expect(screen.call('open', ['b1', { url: 'about:blank' }])).resolves.toMatchObject({ runsOn: 'server' })
  })

  it('a one-screen panel shows on other screens as open there, not a copy (AC2)', () => {
    const ref: ProjectPanelRef = { type: 'browser', title: 'Bank', runsOn: 'device', onlyOn: 'work-laptop' }
    expect(browserShownOn(ref, 'home-mac')).toStrictEqual({ kind: 'openOn', screen: 'work-laptop' })
    expect(browserShownOn(ref, 'work-laptop')).toStrictEqual({ kind: 'page' })
    expect(browserShownOn({ type: 'browser', title: 'Docs' }, 'home-mac')).toStrictEqual({ kind: 'page' })
  })

  it('an agent’s browser command carries which browser it means, the server’s by default (AC3)', () => {
    expect(agentBrowserTarget({})).toBe('server')
    expect(agentBrowserTarget(undefined)).toBe('server')
    expect(agentBrowserTarget({ browser: 'device' })).toBe('device')
    expect(agentBrowserTarget({ browser: 'somewhere-else' })).toBe('server')
  })
})
