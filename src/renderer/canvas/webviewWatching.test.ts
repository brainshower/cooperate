// @vitest-environment jsdom
// =============================================================================
// The host's half of a guest page on a watching screen (Always-On Server Fixes
// REQ-012 AC3, REQ-014; Test Plan T-I-23.3.15). The frame tells its page when
// the screen starts and stops watching (and again on each load), with the chords
// that pass; a refused gesture the page reports flashes the strip. The page's
// half is src/preload/guestWatching.test.ts.
// =============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REFUSED_INPUT_CHANNEL, WATCHING_CHANNEL, bindWebviewWatching } from './webviewWatching'
import { useAppStore } from '../stores/appStore'
import { resetWorkspaceControlForTests, useControlStore, WHEEL_GESTURE_GAP_MS } from '../lib/workspace/workspaceControl'

const ROOT = '/tmp/guest-ws'

function fakeGuest() {
  const target = new EventTarget()
  const send = vi.fn()
  return {
    send,
    addEventListener: (type: string, listener: (event: Event) => void) => target.addEventListener(type, listener),
    removeEventListener: (type: string, listener: (event: Event) => void) => target.removeEventListener(type, listener),
    emit: (type: string, fields: Record<string, unknown> = {}) => target.dispatchEvent(Object.assign(new Event(type), fields)),
    told: () => send.mock.calls.filter(call => call[0] === WATCHING_CHANNEL).map(call => call[1] as { watching: boolean; pass: unknown[] }),
  }
}

beforeEach(() => {
  resetWorkspaceControlForTests()
  useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'w', rootPath: ROOT, panels: {} } as never], selectedWorkspaceId: 'ws-1' })
})
afterEach(() => { resetWorkspaceControlForTests() })

describe('T-I-23.3.15 the frame tells its page and flashes on a report', () => {
  it('tells the page once on bind, again when watching starts (with passing chords) and stops, and on each load', () => {
    const guest = fakeGuest()
    const unbind = bindWebviewWatching(guest, 'ws-1')
    expect(guest.told()).toStrictEqual([expect.objectContaining({ watching: false, pass: [] })])
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    expect(guest.told()).toHaveLength(2)
    expect(guest.told()[1].watching).toBe(true)
    expect(guest.told()[1].pass.length).toBeGreaterThan(0)
    // A store change that doesn't change watching sends nothing.
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: true })
    expect(guest.told()).toHaveLength(2)
    guest.emit('dom-ready')
    expect(guest.told()).toHaveLength(3)
    useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
    expect(guest.told()[3].watching).toBe(false)
    unbind()
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    expect(guest.told()).toHaveLength(4)
  })

  it('a refused gesture the page reports flashes the strip; any other message doesn\'t', () => {
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    const guest = fakeGuest()
    const unbind = bindWebviewWatching(guest, 'ws-1')
    guest.emit('ipc-message', { channel: 'cate-something-else' })
    expect(useControlStore.getState().nudge).toBeNull()
    guest.emit('ipc-message', { channel: REFUSED_INPUT_CHANNEL })
    expect(useControlStore.getState().nudge).toMatchObject({ rootPath: ROOT, count: 1 })
    unbind()
  })

  it('a page not yet attached (send throws) is told on its load instead', () => {
    const guest = fakeGuest()
    guest.send.mockImplementationOnce(() => { throw new Error('not attached') })
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    const unbind = bindWebviewWatching(guest, 'ws-1')
    guest.emit('dom-ready')
    expect(guest.told().at(-1)?.watching).toBe(true)
    unbind()
  })

  // REQ-013 AC5, final (Matt's ruling, 2026-12-11; GAP-025): a local browser panel's
  // page is told the wheel gap, so its preload refuses the wheel; other pages aren't.
  it('a browser page is told the wheel gap each time; an extension page or artifact frame is not', () => {
    const browser = fakeGuest()
    const other = fakeGuest()
    const unbindBrowser = bindWebviewWatching(browser, 'ws-1', { refuseWheel: true })
    const unbindOther = bindWebviewWatching(other, 'ws-1')
    useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
    browser.emit('dom-ready')
    expect(browser.told().map(state => (state as { wheelGap?: number }).wheelGap)).toStrictEqual([WHEEL_GESTURE_GAP_MS, WHEEL_GESTURE_GAP_MS, WHEEL_GESTURE_GAP_MS])
    expect(WHEEL_GESTURE_GAP_MS).toBe(300)
    expect(other.told().every(state => !('wheelGap' in state))).toBe(true)
    unbindBrowser(); unbindOther()
  })
})

