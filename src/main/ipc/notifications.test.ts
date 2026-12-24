// Notifications — OS banners for agent asks (when, what they say, closing them), revealing an ask from its banner, and the NOTIFY_OS channel
// Test Plans: panel-consistency §4.3.4, panel-consistency §4.6.2, phase-3b-pi-runtime §4.2, phase-4-ask-channel §4.1, phase-5-multi-agent-research §4.3
// NO-TRACE: the NOTIFY_OS channel, the native banner, the dock bounce and the E2E run's banner
// copies (which carried AUX-4.1.50: test plumbing, finding UNIT-008) have no plan case.
//
// Real: the interrupt store (in a temp folder), the deferral queue, the window panel list and the
// settings file (in a temp folder standing for the app's data folder). Faked: Electron (the native
// banner, the dock, IPC) and the window registry (windows, focus and messages to a window). Most
// tests hand `startRecordNotificationDelivery` its banner functions, the seam the module offers.
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Interrupt } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => unknown
/** What the delivery hands its banner function: the module's own NotificationOptions. */
type Banner = Parameters<NonNullable<Parameters<typeof import('./notifications').startRecordNotificationDelivery>[1]>['showNotification']>[0]
type FakeWindow = { id: number, isDestroyed: () => boolean }

const electron = vi.hoisted(() => ({
  userData: '',
  supported: false,
  bounces: [] as string[],
  banners: [] as Array<{ options: { title: string, body: string }, shown: boolean, closed: number, listeners: Map<string, () => void>, close: () => void }>,
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
}))
const windows = vi.hoisted(() => ({
  byId: new Map<number, { id: number, isDestroyed: () => boolean }>(),
  active: undefined as { id: number, isDestroyed: () => boolean } | undefined,
  focused: [] as number[],
  sent: [] as Array<[number, string, unknown]>,
}))

vi.mock(import('electron'), () => ({
  app: { getPath: () => electron.userData, dock: { bounce: (kind: string) => { electron.bounces.push(kind) } } },
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
  Notification: class {
    static isSupported(): boolean { return electron.supported }
    readonly record: (typeof electron.banners)[number]
    constructor(options: { title: string, body: string }) {
      const listeners = new Map<string, () => void>()
      this.record = { options, shown: false, closed: 0, listeners, close: () => {} }
      this.record.close = () => { this.close() }
      electron.banners.push(this.record)
    }

    on(name: string, listener: () => void) { this.record.listeners.set(name, listener) }
    show() { this.record.shown = true }
    // Electron does not promise a 'close' event for a banner closed by code, so none is sent.
    close() { this.record.closed++ }
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  getWindowType: (id: number) => (windows.byId.has(id) ? 'main' : undefined),
  getWindow: (id: number) => windows.byId.get(id),
  getActiveMainWindow: () => windows.active,
  listWindows: () => [...windows.byId.values()],
  focusWindow: (win: FakeWindow) => { windows.focused.push(win.id) },
  sendToWindow: (id: number, channel: string, payload: unknown) => { windows.sent.push([id, channel, payload]) },
  windowFromEvent: (event: { window?: FakeWindow }) => event.window,
  broadcastToAll: () => {},
  onWindowClosed: () => {},
}) as unknown as typeof import('../windowRegistry'))

const { createInterruptStore } = await import('../interrupts/interruptStore')
const { registerHandlers, revealInterrupt, showOsNotification, startRecordNotificationDelivery } = await import('./notifications')
const { reportBreakpoint, NOTIFICATION_DEFERRAL_MS } = await import('../interrupts/deferral')
const { setWindowPanels } = await import('../windowPanels')
const { NOTIFY_ACTION, NOTIFY_OS } = await import('../../shared/ipc-channels')
const { setSetting, flushPendingWritesSync } = await import('../settingsFile')
type InterruptStore = import('../interrupts/interruptStore').InterruptStore

const actor: Interrupt['actor'] = { id: 'agent:one', displayName: 'Researcher', kind: 'agent', color: '#123456' }
let dir: string
let store: InterruptStore
let stops: Array<() => void>

/** Banner functions handed to the delivery, recording what it shows and closes. */
function bannerSpies() {
  return {
    show: vi.fn<(options: Banner) => void>(),
    close: vi.fn<(id: string) => void>(),
    reveal: vi.fn<(record: Interrupt) => void>(),
  }
}

function deliver(spies: ReturnType<typeof bannerSpies>, options: { enabled?: () => boolean, focused?: boolean } = {}): void {
  stops.push(startRecordNotificationDelivery(store, {
    notificationsEnabled: options.enabled ?? (() => true),
    showNotification: spies.show,
    closeNotification: spies.close,
    revealInterrupt: spies.reveal,
    hasFocusedWindow: () => options.focused ?? false,
  }))
}

const ask = (text: string, extra: Partial<Parameters<InterruptStore['create']>[0]> = {}) =>
  store.create({ actor, workspaceId: 'workspace', source: 'ask_user', payload: { questions: [{ text }] }, ...extra } as Parameters<InterruptStore['create']>[0])

beforeAll(() => {
  electron.userData = fs.realpathSync(makeTestTemp('notifications-data-'))
  registerHandlers()
})

beforeEach(() => {
  electron.supported = false
  electron.banners = []
  electron.bounces = []
  windows.byId.clear()
  windows.active = undefined
  windows.focused = []
  windows.sent = []
  stops = []
  dir = fs.realpathSync(makeTestTemp('notifications-'))
  store = createInterruptStore({
    userData: dir,
    validateAcquire: input => input.surfaceId === 'browser-one'
      ? { surfaceId: 'browser-one', site: 'archive.example' }
      : undefined,
  })
})

afterEach(() => {
  for (const stop of stops) stop()
  store.dispose()
  setWindowPanels(21, [])
  setWindowPanels(22, [])
  fs.rmSync(dir, { recursive: true, force: true })
  delete (globalThis as typeof globalThis & { __cateE2E?: unknown }).__cateE2E
  delete process.env.CATE_E2E
  vi.useRealTimers()
})

afterAll(() => {
  flushPendingWritesSync()
  fs.rmSync(electron.userData, { recursive: true, force: true })
})

// Requirement: REQ-031: When a person clicks a shared approval's banner, the app shall reveal it in the window holding the concerned panel, or the requester's window when that panel is gone, by the same ordering the Needs Input rows use.
describe('T-U-068 routes shared approvals to the concerned window, then the requester when the concerned window is gone', () => {
  const requester = { id: 21, isDestroyed: () => false }
  const target = { id: 22, isDestroyed: () => false }
  const record = { id: 'approval', workspaceId: 'workspace', askerPanelId: 'agent', surfaceId: 'target', source: 'cate-ask', reason: 'claim-return-request', state: 'pending' } as Interrupt

  beforeEach(() => {
    windows.byId.set(21, requester)
    windows.byId.set(22, target)
    setWindowPanels(21, [{ workspaceId: 'workspace', panelId: 'agent', type: 'terminal', title: 'Agent' }])
    setWindowPanels(22, [{ workspaceId: 'workspace', panelId: 'target', type: 'browser', title: 'Target' }])
  })

  it('reveals a claim-return request in the concerned panel\'s window', () => {
    revealInterrupt(record)

    expect(windows.focused).toStrictEqual([22])
    expect(windows.sent).toStrictEqual([[22, NOTIFY_ACTION, { type: 'revealInterrupt', interruptId: 'approval' }]])
  })

  it('reveals it in the requester\'s window once the concerned panel is gone', () => {
    setWindowPanels(22, [])

    revealInterrupt(record)

    expect(windows.focused).toStrictEqual([21])
  })

  it('reveals a login request in the concerned panel\'s window', () => {
    revealInterrupt({ ...record, reason: 'acquire' })

    expect(windows.focused).toStrictEqual([22])
  })

  it('does nothing when the concerned panel\'s window is closing', () => {
    windows.byId.set(22, { id: 22, isDestroyed: () => true })

    revealInterrupt(record)

    expect(windows.focused).toStrictEqual([])
    expect(windows.sent).toStrictEqual([])
  })

  it('falls back to the active main window for an ask with no panel, and does nothing with no window', () => {
    const chat = { ...record, askerPanelId: undefined, surfaceId: undefined } as Interrupt

    revealInterrupt(chat)
    windows.active = { id: 5, isDestroyed: () => false }
    revealInterrupt(chat)

    expect(windows.focused).toStrictEqual([5])
  })
})

describe('agent asks waiting for the person', () => {
  // Requirement: REQ-021: When two asks start waiting at the same time, the app shall deliver a banner for each.
  it('T-U-3b.2.26 delivers each record when two dialogs enter the same waiting span', () => {
    const spies = bannerSpies()
    deliver(spies)

    const first = ask('Choose the source')
    const second = ask('Confirm the destination')

    expect(spies.show.mock.calls.map(([options]) => options.body)).toStrictEqual(['Choose the source', 'Confirm the destination'])
    expect(store.get(first.id)?.firstSurfacedAt).toStrictEqual(expect.any(Number))
    expect(store.get(second.id)?.firstSurfacedAt).toStrictEqual(expect.any(Number))
  })

  // Requirement: REQ-021: The banner for an ask shall be delivered whichever chat or workspace the window shows.
  it('T-U-3b.2.27 delivers a record independently of which renderer chat is active', () => {
    windows.active = { id: 9, isDestroyed: () => false }
    const spies = bannerSpies()
    deliver(spies)

    const record = ask('Answer the inactive chat', { workspaceId: 'inactive-workspace' })

    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'Researcher',
      body: 'Answer the inactive chat',
      action: { type: 'revealInterrupt', interruptId: record.id },
    }))
  })

  // Requirement: REQ-021: The banner shall carry the asking actor's name as its title, the first line of the first question, whole, as its body, and an action that reveals the ask.
  it('T-U-3b.2.28 preserves the exact actor, reveal action, and untruncated first question line', () => {
    const spies = bannerSpies()
    deliver(spies)
    const firstLine = 'Review the complete generated command before continuing: ' + 'x'.repeat(180)

    const record = ask(`${firstLine}\nAdditional context stays out of the banner.`)

    expect(spies.show).toHaveBeenCalledExactlyOnceWith({
      title: 'Researcher',
      body: firstLine,
      action: { type: 'revealInterrupt', interruptId: record.id },
      onClick: expect.any(Function),
    })
  })

  // Requirement: REQ-021: When notifications are off, record delivery shall show no banner, though the ask's row still shows; when on, a focused window shall not stop record delivery from showing the banner.
  it('T-U-3b.2.29 uses the master notification setting and remains focus-independent', () => {
    windows.active = { id: 9, isDestroyed: () => false }
    const spies = bannerSpies()
    let enabled = false
    deliver(spies, { enabled: () => enabled })

    const disabled = ask('Disabled by master setting')
    expect(spies.show).not.toHaveBeenCalled()
    expect(store.get(disabled.id)?.firstSurfacedAt).toStrictEqual(expect.any(Number))

    enabled = true
    const focused = ask('Deliver while focused')
    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      body: 'Deliver while focused',
      action: { type: 'revealInterrupt', interruptId: focused.id },
    }))
  })

  // Requirement: REQ-021: When an ask is answered and a later one starts waiting, the later one shall get its own banner.
  it('T-U-3b.2.30 delivers a later record after the prior waiting record resolves', () => {
    const spies = bannerSpies()
    deliver(spies)

    const first = ask('First waiting span')
    store.resolve(first.id, 'accept')
    ask('Later waiting span')

    expect(spies.show.mock.calls.map(([options]) => options.body)).toStrictEqual(['First waiting span', 'Later waiting span'])
  })

  // Requirement: REQ-010: When an active or time-sensitive ask is pending, exactly one banner shall be shown with the actor's name, the first line of the ask (or the login summary) and a reveal action; a passive ask shall get none.
  it('T-U-4.1.30 delivers active and timeSensitive records once with actor, first-line body and reveal action; passive records get none', () => {
    const spies = bannerSpies()
    deliver(spies)
    const longFirstLine = 'Which source should I use? ' + 'x'.repeat(180)

    const active = store.create({
      actor, workspaceId: 'workspace', source: 'cate-ask', reason: 'disambiguate-input',
      payload: { questions: [{ text: `${longFirstLine}\nThis line is not part of the banner.` }] },
    })
    const acquire = store.create({
      actor, workspaceId: 'workspace', source: 'cate-ask', reason: 'acquire', surfaceId: 'browser-one',
      payload: { questions: [{ text: 'Log in' }] },
    })
    store.create({
      actor, workspaceId: 'workspace', source: 'terminal-hook', reason: 'authorize', terminalId: 'terminal-one',
      payload: { message: 'Permission needed' },
    })

    expect(spies.show.mock.calls.map(([options]) => options)).toStrictEqual([
      { title: 'Researcher', body: longFirstLine, action: { type: 'revealInterrupt', interruptId: active.id }, onClick: expect.any(Function) },
      { title: 'Researcher', body: 'needs you to log in to archive.example', action: { type: 'revealInterrupt', interruptId: acquire.id }, onClick: expect.any(Function) },
    ])
  })

  it('clicking a banner reveals its ask', () => {
    const spies = bannerSpies()
    deliver(spies)
    const record = ask('Reveal me')

    spies.show.mock.calls[0][0].onClick!()

    expect(spies.reveal).toHaveBeenCalledExactlyOnceWith(record)
  })

  // Requirement: REQ-010: A record entering pending shall get exactly one notification, gated by notificationsEnabled, so a record already notified or answered gets no other.
  it('AUX-4.1.52 uses master-only per-record gating and never re-delivers notified or resolved records', () => {
    const spies = bannerSpies()
    let enabled = false
    deliver(spies, { enabled: () => enabled })

    const disabled = ask('Disabled')
    enabled = true
    store.markNotified(disabled.id)
    const first = ask('First')
    ask('Second')
    store.markNotified(first.id)
    store.resolve(first.id, 'accept')

    expect(spies.show.mock.calls.map(([options]) => options.body)).toStrictEqual(['First', 'Second'])
  })

  // Requirement: REQ-010: An ask pending for six minutes shall have had exactly one banner and no escalation.
  it('T-U-4.1.31 leaves a six-minute pending record at exactly one notification with no escalation', () => {
    vi.useFakeTimers()
    const spies = bannerSpies()
    deliver(spies)

    const record = store.create({ actor, workspaceId: 'workspace', source: 'cate-ask', payload: { questions: [{ text: 'Wait for me' }] } })
    vi.advanceTimersByTime(6 * 60_000)

    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: 'Wait for me' }))
    expect(store.get(record.id)).toMatchObject({ state: 'pending' })
    expect(store.list()).toHaveLength(1)
  })

  // Covers: T-U-5.3.08
  // Requirement: REQ-045: While a window is focused, an active ask's banner shall be held until a breakpoint in its workspace, and an ask answered while held shall get none.
  it('defers production delivery while focused and cancels a held record on resolution', () => {
    vi.useFakeTimers()
    const spies = bannerSpies()
    deliver(spies, { focused: true })

    const first = store.create({ actor, workspaceId: 'workspace', source: 'cate-ask', payload: { message: 'Held' } })
    expect(store.get(first.id)?.firstSurfacedAt).toStrictEqual(expect.any(Number))
    reportBreakpoint('elsewhere')
    expect(spies.show).not.toHaveBeenCalled()
    reportBreakpoint('workspace')
    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: 'Held' }))
    const second = store.create({ actor, workspaceId: 'workspace', source: 'cate-ask', payload: { message: 'Answered first' } })
    store.resolve(second.id, 'accept')
    vi.advanceTimersByTime(NOTIFICATION_DEFERRAL_MS)

    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: 'Held' }))
  })

  it('a held banner is not shown if notifications are turned off before its time', () => {
    vi.useFakeTimers()
    const spies = bannerSpies()
    let enabled = true
    deliver(spies, { enabled: () => enabled, focused: true })

    ask('Held')
    enabled = false
    reportBreakpoint('workspace')

    expect(spies.show).not.toHaveBeenCalled()
  })

  it('an ask made while notifications are off gets no banner when they are turned on before its time', () => {
    vi.useFakeTimers()
    const spies = bannerSpies()
    let enabled = false
    deliver(spies, { enabled: () => enabled, focused: true })

    ask('Made while off')
    enabled = true
    reportBreakpoint('workspace')

    expect(spies.show).not.toHaveBeenCalled()
  })

  // Covers: T-U-5.3.04
  // Requirement: REQ-042: When two agents ask the same question, only the first asker shall be notified; clearing the first ask shall notify the one promoted in its place.
  it('notifies only the first merged asker and delivers the promoted ask after clearing that first ask', () => {
    const spies = bannerSpies()
    deliver(spies)
    const same = (id: string) => store.create({ actor: { ...actor, id, displayName: id }, workspaceId: 'workspace', source: 'cate-ask', payload: { message: 'Same question?' } })

    const first = same('one')
    const second = same('two')
    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: { type: 'revealInterrupt', interruptId: first.id } }))
    store.clear(first.id)
    store.resolve(second.id, 'accept')

    expect(spies.show.mock.calls.map(([options]) => options.action)).toStrictEqual([first.id, second.id].map(interruptId => ({ type: 'revealInterrupt', interruptId })))
  })
})

// Requirement: REQ-018: A shown banner shall be closed when its ask is answered, skipped or marked seen; a banner released by its own click, close or failure shall not be closed again.
describe('T-U-026 a shown banner closes when its ask is answered, skipped or seen', () => {
  it.each([
    { how: 'seen', end: (id: string) => store.markSeen(id) },
    { how: 'skipped', end: (id: string) => store.clear(id) },
    { how: 'answered', end: (id: string) => store.resolve(id, 'accept') },
  ])('closes the banner of an ask $how', ({ end }) => {
    const spies = bannerSpies()
    deliver(spies)
    const record = ask('Ready?')

    end(record.id)

    expect(spies.close).toHaveBeenCalledExactlyOnceWith(record.id)
  })

  it('shows a native banner for an ask and closes it when the ask is seen', () => {
    electron.supported = true
    stops.push(startRecordNotificationDelivery(store))
    const record = ask('Seen?')
    const banner = electron.banners.at(-1)!

    store.markSeen(record.id)

    expect(banner).toMatchObject({ options: { title: 'Researcher', body: 'Seen?' }, shown: true, closed: 1 })
  })

  it.each(['click', 'close', 'failed'])('does not close again a native banner released by its own %s', (transition) => {
    electron.supported = true
    stops.push(startRecordNotificationDelivery(store))
    const record = ask(transition)
    const banner = electron.banners.at(-1)!

    banner.listeners.get(transition)!()
    store.markSeen(record.id)

    expect(banner.closed).toBe(0)
  })

  it('shows no native banner when notifications are off in Settings', () => {
    electron.supported = true
    setSetting('notificationsEnabled', false)
    stops.push(startRecordNotificationDelivery(store))

    ask('Quiet?')
    setSetting('notificationsEnabled', true)

    expect(electron.banners).toStrictEqual([])
  })
})

// Requirement: REQ-018: Closing a banner already closed shall do nothing, and a banner held for later shall be cancelled when its ask is seen.
describe('T-U-027 closing a closed banner does nothing; a held banner is cancelled', () => {
  it('closes a native banner once, however many times its ask ends', () => {
    electron.supported = true
    stops.push(startRecordNotificationDelivery(store))
    const record = ask('Seen?')
    const banner = electron.banners.at(-1)!

    store.markSeen(record.id)
    store.clear(record.id)

    expect(banner.closed).toBe(1)
  })

  it('a banner held while a window is focused is never shown once its ask is seen', () => {
    vi.useFakeTimers()
    const spies = bannerSpies()
    deliver(spies, { focused: true })

    const record = ask('Ready?')
    store.markSeen(record.id)
    vi.advanceTimersByTime(NOTIFICATION_DEFERRAL_MS)

    expect(spies.show).not.toHaveBeenCalled()
    expect(store.get(record.id)?.state).toBe('pending')
  })

  it('a banner held while a window is focused is shown when its time comes', () => {
    vi.useFakeTimers()
    const spies = bannerSpies()
    deliver(spies, { focused: true })

    ask('Ready?')
    vi.advanceTimersByTime(NOTIFICATION_DEFERRAL_MS)

    expect(spies.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: 'Ready?' }))
  })
})

describe('showOsNotification and the NOTIFY_OS channel', () => {
  it('exposes copied E2E notifications and activates the retained native click callback', () => {
    process.env.CATE_E2E = '1'
    const click = vi.fn<() => void>()
    const action = { type: 'revealInterrupt' as const, interruptId: 'interrupt-one' }
    showOsNotification({ title: 'Researcher', body: 'Needs you', action, onClick: click })
    const bridge = (globalThis as typeof globalThis & {
      __cateE2E?: { notifications(): Array<{ title: string, body: string, action?: typeof action }>, activateNotification(index: number): void }
    }).__cateE2E!

    const snapshot = bridge.notifications()
    snapshot[0].title = 'mutated outside'
    snapshot[0].action!.interruptId = 'mutated outside'
    bridge.activateNotification(0)

    expect(bridge.notifications()).toStrictEqual([{ title: 'Researcher', body: 'Needs you', action, deliveredAt: expect.any(Number) }])
    expect(click).toHaveBeenCalledExactlyOnceWith()
    expect(electron.banners).toStrictEqual([])
    expect(electron.bounces).toStrictEqual([])
  })

  it.runIf(process.platform === 'darwin')('shows a native banner and bounces the dock on macOS', () => {
    electron.supported = true

    showOsNotification({ title: 'Researcher', body: 'Needs you' })

    expect(electron.banners).toStrictEqual([expect.objectContaining({ options: { title: 'Researcher', body: 'Needs you' }, shown: true })])
    expect(electron.bounces).toStrictEqual(['informational'])
  })

  it('a banner from a window focuses that window when clicked and hands it the action', async () => {
    electron.supported = true
    const win = { id: 31, isDestroyed: () => false }
    const action = { type: 'revealInterrupt' as const, interruptId: 'interrupt-two' }

    await electron.handlers.get(NOTIFY_OS)!({ window: win }, { title: 'Build', body: 'Done', action })
    electron.banners.at(-1)!.listeners.get('click')!()

    expect(electron.banners.at(-1)!.options).toStrictEqual({ title: 'Build', body: 'Done' })
    expect(windows.focused).toStrictEqual([31])
    expect(windows.sent).toStrictEqual([[31, NOTIFY_ACTION, action]])
  })

  it('a banner with no action only focuses its window when clicked', async () => {
    electron.supported = true
    const win = { id: 31, isDestroyed: () => false }

    await electron.handlers.get(NOTIFY_OS)!({ window: win }, { title: 'Build', body: 'Done' })
    electron.banners.at(-1)!.listeners.get('click')!()

    expect(windows.focused).toStrictEqual([31])
    expect(windows.sent).toStrictEqual([])
  })
})
