// Test Plan: journal-improvements §3.1
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalInput } from './envelope'
import {
  createCpuProfiles, mainProfileTarget, PROFILE_INTERVAL_US, PROFILE_MS, PROFILE_PROCESS_GAP_MS, PROFILES_PER_DAY,
  windowProfileTarget, type ProfileTarget, type ProfiledContents,
} from './cpuProfiles'
import type { CpuProfile } from './profileSummary'

const START = Date.parse('2026-12-17T10:00:00.000Z')
const BUNDLE = 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/assets/index-CYDDHqBo.js'

/** A made-up profile: layoutCards busy for most samples, then idle. */
const PROFILE: CpuProfile = {
  nodes: [
    { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 } },
    { id: 2, callFrame: { functionName: '(idle)', url: '', lineNumber: -1, columnNumber: -1 } },
    { id: 3, callFrame: { functionName: 'layoutCards', url: BUNDLE, lineNumber: 1, columnNumber: 0 } },
    { id: 4, callFrame: { functionName: 'pagePlayer', url: 'https://video.example/player.js', lineNumber: 3, columnNumber: 2 } },
  ],
  samples: [3, 3, 3, 2, 4], startTime: 0, endTime: 10_000_000,
}

function fakeTarget(log: string[], options: { failStop?: boolean } = {}): ProfileTarget {
  return {
    start: async interval => { log.push(`start ${interval}`) },
    stop: async () => { log.push('stop'); if (options.failStop) throw new Error('synthetic detach'); return PROFILE },
    cancel: () => { log.push('cancel') },
  }
}

function setup(extra: { active?: { on: boolean }; targets?: Record<string, ProfileTarget | undefined>; savedToday?: number } = {}) {
  const active = extra.active ?? { on: true }
  const recorded: JournalInput[] = []
  const saved: Array<[string, string]> = []
  const log: string[] = []
  const profiles = createCpuProfiles({
    active: () => active.on,
    target: process => (extra.targets && process in extra.targets ? extra.targets[process] : fakeTarget(log)),
    record: event => { recorded.push(event); return 'evt_01A260F8120074458F6D0358' + String(recorded.length).padStart(2, '0') },
    save: async (name, contents) => { saved.push([name, contents]); return `2026-12-17/${name}` },
    savedToday: async () => extra.savedToday ?? 0,
    causeAt: (process, at) => (process === 'window:7' && at >= START ? 'evt_01A260F8120074458F6D035899' : undefined),
    resolver: { positions: async (url, positions) => (url === BUNDLE ? positions.map(() => ({ source: 'src/renderer/synthetic/Board.tsx', line: 42, col: 1 })) : undefined) },
  })
  return { profiles, recorded, saved, log, active }
}

beforeEach(() => { vi.useFakeTimers({ now: START }) })
afterEach(() => { vi.useRealTimers() })

describe('CPU profiles', () => {
  it('T-U-24.3.15 three slow frames in 60 s start one 10-second profile at 10 ms, summarized, resolved to source and saved', async () => {
    const { profiles, recorded, saved, log } = setup()
    profiles.slow('window:7', START)
    await vi.advanceTimersByTimeAsync(20_000)
    profiles.slow('window:7', Date.now())
    expect(log).toStrictEqual([])
    await vi.advanceTimersByTimeAsync(20_000)
    profiles.slow('window:7', Date.now())
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toStrictEqual([`start ${PROFILE_INTERVAL_US}`])
    expect(PROFILE_INTERVAL_US).toBe(10_000)
    await vi.advanceTimersByTimeAsync(PROFILE_MS - 1)
    expect(log).toStrictEqual([`start ${PROFILE_INTERVAL_US}`])
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(recorded).toHaveLength(1))
    expect(log).toStrictEqual([`start ${PROFILE_INTERVAL_US}`, 'stop'])
    expect(saved).toHaveLength(1)
    expect(saved[0][0]).toMatch(/^window-\d{6}-1\.cpuprofile$/)
    expect(recorded[0]).toStrictEqual({ kind: 'app.profile', data: {
      process: 'window', trigger: 'repeat', ms: 10_000, samples: 5, file: `2026-12-17/${saved[0][0]}`, cause: 'evt_01A260F8120074458F6D035899',
      top: [{ fn: 'layoutCards', file: 'src/renderer/synthetic/Board.tsx', line: 42, pct: 60 }],
    } })
    // The saved profile opens in the developer tools, and names files as the journal does: no full
    // path, and nothing of a page that isn't CoOperate's.
    const file = JSON.parse(saved[0][1]) as CpuProfile
    expect(file.samples).toStrictEqual(PROFILE.samples)
    expect(file.nodes.map(node => node.callFrame.url)).toStrictEqual(['', '', 'dist/renderer/assets/index-CYDDHqBo.js', ''])
    expect(saved[0][1]).not.toMatch(/Applications|video\.example|pagePlayer/)
  })

  it('T-U-24.3.15 a fourth slow frame within 10 minutes doesn\'t start another; slow frames spread over more than 60 s don\'t start one', async () => {
    const { profiles, log } = setup()
    for (let i = 0; i < 3; i++) profiles.slow('window:7', Date.now())
    await vi.advanceTimersByTimeAsync(PROFILE_MS + 1000)
    profiles.slow('window:7', Date.now())
    for (let i = 0; i < 3; i++) profiles.slow('window:7', Date.now())
    await vi.advanceTimersByTimeAsync(PROFILE_MS)
    expect(log.filter(line => line.startsWith('start'))).toHaveLength(1)
    // Another process has its own limit.
    for (let i = 0; i < 3; i++) profiles.slow('main', Date.now())
    await vi.advanceTimersByTimeAsync(PROFILE_MS)
    expect(log.filter(line => line.startsWith('start'))).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(PROFILE_PROCESS_GAP_MS)
    profiles.slow('window:7', Date.now()); await vi.advanceTimersByTimeAsync(31_000)
    profiles.slow('window:7', Date.now()); await vi.advanceTimersByTimeAsync(31_000)
    profiles.slow('window:7', Date.now()); await vi.advanceTimersByTimeAsync(PROFILE_MS)
    expect(log.filter(line => line.startsWith('start'))).toHaveLength(2)
    profiles.slow('window:7', Date.now()); profiles.slow('window:7', Date.now())
    await vi.advanceTimersByTimeAsync(PROFILE_MS)
    expect(log.filter(line => line.startsWith('start'))).toHaveLength(3)
  })

  it('T-U-24.3.15 at most 20 profiles a day, counting the ones already saved today before a restart', async () => {
    const { profiles, recorded } = setup()
    for (let i = 0; i < PROFILES_PER_DAY + 5; i++) await expect(profiles.request(`window:${i}`, 'flag')).resolves.toBe(i < PROFILES_PER_DAY)
    await vi.advanceTimersByTimeAsync(PROFILE_MS)
    await vi.waitFor(() => expect(recorded).toHaveLength(PROFILES_PER_DAY))
    const restarted = setup({ savedToday: PROFILES_PER_DAY - 1 })
    await expect(restarted.profiles.request('main', 'memory')).resolves.toBe(true)
    await expect(restarted.profiles.request('window:1', 'cpu')).resolves.toBe(false)
  })

  it('T-U-24.3.19 a flag, memory or CPU request carries its trigger and cause, within the same limits', async () => {
    const { profiles, recorded } = setup()
    await expect(profiles.request('main', 'flag', 'evt_01A260F8120074458F6D035852')).resolves.toBe(true)
    await expect(profiles.request('main', 'flag', 'evt_01A260F8120074458F6D035853')).resolves.toBe(false)
    await expect(profiles.request('runtime:synthetic', 'cpu', 'evt_01A260F8120074458F6D035854')).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(PROFILE_MS)
    await vi.waitFor(() => expect(recorded).toHaveLength(2))
    expect(recorded.map(event => [event.data?.process, event.data?.trigger, event.data?.cause])).toStrictEqual([
      ['main', 'flag', 'evt_01A260F8120074458F6D035852'], ['runtime', 'cpu', 'evt_01A260F8120074458F6D035854'],
    ])
  })

  it('T-U-24.3.15 a process whose profiler is busy (DevTools open) or gone mid-profile writes nothing and keeps its turn', async () => {
    const log: string[] = []
    const targets: Record<string, ProfileTarget | undefined> = { 'window:7': undefined, 'window:8': fakeTarget(log, { failStop: true }) }
    const { profiles, recorded, saved } = setup({ targets })
    await expect(profiles.request('window:7', 'flag')).resolves.toBe(false)
    await expect(profiles.request('window:8', 'flag')).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(PROFILE_MS)
    expect(log).toStrictEqual([`start ${PROFILE_INTERVAL_US}`, 'stop'])
    expect(recorded).toStrictEqual([])
    expect(saved).toStrictEqual([])
    // The busy one wasn't counted against its 10 minutes: once free, it is profiled.
    targets['window:7'] = fakeTarget(log)
    await expect(profiles.request('window:7', 'flag')).resolves.toBe(true)
  })

  it('T-U-24.3.15 with capture off nothing is profiled; turning it off mid-profile cancels it with no event and no timer left', async () => {
    const { profiles, recorded, log, active } = setup({ active: { on: false } })
    for (let i = 0; i < 5; i++) profiles.slow('window:7', Date.now())
    await expect(profiles.request('main', 'flag')).resolves.toBe(false)
    expect(log).toStrictEqual([])
    active.on = true
    await expect(profiles.request('main', 'flag')).resolves.toBe(true)
    expect(profiles.running).toBe(1)
    active.on = false
    profiles.cancelAll()
    expect(log).toStrictEqual([`start ${PROFILE_INTERVAL_US}`, 'cancel'])
    expect(profiles.running).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(PROFILE_MS * 2)
    expect(recorded).toStrictEqual([])
  })
})

/** A made-up window's contents with a DevTools protocol client. */
function contents(type = 'window', state: { attached?: boolean; devtools?: boolean } = {}) {
  const sent: Array<[string, object | undefined]> = []
  const dbg = Object.assign(new EventEmitter(), {
    attached: state.attached ?? false,
    attach() { if (this.attached) throw new Error('already attached'); this.attached = true },
    isAttached() { return this.attached },
    detach() { this.attached = false },
    async sendCommand(method: string, params?: object) { sent.push([method, params]); return method === 'Profiler.stop' ? { profile: PROFILE } : {} },
  })
  const web: ProfiledContents = {
    getType: () => type, isDestroyed: () => false, isDevToolsOpened: () => state.devtools ?? false,
    getURL: () => 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/index.html',
    debugger: dbg,
  }
  return { web, dbg, sent }
}

describe('profilers', () => {
  it('T-U-24.3.15 a window is profiled through its own DevTools protocol client, then let go', async () => {
    const { web, dbg, sent } = contents()
    const target = windowProfileTarget(web)!
    expect(target.appOrigin).toBe('file://')
    await target.start(PROFILE_INTERVAL_US)
    expect(dbg.attached).toBe(true)
    await expect(target.stop()).resolves.toStrictEqual(PROFILE)
    expect(sent.map(([method, params]) => [method, params])).toStrictEqual([
      ['Profiler.enable', undefined], ['Profiler.setSamplingInterval', { interval: PROFILE_INTERVAL_US }], ['Profiler.start', undefined], ['Profiler.stop', undefined],
    ])
    expect(dbg.attached).toBe(false)
  })

  it('T-U-24.3.15 a browser panel\'s page is never profiled, nor a window whose debugger is taken or whose DevTools are open', () => {
    expect(windowProfileTarget(contents('webview').web)).toBeUndefined()
    expect(windowProfileTarget(contents('browserView').web)).toBeUndefined()
    expect(windowProfileTarget(contents('window', { attached: true }).web)).toBeUndefined()
    expect(windowProfileTarget(contents('window', { devtools: true }).web)).toBeUndefined()
  })

  it('T-U-24.3.15 DevTools taking the window mid-profile ends it with no profile', async () => {
    const { web, dbg } = contents()
    const target = windowProfileTarget(web)!
    await target.start(PROFILE_INTERVAL_US)
    dbg.attached = false
    dbg.emit('detach', {}, 'replaced with devtools')
    await expect(target.stop()).rejects.toThrow()
  })

  it('T-U-24.3.15 capture turned off mid-profile leaves no debugger attached to the window', async () => {
    const { web, dbg } = contents()
    const target = windowProfileTarget(web)!
    await target.start(PROFILE_INTERVAL_US)
    expect(dbg.attached).toBe(true)
    target.cancel()
    expect(dbg.attached).toBe(false)
  })

  it('T-U-24.3.15 the main process is profiled through the inspector', async () => {
    vi.useRealTimers()
    const target = mainProfileTarget()!
    await target.start(1000)
    const until = Date.now() + 60
    let spin = 0
    while (Date.now() < until) spin++
    const profile = await target.stop()
    expect(spin).toBeGreaterThan(0)
    expect(profile.nodes.length).toBeGreaterThan(1)
    expect(profile.samples!.length).toBeGreaterThan(0)
  })
})
