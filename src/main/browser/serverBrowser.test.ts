// Browser panels of a joined workspace run on the server (Always-On Server
// Phase B, REQ-023 AC1, AC2, AC6; REQ-020 for input; Build Spec C-17 "can't run").
// Test Plans: always-on-server §4.6.1, always-on-server-fixes §4.5.1
//
// T-I-23.2.24: through each screen's services (createScreenServices) with the
// served browsers and a stand-in page maker: a panel opened from a screen runs
// here, once, whoever opens it; it survives the screen leaving; a second screen
// gets the same page; the screen not in control has input and navigation
// refused; a removed panel's page closes; a server that can't make pages
// answers `cant-run` and Try Again makes it once it can.
// T-I-23.2.40 (Matt, 2026-12-08): the can't-run answer.
// Build Spec C-17: the agent's cursor on a hosted page (agentCursorBus.ts, as
// agent-browser publishes it) goes to the joined screens showing that page only.
// T-U-23.3.12 (Always-On Server Fixes REQ-010 AC3, AC5; Test Plan §4.5.1): a rejoined
// screen is a new one: its refresh is refused not-open, and its open joins the
// running page without navigating or reloading it.

import { describe, expect, it, test } from 'vitest'
import { createWorkspaceControl, SERVER_SCREEN } from '../workspaceModel/control'
import { createScreenServices, type ServedDeps } from '../serve/chatsServed'
import type { ServeEvent } from '../runtime/types'
import { createServedBrowsers, SERVE_BROWSER_EVENT } from './serverBrowser'
import { fakeServedPages } from './fakeServedPages'
import { onAgentCursor, publishAgentCursor } from './agentCursorBus'

const FOLDER = '/tmp/served-browser-folder'

function harness(opts: { cantRun?: () => boolean; made?: () => Promise<void> } = {}) {
  const pages = fakeServedPages(opts)
  const browsers = createServedBrowsers(pages)
  const control = createWorkspaceControl({ serverShows: () => true, serverName: () => 'home-mac' })
  const deps = {
    chats: { callerForPanel: () => undefined },
    control,
    browsers,
    workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
  } as unknown as ServedDeps
  let slot = 0
  const join = (screenId: string) => {
    const services = createScreenServices({ screenId, slot: ++slot, name: screenId, kind: 'computer', folder: FOLDER }, deps)
    const events: ServeEvent[] = []
    void services.subscribe(event => events.push(event))
    const call = (method: string, ...args: unknown[]) => services.call('browser', method, args) as Promise<{ ok: boolean; value?: unknown; error?: { code?: string } }>
    const pictures = () => events.filter(e => e.channel === SERVE_BROWSER_EVENT && (e.args[0] as { kind: string }).kind === 'picture')
    return { services, events, call, pictures }
  }
  return { pages, browsers, control, join }
}

const OPEN = { url: 'http://127.0.0.1:9/page.html', jar: 'authenticated', width: 800, height: 600, scale: 1, visible: true }
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('T-I-23.2.24 browser panels of a joined workspace run on the server', () => {
  it('two screens restoring one panel share the initial load and retry events', async () => {
    const h = harness()
    const screens = [h.join('laptop'), h.join('other')]
    await Promise.all(screens.map(screen => screen.call('open', 'b1', { ...OPEN, restoring: true })))
    expect(h.pages.pages).toHaveLength(1)
    const page = h.pages.pages[0]
    expect(page.request).toMatchObject({ restoring: true, url: OPEN.url, jar: OPEN.jar })
    page.emit({ type: 'did-fail-load', errorCode: -7, isMainFrame: true, retryAttempt: 1 })
    for (const screen of screens) {
      expect(screen.events.map(event => event.args[0])).toContainEqual(expect.objectContaining({
        kind: 'event', event: expect.objectContaining({ retryAttempt: 1 }),
      }))
    }
  })

  it('a panel opened from a screen runs here, once, and keeps running when that screen leaves (REQ-023 AC1)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const opened = await laptop.call('open', 'b1', OPEN)
    expect(opened.ok).toBe(true)
    expect(opened.value).toMatchObject({ runsOn: 'server', state: { url: OPEN.url } })
    expect(h.pages.pages).toHaveLength(1)
    expect(h.pages.pages[0].request).toMatchObject({ folder: FOLDER, panelId: 'b1', jar: 'authenticated', url: OPEN.url })
    laptop.services.release()
    expect(h.pages.pages[0].closed).toBe(false)
    expect(h.browsers.pageOf(FOLDER, 'b1')).toBe(h.pages.pages[0])
  })

  it('a second screen gets the same page, never a second copy, and both get its pictures (REQ-023 AC2)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    const other = h.join('other')
    await laptop.call('open', 'b1', OPEN)
    await other.call('open', 'b1', { ...OPEN, url: 'http://elsewhere.invalid/' })
    expect(h.pages.pages).toHaveLength(1)
    await settle()
    h.pages.pages[0].picture(Buffer.from('jpeg-1'))
    expect(laptop.pictures()).toHaveLength(1)
    expect(other.pictures()).toHaveLength(1)
    expect(Buffer.from(laptop.pictures()[0].bin!).toString()).toBe('jpeg-1')
  })

  it('the page’s own events reach the screen; the page is sized to the panel of the screen in control', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    await laptop.call('open', 'b1', OPEN)
    h.pages.pages[0].emit({ type: 'page-title-updated', title: 'Hello' })
    expect(laptop.events.some(e => e.channel === SERVE_BROWSER_EVENT && (e.args[0] as { kind: string; event?: { title?: string } }).event?.title === 'Hello')).toBe(true)
    await laptop.call('layout', 'b1', { width: 500, height: 400, visible: true })
    expect(h.pages.pages[0].size).toStrictEqual({ width: 500, height: 400 })
  })

  it('the screen not in control has input and navigation refused, and doesn’t size the page (REQ-020 AC2)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    await laptop.call('open', 'b1', OPEN)
    h.control.take(FOLDER, SERVER_SCREEN)
    const click = await laptop.call('input', 'b1', { type: 'mouse', action: 'down', x: 10, y: 10 })
    expect(click.error?.code).toBe('not-in-control')
    const go = await laptop.call('command', 'b1', { op: 'loadURL', url: 'http://127.0.0.1:9/other' })
    expect(go.error?.code).toBe('not-in-control')
    await laptop.call('layout', 'b1', { width: 300, height: 200, visible: true })
    expect(h.pages.pages[0].size).toStrictEqual({ width: 800, height: 600 })
    expect(h.pages.pages[0].inputs).toStrictEqual([])
    expect(h.pages.pages[0].commands).toStrictEqual([])
    // Reading the state and copying the selection change nothing: allowed.
    expect((await laptop.call('command', 'b1', { op: 'getState' })).ok).toBe(true)
    h.pages.pages[0].selectionText = 'copied'
    expect((await laptop.call('copy', 'b1')).value).toBe('copied')
    // In control again: input reaches the page.
    await laptop.services.call('control', 'take', [])
    expect((await laptop.call('input', 'b1', { type: 'text', text: 'hi' })).ok).toBe(true)
    expect(h.pages.pages[0].inputs).toStrictEqual([{ type: 'text', text: 'hi' }])
  })

  it('a panel removed from the workspace closes its page; a panel never opened can’t be driven', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    await laptop.call('open', 'b1', OPEN)
    h.browsers.closePanel(FOLDER, 'b1')
    expect(h.pages.pages[0].closed).toBe(true)
    const stray = await laptop.call('input', 'b2', { type: 'text', text: 'x' })
    expect(stray.ok).toBe(false)
  })

  it('T-I-23.2.40 a server that can’t make pages answers can’t-run; Try Again makes the page once it can (Matt, 2026-12-08)', async () => {
    let broken = true
    const h = harness({ cantRun: () => broken })
    const laptop = h.join('laptop')
    const failed = await laptop.call('open', 'b1', OPEN)
    expect(failed.ok).toBe(false)
    expect(failed.error?.code).toBe('cant-run')
    broken = false
    const again = await laptop.call('open', 'b1', OPEN)
    expect(again.ok).toBe(true)
    expect(h.pages.pages).toHaveLength(1)
  })

  it('the agent’s page made with nobody there is the page a screen joining later shows (REQ-023 AC4; step 18b)', async () => {
    const h = harness()
    const page = await h.browsers.hosted({ folder: FOLDER, panelId: 'agent-page', jar: 'research', url: OPEN.url, width: 1280, height: 800 })
    expect(h.pages.pages).toHaveLength(1)
    expect(h.browsers.hasPages(FOLDER)).toBe(true)
    expect(h.browsers.panelsOf(FOLDER)).toStrictEqual(['agent-page'])
    const laptop = h.join('laptop')
    expect((await laptop.call('open', 'agent-page', OPEN)).ok).toBe(true)
    // One page: the screen got the agent's, not a second one.
    expect(h.pages.pages).toHaveLength(1)
    expect(h.browsers.pageOf(FOLDER, 'agent-page')).toBe(page)
  })

  it('the server’s own window is a screen of the same page: told its web contents, its navigation never refused, its input only in control (step 18b)', async () => {
    const h = harness()
    const laptop = h.join('laptop')
    expect((await laptop.call('open', 'b1', OPEN)).value).not.toHaveProperty('contentsId')
    // The laptop holds control; the server window is one more screen of the page.
    const events: unknown[] = []
    const local = h.browsers.forScreen({ screenId: 'window:1', folder: FOLDER, local: true }, event => events.push(event), () => h.control.allows(FOLDER, SERVER_SCREEN))
    const opened = await local.call('open', ['b1', OPEN]) as { contentsId?: number }
    expect(opened.contentsId).toBe(h.pages.pages[0].contentsId)
    expect(h.pages.pages).toHaveLength(1)
    // The agent's command it draws goes whoever is in control (REQ-020 AC4).
    await local.call('command', ['b1', { op: 'loadURL', url: 'http://127.0.0.1:9/next.html' }])
    expect(h.pages.pages[0].commands).toStrictEqual([{ op: 'loadURL', url: 'http://127.0.0.1:9/next.html' }])
    // A person's input there is refused while the laptop holds control.
    await expect(local.call('input', ['b1', { type: 'text', text: 'x' }])).rejects.toMatchObject({ code: 'not-in-control' })
    expect(h.pages.pages[0].inputs).toStrictEqual([])
    // A joined screen not in control has its navigation refused, as before.
    await h.control.take(FOLDER, SERVER_SCREEN)
    expect((await laptop.call('command', 'b1', { op: 'reload' })).error?.code).toBe('not-in-control')
  })

  it('a panel closed while its page is still being made leaves no page behind (no orphans; step 18b)', async () => {
    let finish: () => void = () => {}
    const made = new Promise<void>(resolve => { finish = resolve })
    const h = harness({ made: () => made })
    const laptop = h.join('laptop')
    const opening = laptop.call('open', 'b1', OPEN)
    await settle()
    h.browsers.closePanel(FOLDER, 'b1')
    finish()
    expect((await opening).ok).toBe(false)
    expect(h.pages.pages).toHaveLength(1)
    expect(h.pages.pages[0].closed).toBe(true)
    expect(h.browsers.count()).toBe(0)
    expect(h.browsers.hasPages(FOLDER)).toBe(false)
    // Opened again later, it is made afresh.
    expect((await laptop.call('open', 'b1', OPEN)).ok).toBe(true)
    expect(h.browsers.count()).toBe(1)
  })

  it('the agent’s cursor on a page goes to the joined screens showing it, without its label; not to the server’s own window, another page’s screens or a screen that left; a person’s input takes it away (C-17)', async () => {
    const h = harness()
    const stop = onAgentCursor((contentsId, cursor) => h.browsers.agentCursor(contentsId, cursor))
    try {
      const laptop = h.join('laptop')
      const other = h.join('other')
      const late = h.join('late')
      await laptop.call('open', 'b1', OPEN)
      await late.call('open', 'b1', OPEN)
      await other.call('open', 'b2', OPEN)
      const localEvents: Array<{ channel: string; args: unknown[] }> = []
      const local = h.browsers.forScreen({ screenId: 'window:1', folder: FOLDER, local: true }, event => localEvents.push(event), () => true)
      await local.call('open', ['b1', OPEN])
      late.services.release()
      const cursors = (events: Array<{ channel: string; args: unknown[] }>) => events.filter(e => e.channel === SERVE_BROWSER_EVENT && (e.args[0] as { kind: string }).kind === 'cursor').map(e => e.args[0])
      publishAgentCursor(h.pages.pages[0].contentsId!, { kind: 'click', x: 120, y: 48, rect: [100, 40, 60, 20], label: 'type "secret" into #password' } as never)
      expect(cursors(laptop.events)).toStrictEqual([{ panelId: 'b1', kind: 'cursor', cursor: { kind: 'click', x: 120, y: 48, rect: [100, 40, 60, 20] } }])
      expect(JSON.stringify(laptop.events)).not.toContain('secret')
      expect(cursors(other.events)).toStrictEqual([])
      expect(cursors(late.events)).toStrictEqual([])
      expect(cursors(localEvents)).toStrictEqual([])
      // A person's input on the page takes the cursor away from every screen, once.
      await local.call('input', ['b1', { type: 'mouse', action: 'down', x: 1, y: 1 }])
      await local.call('input', ['b1', { type: 'mouse', action: 'up', x: 1, y: 1 }])
      const done = { panelId: 'b1', kind: 'cursor', cursor: { kind: 'done' } }
      expect(cursors(laptop.events).slice(1)).toStrictEqual([done])
      expect(cursors(localEvents)).toStrictEqual([done])
    } finally {
      stop()
    }
  })
})

describe('T-U-23.3.12 a screen that joins again (Always-On Server Fixes REQ-010)', () => {
  it('a new screen id\'s refresh is refused not-open; its open joins the page, gets its pictures, and doesn\'t navigate or reload it', async () => {
    const h = harness()
    const before = h.join('laptop')
    await before.call('open', 'b1', OPEN)
    before.services.release()
    const again = h.join('laptop-again')
    const refreshed = await again.call('refresh', 'b1')
    expect(refreshed.ok).toBe(false)
    expect(refreshed.error?.code).toBe('not-open')
    const opened = await again.call('open', 'b1', { ...OPEN, url: 'http://127.0.0.1:9/elsewhere.html' })
    expect(opened.ok).toBe(true)
    expect(h.pages.pages).toHaveLength(1)
    expect(h.pages.pages[0].request.url).toBe(OPEN.url)
    expect(h.pages.pages[0].commands).toStrictEqual([])
    await settle()
    h.pages.pages[0].picture(Buffer.from('jpeg-after'))
    expect(again.pictures()).toHaveLength(1)
    expect(before.pictures()).toHaveLength(0)
    expect((await again.call('refresh', 'b1')).ok).toBe(true)
  })
})


test('T-I-23.2.54 native layout sizes the laptop stream only for the current page and preserves input ownership', async () => {
  const h = harness()
  const laptop = h.join('laptop')
  await laptop.call('open', 'b1', OPEN)
  const page = h.pages.pages[0]
  await h.control.take(FOLDER, SERVER_SCREEN)
  h.browsers.nativeSize(FOLDER, 'b1', page, 640, 480, 2)
  await settle()
  await laptop.call('layout', 'b1', OPEN)
  expect(page.picture(Buffer.from('native'))).toBe(true)
  expect(laptop.pictures().at(-1)?.args[0]).toMatchObject({ width: 640, height: 480 })
  expect((await laptop.call('input', 'b1', { type: 'text', text: 'x' })).error?.code).toBe('not-in-control')
  h.browsers.closePanel(FOLDER, 'b1')
  await laptop.call('open', 'b1', OPEN)
  h.browsers.nativeSize(FOLDER, 'b1', page, 400, 300, 1)
  await settle()
  h.pages.pages[1].picture(Buffer.from('replacement'))
  expect(laptop.pictures().at(-1)?.args[0]).toMatchObject({ width: 1280, height: 800 })
  laptop.services.release()
})
