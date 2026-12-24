// Control through the server app's services for joined screens (Always-On Server
// Phase B, REQ-020 AC1–AC4, REQ-021 AC1–AC3; Spec §7.4). Test Plan §4.5.2–§4.5.3:
// always-on-server
//
// T-I-23.2.23: each screen's services (createScreenServices) with the REAL control
// and layout model: joining takes control, a screen gone hands it on (the server
// window, else nobody), the screen not in control has its layout changes, prompts
// and terminal typing refused, the agent's own changes (main's) still apply, and
// every screen is told what to show. Step 17b: a screen not in control starts no
// new chat and no terminal, and resizes or ends none; this app's window on a joined
// workspace closing (the app running on) passes control on, and showing it again
// takes it back (REQ-021, Spec §7.4 rule 3 "window closed").

import { describe, expect, it, vi, test } from 'vitest'
import { CONTROL_CHANGED } from '../../shared/ipc-channels'
import type { LayoutIntent } from '../../shared/layoutIntents'
import type { ProjectWorkspaceFile } from '../../shared/types'
import { createLayoutModel } from '../workspaceModel/model'
import { createWorkspaceControl, SERVER_SCREEN } from '../workspaceModel/control'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { screenRuntime } from './screenRuntime'
import { createJoinedWindowWatch } from './joinedControl'
import type { ServeEvent, Runtime } from '../runtime/types'

const FOLDER = '/tmp/control-served-folder'

function harness(serverShows: boolean) {
  const shows = { value: serverShows }
  const files = new Map<string, ProjectWorkspaceFile | null>()
  const layout = createLayoutModel({
    async update(folder, change) {
      const next = change(files.get(folder) ?? null)
      if (next) files.set(folder, next)
    },
  })
  const control = createWorkspaceControl({ serverShows: () => shows.value, serverName: () => 'home-mac' })
  const chats = { prompt: vi.fn(async () => true), steer: vi.fn(async () => true), create: vi.fn(async () => {}), callerForPanel: vi.fn((_panelId: string): { workspaceId: string } | undefined => undefined) }
  const deps = {
    chats,
    layout,
    control,
    workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
  } as unknown as ServedDeps
  let slot = 0
  const join = (screenId: string, name: string) => {
    const services = createScreenServices({ screenId, slot: ++slot, name, kind: 'computer', folder: FOLDER }, deps)
    const events: ServeEvent[] = []
    void services.subscribe(event => events.push(event))
    return { services, events, last: () => events.filter(e => e.channel === CONTROL_CHANGED).at(-1)?.args[0] }
  }
  return { shows, layout, control, chats, files, join }
}

const OPEN: LayoutIntent[] = [{ op: 'panel.put', panelId: 'p1', ref: { type: 'terminal', title: 'Terminal' } as never }]

describe('T-I-23.2.23 control through the served screens', () => {
  it('joining takes control; the screen not in control has its layout change refused, the one in control applies (REQ-020 AC1, AC2)', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    expect(h.control.holder(FOLDER)).toBe('laptop')
    expect(laptop.last()).toStrictEqual({ inControl: true, holderName: null, lost: false })
    const tablet = h.join('tablet', 'Other Laptop')
    // The newer screen holds control; the first one watches, named by the other's computer name.
    expect(laptop.last()).toStrictEqual({ inControl: false, holderName: 'Other Laptop', lost: false })
    const refused = await laptop.services.call('layout', 'apply', [OPEN, 'view-1']) as { ok: boolean; error?: { code?: string } }
    expect(refused.ok).toBe(false)
    expect(refused.error?.code).toBe('not-in-control')
    expect(h.files.get(FOLDER)).toBeUndefined()
    const applied = await tablet.services.call('layout', 'apply', [OPEN, 'view-2']) as { ok: boolean }
    expect(applied.ok).toBe(true)
    expect(h.files.get(FOLDER)?.panels?.p1).toBeTruthy()
  })

  it('control moved away before the screen sent what it opened in control: its handover applies, once; a second, or a plain change, is refused', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    h.control.take(FOLDER, SERVER_SCREEN)
    const plain = await laptop.services.call('layout', 'apply', [OPEN, 'view-1']) as { ok: boolean; error?: { code?: string } }
    expect(plain.error?.code).toBe('not-in-control')
    const handed = await laptop.services.call('layout', 'apply', [OPEN, 'view-1', false, 'handover']) as { ok: boolean }
    expect(handed.ok).toBe(true)
    expect(h.files.get(FOLDER)?.panels?.p1).toBeTruthy()
    const again = await laptop.services.call('layout', 'apply', [[{ op: 'panel.remove', panelId: 'p1' }], 'view-1', false, 'handover']) as { ok: boolean; error?: { code?: string } }
    expect(again.error?.code).toBe('not-in-control')
    expect(h.files.get(FOLDER)?.panels?.p1).toBeTruthy()
  })

  it('a screen that lost control to another joining hands over too; the one in control sends as it always does', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    const tablet = h.join('tablet', 'Other Laptop')
    const own = await tablet.services.call('layout', 'apply', [OPEN, 'view-2', false, 'handover']) as { ok: boolean }
    expect(own.ok, 'the holder\'s change goes as any change').toBe(true)
    const handed = await laptop.services.call('layout', 'apply', [[{ op: 'panel.remove', panelId: 'p1' }], 'view-1', false, 'handover']) as { ok: boolean }
    expect(handed.ok).toBe(true)
    expect(h.files.get(FOLDER)?.panels?.p1).toBeUndefined()
  })

  it('the agent’s own change (main’s) applies whoever is in control (REQ-020 AC4)', async () => {
    const h = harness(true)
    h.join('laptop', 'Work Laptop')
    h.control.take(FOLDER, SERVER_SCREEN)
    await h.layout.change(FOLDER, current => ({ ...(current ?? { version: 1, name: '', color: '' }), panels: { agent: { type: 'terminal', title: 'Agent’s' } as never } }))
    expect(h.files.get(FOLDER)?.panels?.agent).toBeTruthy()
  })

  it('a screen not in control can’t prompt a chat or type into a terminal (REQ-020 AC2)', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    h.control.take(FOLDER, SERVER_SCREEN)
    const prompt = await laptop.services.call('chat', 'prompt', ['cate-direct:c1', 'hello']) as { ok: boolean; error?: { code?: string } }
    expect(prompt.error?.code).toBe('not-in-control')
    expect(h.chats.prompt).not.toHaveBeenCalled()
    const write = vi.fn()
    const backEnd = { process: { write } } as unknown as Runtime
    const runtime = screenRuntime(() => backEnd, { slot: 1, backEndScope: 'local', folder: FOLDER, services: laptop.services, mayType: () => laptop.services.mayChange!() }).runtime
    runtime.process.write('pty-1', 'ls\n')
    expect(write).not.toHaveBeenCalled()
    // Taken back: typing reaches the terminal.
    await laptop.services.call('control', 'take', [])
    runtime.process.write('pty-1', 'ls\n')
    expect(write).toHaveBeenCalledWith('pty-1', 'ls\n')
  })

  it('take control moves it at once; the screen that had it is told it lost it (REQ-020 AC3)', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    h.control.take(FOLDER, SERVER_SCREEN)
    expect(laptop.last()).toStrictEqual({ inControl: false, holderName: 'home-mac', holderIsServer: true, lost: true })
    const answer = await laptop.services.call('control', 'take', []) as { ok: boolean; value: unknown }
    expect(answer.value).toStrictEqual({ inControl: true, holderName: null, lost: false })
    expect(h.control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: false, holderName: 'Work Laptop', lost: true })
  })

  it('the screen in control gone: the server window gets control and its notice goes (REQ-021 AC1)', () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    expect(h.control.view(FOLDER, SERVER_SCREEN).inControl).toBe(false)
    laptop.services.release()
    expect(h.control.holder(FOLDER)).toBe(SERVER_SCREEN)
    expect(h.control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: true, holderName: null, lost: false })
  })

  it('no window open: when the last screen goes nobody is in control (REQ-021 AC2); it rejoins and takes control (AC3)', () => {
    const h = harness(false)
    const first = h.join('laptop-1', 'Work Laptop')
    first.services.release()
    expect(h.control.holder(FOLDER)).toBeNull()
    const again = h.join('laptop-2', 'Work Laptop')
    expect(h.control.holder(FOLDER)).toBe('laptop-2')
    expect(again.last()).toStrictEqual({ inControl: true, holderName: null, lost: false })
  })

  it('a screen’s first layout (nothing saved yet) is taken even before control is settled; only if empty', async () => {
    const h = harness(false)
    const laptop = h.join('laptop', 'Work Laptop')
    h.join('tablet', 'Other Laptop')
    const seeded = await laptop.services.call('layout', 'apply', [OPEN, 'view-1', true]) as { ok: boolean; value: unknown }
    expect(seeded.ok).toBe(true)
    expect(h.files.get(FOLDER)?.panels?.p1).toBeTruthy()
  })

  it('a screen not in control starts no new chat; it still shows a chat that runs or one started elsewhere a moment before (REQ-020 AC2)', async () => {
    vi.useFakeTimers()
    try {
      const h = harness(true)
      const laptop = h.join('laptop', 'Work Laptop')
      h.control.take(FOLDER, SERVER_SCREEN)
      const asked = laptop.services.call('chat', 'create', [{ panelId: 'cate-direct:new' }]) as Promise<{ ok: boolean; value: { ok: boolean; code?: string } }>
      await vi.advanceTimersByTimeAsync(2_200)
      expect((await asked).value).toMatchObject({ ok: false, code: 'not-in-control' })
      expect(h.chats.create).not.toHaveBeenCalled()
      // A saved chat to show: shown.
      const saved = await laptop.services.call('chat', 'create', [{ panelId: 'cate-direct:old', sessionFile: `${FOLDER}/.cooperate/s.jsonl` }]) as { value: { ok: boolean } }
      expect(saved.value.ok).toBe(true)
      // Started by the screen in control while this one asked: shown.
      const racing = laptop.services.call('chat', 'create', [{ panelId: 'cate-direct:race' }]) as Promise<{ value: { ok: boolean } }>
      h.chats.callerForPanel.mockImplementation((id: string) => id === 'cate-direct:race' ? { workspaceId: 'ws-1' } : undefined)
      await vi.advanceTimersByTimeAsync(300)
      expect((await racing).value.ok).toBe(true)
      expect(h.chats.create).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a screen not in control starts, resizes and ends no terminal; in control again it does (REQ-020 AC2)', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    h.control.take(FOLDER, SERVER_SCREEN)
    const create = vi.fn(async (options: { id: string }) => ({ id: options.id, pid: 1 }))
    const resize = vi.fn()
    const kill = vi.fn()
    const backEnd = { process: { create, resize, kill, write: vi.fn() } } as unknown as Runtime
    const runtime = screenRuntime(() => backEnd, { slot: 1, backEndScope: 'local', folder: FOLDER, services: laptop.services, mayType: () => laptop.services.mayChange!() }).runtime
    await expect(runtime.process.create({ cwd: FOLDER } as never, () => {}, () => {})).rejects.toMatchObject({ code: 'not-in-control' })
    runtime.process.resize('pty-1', 80, 24)
    runtime.process.kill('pty-1')
    expect(create).not.toHaveBeenCalled()
    expect(resize).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
    await laptop.services.call('control', 'take', [])
    runtime.process.resize('pty-1', 80, 24)
    expect(resize).toHaveBeenCalledWith('pty-1', 80, 24)
    await runtime.process.create({ cwd: FOLDER } as never, () => {}, () => {})
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('the joining copy\'s window closes, the app running on: control passes to the server window; a window showing it again takes it back (REQ-021)', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Work Laptop')
    const shown = { value: true }
    const watch = createJoinedWindowWatch({
      joinedRoots: () => ['server://joined/folder'],
      shown: () => shown.value,
      tell: (_root, method) => laptop.services.call('control', method, []),
    })
    expect(h.control.holder(FOLDER)).toBe('laptop')
    // Its last panel closed in a window still open: it keeps control.
    shown.value = false
    watch.windowsChanged()
    await Promise.resolve()
    expect(h.control.holder(FOLDER)).toBe('laptop')
    // The window closes.
    watch.windowClosed()
    await vi.waitFor(() => expect(h.control.holder(FOLDER)).toBe(SERVER_SCREEN))
    expect(h.control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: true, holderName: null, lost: false })
    // A window on it again: it takes control, as joining does.
    shown.value = true
    watch.windowsChanged()
    await vi.waitFor(() => expect(h.control.holder(FOLDER)).toBe('laptop'))
  })
})

// T-I-23.3.29 (part) — each screen's unsaved edits through the served `control` service (Always-On
// Server Fixes REQ-017, GAP-039), with the REAL control: a screen tells the server which editor
// panels hold unsaved edits there (watching or not); another screen and the server window find
// them, named by the screen's computer; saved (an empty report) or the screen gone, they go.
describe('T-I-23.3.29 unsaved edits through the served screens', () => {
  const ok = (answer: unknown) => answer as { ok: boolean; value?: unknown; error?: { code?: string } }

  it('a watching screen\'s report reaches the server window and the screen in control; it is never told its own; saved or gone, nothing is left', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Made-up Laptop')
    const tablet = h.join('tablet', 'Made-up Tablet')
    // The laptop watches (the tablet joined later and holds control): its report still goes through.
    expect(h.control.holder(FOLDER)).toBe('tablet')
    expect(ok(await laptop.services.call('control', 'unsaved', ['window-1', ['editor-a']])).ok).toBe(true)
    expect(ok(await tablet.services.call('control', 'unsavedElsewhere', [['editor-a', 'editor-b']])).value).toStrictEqual([{ name: 'Made-up Laptop', panelIds: ['editor-a'] }])
    expect(h.control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([{ name: 'Made-up Laptop', panelIds: ['editor-a'] }])
    expect(ok(await laptop.services.call('control', 'unsavedElsewhere', [['editor-a']])).value).toStrictEqual([])
    // Saved there: an empty report.
    await laptop.services.call('control', 'unsaved', ['window-1', []])
    expect(ok(await tablet.services.call('control', 'unsavedElsewhere', [['editor-a']])).value).toStrictEqual([])
    // Edits again, then the screen goes: they go with it.
    await laptop.services.call('control', 'unsaved', ['window-1', ['editor-a']])
    laptop.services.release()
    expect(ok(await tablet.services.call('control', 'unsavedElsewhere', [['editor-a']])).value).toStrictEqual([])
  })

  it('the server window\'s own report reaches a joined screen, marked as the server\'s', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Made-up Laptop')
    h.control.reportUnsaved(FOLDER, SERVER_SCREEN, '3', ['editor-a'])
    expect(ok(await laptop.services.call('control', 'unsavedElsewhere', [['editor-a']])).value).toStrictEqual([{ name: 'home-mac', isServer: true, panelIds: ['editor-a'] }])
  })

  it('a report or question with anything but panel ids is refused, and nothing is kept', async () => {
    const h = harness(true)
    const laptop = h.join('laptop', 'Made-up Laptop')
    expect(ok(await laptop.services.call('control', 'unsaved', [7, ['editor-a']])).error?.code).toBe('bad-args')
    expect(ok(await laptop.services.call('control', 'unsaved', ['window-1', 'editor-a'])).error?.code).toBe('bad-args')
    expect(ok(await laptop.services.call('control', 'unsavedElsewhere', ['editor-a'])).error?.code).toBe('bad-args')
    expect(h.control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([])
  })
})

test('T-I-015 a second joined controller can move a fitted section with its lock, with no replay after reconnect', async () => {
  const h = harness(true)
  const y = 225 / 7
  const top = y - 68
  const member = {
    id: 'n', origin: { x: 24, y }, size: { width: 400, height: 300 }, isPinned: true,
    zOrder: 1, creationIndex: 1, dockLayout: { type: 'tabs' as const, id: 'tabs', panelIds: ['p1'], activeIndex: 0 },
  }
  const frame = {
    id: 's', name: 'Draft', appearance: 'outline' as const, colorKey: 'teal' as const,
    bounds: { x: 0, y: top - 12, w: 448, h: 404 }, memberNodeIds: ['n'],
  }
  h.files.set(FOLDER, {
    version: 1, name: 'Work', color: '',
    canvases: { c: { id: 'c', canvasNodes: { n: member }, sections: [frame], zoomLevel: 0.7, viewportOffset: { x: 34, y: 0 } } },
  })
  const first = h.join('first', 'First')
  const second = h.join('second', 'Second')
  await first.services.call('control', 'take', [])
  const sectionAt = (y: number): LayoutIntent => ({
    op: 'sections.set', canvasId: 'c', sections: [{ ...frame, bounds: { ...frame.bounds, y, h: 392 } }],
  })
  const send = (copy: typeof first, intents: LayoutIntent[], seq: number) =>
    copy.services.call('layout', 'apply', [JSON.parse(JSON.stringify(intents)), 'view', false, undefined, seq])
  await expect(send(first, [sectionAt(top)], 0)).resolves.toMatchObject({ ok: true, value: 1 })
  await second.services.call('control', 'take', [])
  const moved = top - 77 / 0.3
  const origin = { x: 24, y: y + (moved - top) }
  const change: LayoutIntent[] = [sectionAt(moved), { op: 'node.put', canvasId: 'c', node: { ...member, origin } }]
  await expect(send(first, change, 1)).resolves.toMatchObject({ ok: false })
  await expect(send(second, change, 1)).resolves.toMatchObject({ ok: true, value: 2 })
  // A geometrically valid return move based on the old revision must still fail.
  const stale: LayoutIntent[] = [sectionAt(top), { op: 'node.put', canvasId: 'c', node: member }]
  await expect(send(second, stale, 1)).resolves.toMatchObject({ value: null })
  second.services.release()
  const fresh = h.join('fresh', 'Reconnected')
  await expect(fresh.services.call('layout', 'snapshot', [])).resolves.toMatchObject({
    ok: true, value: { seq: 2, layout: { canvases: { c: {
      zoomLevel: 0.7, viewportOffset: { x: 34, y: 0 },
      sections: [{ bounds: { y: moved, h: 392 }, memberNodeIds: ['n'] }],
      canvasNodes: { n: { origin, isPinned: true } },
    } } } },
  })
})
