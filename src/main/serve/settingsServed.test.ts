// The server's settings through the served screens (Always-On Server Phase B,
// REQ-026 AC1, AC2, AC4; Build Spec C-18, §H.5 Option A Q-28). Test Plan §4.7.1:
// always-on-server
//
// T-I-23.2.25: each screen's services (createScreenServices) with the REAL control
// and a settings store standing in for settings.json: an S change from a screen is
// saved on the server and still there (and used) after the screen leaves; a D or
// D-override key is refused and nothing is saved; any screen may change S settings,
// in control or not; every screen hears of a change; what a screen reads holds no
// D values.
// T-I-23.2.26 (AC4): custom shortcuts are kept per platform: a screen of another
// platform reads and writes its platform's, never the server's own.

import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types'
import { createWorkspaceControl } from '../workspaceModel/control'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { SERVE_SETTINGS_EVENT, type ServedSettings } from './settingsServed'
import type { ServeEvent } from '../runtime/types'

const FOLDER = '/tmp/settings-served-folder'

function harness(serverPlatform = 'darwin') {
  let settings: AppSettings = { ...DEFAULT_SETTINGS, disableGpuRasterization: true }
  const byPlatform: Record<string, AppSettings['customShortcuts']> = {}
  const listeners = new Set<() => void>()
  const saved = vi.fn()
  const served: ServedSettings = {
    all: () => settings,
    async set(key, value) {
      if (key === 'agentSleepMinutes' && (typeof value !== 'number' || value < 0)) return false
      settings = { ...settings, [key]: value }
      saved(key, value)
      for (const listener of listeners) listener()
      return true
    },
    platform: serverPlatform,
    shortcutsFor: platform => byPlatform[platform] ?? {},
    saveShortcutsFor: (platform, shortcuts) => { byPlatform[platform] = shortcuts; for (const listener of listeners) listener() },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  const control = createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' })
  const deps = {
    chats: { callerForPanel: () => undefined },
    control,
    settings: served,
    workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
  } as unknown as ServedDeps
  let slot = 0
  const join = (screenId: string) => {
    const services = createScreenServices({ screenId, slot: ++slot, name: screenId, kind: 'computer', folder: FOLDER }, deps)
    const events: ServeEvent[] = []
    void services.subscribe(event => events.push(event))
    return { services, events }
  }
  return { join, saved, control, current: () => settings, byPlatform }
}

type Answer = { ok: boolean; value?: unknown; error?: { code?: string } }

describe('T-I-23.2.25 the server\'s settings through the served screens', () => {
  it('an S change from a screen is saved on the server and used there after the screen leaves (AC1)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const model = { provider: 'anthropic', model: 'claude-test' }
    const answer = await laptop.services.call('settings', 'set', ['agentDefaultModel', model, 'darwin']) as Answer
    expect(answer.ok).toBe(true)
    expect(h.saved).toHaveBeenCalledWith('agentDefaultModel', model)
    laptop.services.release()
    // Nobody joined: the server's own settings carry it (what its agent reads).
    expect(h.current().agentDefaultModel).toStrictEqual(model)
    // A screen joining later reads it.
    const later = h.join('desk')
    const read = await later.services.call('settings', 'get', ['darwin']) as Answer
    expect((read.value as Partial<AppSettings>).agentDefaultModel).toStrictEqual(model)
  })

  it('a D setting is never read from the server or changed there; a D-override is changed only at the server (AC2, AC3)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const read = await laptop.services.call('settings', 'get', ['darwin']) as Answer
    const values = read.value as Record<string, unknown>
    expect(values).not.toHaveProperty('disableGpuRasterization')
    expect(values).not.toHaveProperty('acceptConnections')
    expect(values).not.toHaveProperty('voiceInputDeviceId')
    expect(values).toHaveProperty('activeThemeId')
    for (const [key, value] of [['disableGpuRasterization', false], ['acceptConnections', false], ['activeThemeId', 'cooperate-light'], ['nope', 1]] as const) {
      const answer = await laptop.services.call('settings', 'set', [key, value, 'darwin']) as Answer
      expect([key, answer.ok, answer.error?.code]).toStrictEqual([key, false, 'not-server-side'])
    }
    expect(h.saved).not.toHaveBeenCalled()
    expect(h.current().acceptConnections).toBe(true)
  })

  it('a value the server refuses is refused to the screen, and nothing changes', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const answer = await laptop.services.call('settings', 'set', ['agentSleepMinutes', -3, 'darwin']) as Answer
    expect(answer.ok).toBe(false)
    expect(answer.error?.code).toBe('bad-args')
    expect(h.current().agentSleepMinutes).toBe(DEFAULT_SETTINGS.agentSleepMinutes)
  })

  it('any screen may change S settings, in control or not (Q-28), and every screen hears of it', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const desk = h.join('desk')
    // The newer screen holds control; the laptop watches.
    expect(h.control.holder(FOLDER)).toBe('desk')
    const answer = await laptop.services.call('settings', 'set', ['browserHomepage', 'https://example.test/', 'darwin']) as Answer
    expect(answer.ok).toBe(true)
    expect(h.current().browserHomepage).toBe('https://example.test/')
    for (const screen of [laptop, desk]) expect(screen.events.some(e => e.channel === SERVE_SETTINGS_EVENT)).toBe(true)
    // A screen that left hears nothing more.
    desk.services.release()
    const before = desk.events.length
    await laptop.services.call('settings', 'set', ['browserHomepage', 'https://other.test/', 'darwin'])
    expect(desk.events).toHaveLength(before)
  })

})

describe('T-I-23.2.25 the server\'s settings.json from a screen (Q-25; GAP-B5, GAP-B6)', () => {
  it('reads the server\'s settings.json as text, through the service (no file path is handed out)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const answer = await laptop.services.call('settings', 'read', []) as Answer
    expect(answer.ok).toBe(true)
    expect(JSON.parse(answer.value as string)).toStrictEqual(h.current())
    // The old route, a path on the server for a panel, is gone.
    expect((await laptop.services.call('settings', 'path', []) as Answer).ok).toBe(false)
  })

  it('a save applies the S keys that changed and leaves D and D-override keys as the server has them, saying which and why', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const edited = { ...h.current(), browserHomepage: 'https://edited.test/', acceptConnections: false, disableGpuRasterization: false, activeThemeId: 'cooperate-dark', enabledExtensions: ['x'], notASetting: 1 }
    const answer = await laptop.services.call('settings', 'write', [JSON.stringify(edited)]) as Answer
    expect(answer.ok).toBe(true)
    expect(answer.value).toStrictEqual({
      applied: ['browserHomepage'],
      notApplied: [
        { key: 'acceptConnections', reason: 'server-only' },
        { key: 'activeThemeId', reason: 'server-only' },
        { key: 'disableGpuRasterization', reason: 'server-only' },
        { key: 'enabledExtensions', reason: 'not-served' },
        { key: 'notASetting', reason: 'unknown' },
      ],
    })
    // The server switch and the other D keys stay the server's own.
    expect(h.current().acceptConnections).toBe(true)
    expect(h.current().disableGpuRasterization).toBe(true)
    expect(h.current().activeThemeId).toBe(DEFAULT_SETTINGS.activeThemeId)
    expect(h.current().browserHomepage).toBe('https://edited.test/')
    expect(h.saved).toHaveBeenCalledTimes(1)
  })

  it('a key left out of the edit stays; a value the server refuses is listed; the file\'s shortcuts are the server\'s own platform\'s', async () => {
    const h = harness('darwin')
    const laptop = h.join('linux-laptop')
    const keys = { newTerminal: 'Cmd+Alt+T' }
    const answer = await laptop.services.call('settings', 'write', [JSON.stringify({ agentSleepMinutes: -3, customShortcuts: keys })]) as Answer
    expect(answer.value).toStrictEqual({ applied: ['customShortcuts'], notApplied: [{ key: 'agentSleepMinutes', reason: 'refused' }] })
    expect(h.current().customShortcuts).toStrictEqual(keys)
    expect(h.byPlatform).toStrictEqual({})
    expect(h.current().browserHomepage).toBe(DEFAULT_SETTINGS.browserHomepage)
  })

  it('text that isn\'t a JSON object applies nothing', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    for (const text of ['{ "browserHomepage": ', '[1]', 'null', 42]) {
      const answer = await laptop.services.call('settings', 'write', [text]) as Answer
      expect([answer.ok, answer.error?.code]).toStrictEqual([false, 'bad-json'])
    }
    expect(h.saved).not.toHaveBeenCalled()
  })
})

describe('T-I-23.2.26 shortcuts per platform', () => {
  it('a screen of another platform reads and writes its own platform\'s shortcuts, never the server\'s (AC4)', async () => {
    const h = harness('darwin')
    const mac = h.join('mac')
    const linux = h.join('linux')
    const macKeys = { newTerminal: 'Cmd+Alt+T' } as unknown as AppSettings['customShortcuts']
    const linuxKeys = { newTerminal: 'Ctrl+Alt+T' } as unknown as AppSettings['customShortcuts']
    expect((await mac.services.call('settings', 'set', ['customShortcuts', macKeys, 'darwin']) as Answer).ok).toBe(true)
    expect((await linux.services.call('settings', 'set', ['customShortcuts', linuxKeys, 'linux']) as Answer).ok).toBe(true)
    // The server's own (its menu's) are the Mac ones; the Linux ones are kept beside them.
    expect(h.current().customShortcuts).toStrictEqual(macKeys)
    expect(h.byPlatform.linux).toStrictEqual(linuxKeys)
    expect(h.saved).toHaveBeenCalledTimes(1)
    const linuxRead = await linux.services.call('settings', 'get', ['linux']) as Answer
    const macRead = await mac.services.call('settings', 'get', ['darwin']) as Answer
    expect((linuxRead.value as AppSettings).customShortcuts).toStrictEqual(linuxKeys)
    expect((macRead.value as AppSettings).customShortcuts).toStrictEqual(macKeys)
    // The Mac screen heard of the Linux change too (it asks again and reads its own).
    expect(mac.events.filter(e => e.channel === SERVE_SETTINGS_EVENT).length).toBeGreaterThanOrEqual(2)
  })
})

describe('T-I-23.2.26 trust answered once, on the server (AC5)', () => {
  function trustHarness() {
    const trusted = new Set<string>()
    const deps = {
      chats: { callerForPanel: () => undefined },
      trust: { isTrusted: (rootPath: string) => trusted.has(rootPath), trust: (rootPath: string) => { trusted.add(rootPath) } },
      workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
    } as unknown as ServedDeps
    const services = createScreenServices({ screenId: 'laptop', slot: 1, name: 'laptop', kind: 'computer', folder: FOLDER }, deps)
    return { services, trusted }
  }

  it('a screen reads and sets the trust of its own folder here, as this app\'s own window keys it', async () => {
    const h = trustHarness()
    expect(h.services.trust).toBe(true)
    expect(await h.services.call('trust', 'get', []) as Answer).toStrictEqual({ ok: true, value: false })
    expect((await h.services.call('trust', 'trust', []) as Answer).ok).toBe(true)
    expect([...h.trusted]).toStrictEqual([FOLDER])
    expect(await h.services.call('trust', 'get', []) as Answer).toStrictEqual({ ok: true, value: true })
  })

  it('a screen can\'t name another folder, and an unknown method is refused', async () => {
    const h = trustHarness()
    expect((await h.services.call('trust', 'trust', ['/somewhere/else']) as Answer).ok).toBe(true)
    expect([...h.trusted]).toStrictEqual([FOLDER])
    expect((await h.services.call('trust', 'revoke', []) as Answer).ok).toBe(false)
  })
})
