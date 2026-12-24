// T-U-23.2.12 — the machine stays awake while it serves (Always-On Server REQ-010
// AC2, AC3, AC5, AC6; INV-08): held on a computer set up as a server (kept across a
// restart), window or not, idle included; on any other computer only while a chat
// answers or a terminal runs, released when the last ends. The hold is
// app-suspension (never the display type) and is released at the default quit.
// Test Plan: always-on-server §4.2.5
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'

vi.mock('electron', () => ({ powerSaveBlocker: {} }))
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {} } }))

const { createKeepAwake, KEEP_AWAKE_TYPE, keepAwakeWhileServing, shouldHoldAwake } = await import('./keepAwake')
const serveState = await import('./serveState')
const { fileSetUpMarkStore } = await import('./serverIdentity')
const serveSwitch = await import('./serveSwitch')

function fakeBlocker() {
  const started = new Map<number, string>()
  let next = 0
  return {
    started,
    start: vi.fn((type: string) => { next += 1; started.set(next, type); return next }),
    stop: vi.fn((id: number) => { started.delete(id) }),
    isStarted: (id: number) => started.has(id),
  }
}

describe('T-U-23.2.12 keep awake', () => {
  it('holds the machine awake with the app-suspension type, never the display type', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.hold()
    expect(KEEP_AWAKE_TYPE).toBe('prevent-app-suspension')
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect([...blocker.started.values()]).toStrictEqual(['prevent-app-suspension'])
    expect(blocker.start).not.toHaveBeenCalledWith('prevent-display-sleep')
    expect(keepAwake.holding()).toBe(true)
  })

  it('holding again keeps the one hold (windows opening and closing change nothing)', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.hold()
    keepAwake.hold()
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(blocker.started.size).toBe(1)
  })

  it('the release at the default quit leaves nothing held', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.hold()
    keepAwake.release()
    expect(blocker.stop).toHaveBeenCalledWith(1)
    expect(blocker.started.size).toBe(0)
    expect(keepAwake.holding()).toBe(false)
    // Releasing twice is harmless.
    keepAwake.release()
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('a hold the system dropped is taken again', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.hold()
    blocker.started.clear()
    expect(keepAwake.holding()).toBe(false)
    keepAwake.hold()
    expect(blocker.start).toHaveBeenCalledTimes(2)
    expect(keepAwake.holding()).toBe(true)
  })
})

describe('T-U-23.2.12 when the machine is held awake (AC5, AC6)', () => {
  const dirs: string[] = []
  afterEach(() => {
    serveState.resetServeStateForTests()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function rule(work: { running: boolean }) {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    const sync = keepAwakeWhileServing(keepAwake, () => ({ setUpAsServer: serveState.setUpAsServer(), workRunning: work.running }), {
      onChange: serveState.onServeStateChange,
      pollMs: 60_000,
    })
    return { blocker, keepAwake, sync }
  }

  it('the rule: set up as a server, or work running', () => {
    expect(shouldHoldAwake({ setUpAsServer: false, workRunning: false })).toBe(false)
    expect(shouldHoldAwake({ setUpAsServer: true, workRunning: false })).toBe(true)
    expect(shouldHoldAwake({ setUpAsServer: false, workRunning: true })).toBe(true)
  })

  it('a computer never set up as a server sleeps by its own setting with nothing running', () => {
    const { keepAwake, blocker, sync } = rule({ running: false })
    expect(keepAwake.holding()).toBe(false)
    expect(blocker.start).not.toHaveBeenCalled()
    sync.stop()
  })

  it('on a computer that only joins, held while work runs and released when the last ends', () => {
    const work = { running: true }
    const { keepAwake, sync } = rule(work)
    expect(keepAwake.holding()).toBe(true)
    work.running = false
    sync.sync()
    expect(keepAwake.holding()).toBe(false)
    sync.stop()
  })

  it('the first join, keep-running mode, or a start by Connect sets the computer up; it stays held idle with no window and nobody joined', () => {
    for (const setUp of [() => serveState.setServedScreenCount(1), () => serveState.enterKeepRunningMode(), () => serveState.markSetUpAsServer()]) {
      serveState.resetServeStateForTests()
      const { keepAwake, sync } = rule({ running: false })
      expect(keepAwake.holding()).toBe(false)
      setUp()
      expect(keepAwake.holding()).toBe(true)
      // Nobody joined any more, keep-running ended by a window: still set up.
      serveState.setServedScreenCount(0)
      serveState.mainWindowOpened()
      expect(keepAwake.holding()).toBe(true)
      sync.stop()
    }
  })

  it('the set-up mark is kept across a restart', () => {
    const root = makeTestTemp('setup-')
    dirs.push(root)
    serveState.setSetUpMarkStore(fileSetUpMarkStore(root))
    expect(serveState.setUpAsServer()).toBe(false)
    serveState.setServedScreenCount(1)
    // A restart: fresh state, the same serve folder.
    serveState.resetServeStateForTests()
    serveState.setSetUpMarkStore(fileSetUpMarkStore(root))
    expect(serveState.setUpAsServer()).toBe(true)
    const { keepAwake, sync } = rule({ running: false })
    expect(keepAwake.holding()).toBe(true)
    sync.stop()
  })

  it('a failing read holds nothing, and once stopped the rule no longer follows the state', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    const sync = keepAwakeWhileServing(keepAwake, () => { throw new Error('gone') }, { pollMs: 60_000 })
    expect(keepAwake.holding()).toBe(false)
    sync.stop()
    const again = rule({ running: false })
    again.sync.stop()
    serveState.markSetUpAsServer()
    expect(again.keepAwake.holding()).toBe(false)
  })
})

describe('T-U-23.2.12 the server switch off: nothing held (REQ-010 AC7)', () => {
  afterEach(() => {
    serveState.resetServeStateForTests()
    serveSwitch.resetServeSwitchForTests()
  })

  it('off holds nothing, even set up as a server and while work runs; on applies AC5 and AC6 again', () => {
    expect(shouldHoldAwake({ setUpAsServer: true, workRunning: true, servingOn: false })).toBe(false)
    expect(shouldHoldAwake({ setUpAsServer: true, workRunning: false, servingOn: true })).toBe(true)
    expect(shouldHoldAwake({ setUpAsServer: false, workRunning: true, servingOn: true })).toBe(true)
    expect(shouldHoldAwake({ setUpAsServer: false, workRunning: false, servingOn: true })).toBe(false)
  })

  it('turning it off releases a held blocker at once; turning it on holds again', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    let on = true
    serveSwitch.setServeSwitchReader(() => on)
    const rule = keepAwakeWhileServing(keepAwake, () => ({ setUpAsServer: true, workRunning: true, servingOn: serveSwitch.servingAllowed() }), {
      onChange: listener => serveSwitch.onServeSwitchChange(() => listener()), pollMs: 60_000,
    })
    expect(keepAwake.holding()).toBe(true)
    on = false
    serveSwitch.serveSwitchChanged()
    expect(keepAwake.holding()).toBe(false)
    expect(blocker.started.size).toBe(0)
    on = true
    serveSwitch.serveSwitchChanged()
    expect(keepAwake.holding()).toBe(true)
    rule.stop()
  })

  it('a join refused while off does not mark the computer set up as a server', () => {
    serveSwitch.setServeSwitchReader(() => false)
    serveState.setServedScreenCount(1)
    serveState.enterKeepRunningMode()
    expect(serveState.setUpAsServer()).toBe(false)
  })
})
