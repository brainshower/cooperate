// Extensions REQ-014 (Build Spec C-18): opening an item's panel — beside the
// caller, never twice, and without taking focus unless the user asked.
// Test Plan: remote-works-like-local §4.1.3
import { beforeEach, describe, expect, it, vi } from 'vitest'

type PanelRow = { id: string; type: string; extensionId?: string; extensionItemId?: string; extensionRecordId?: string; placementGroupId?: string }
const h = vi.hoisted(() => ({
  panels: {} as Record<string, { id: string; type: string; extensionId?: string; extensionItemId?: string; extensionRecordId?: string; placementGroupId?: string }>,
  remote: [] as Array<{ panelId: string; workspaceId: string; type: string; extensionId?: string; extensionItemId?: string; ownerWindowId?: number }>,
  unplaced: new Set<string>(),
  /** The chat each agent works in. */
  actorTargets: {} as Record<string, string>,
  active: null as string | null,
  entries: [] as Array<{ manifest: { id: string; panels: Array<{ id: string }> } }>,
  createExtensionPanel: vi.fn(),
  setPanelExtensionRecord: vi.fn(),
  reveal: vi.fn(async (_ws: string, _panel: string, _options?: unknown) => true),
  pulse: vi.fn(),
  refresh: vi.fn(async () => undefined),
}))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({
  workspaces: [{ id: 'ws', panels: h.panels }], createExtensionPanel: h.createExtensionPanel, setPanelExtensionRecord: h.setPanelExtensionRecord,
}) } }))
vi.mock('../stores/windowPanelStore', () => ({ useWindowPanelStore: { getState: () => ({ panels: h.remote }) } }))
vi.mock('../stores/extensionsStore', () => ({ ensureExtensionsStarted: vi.fn(), extensionsFor: () => ({ kind: 'local', list: [] }), useExtensionsStore: { getState: () => ({ entries: h.entries, refresh: h.refresh }) } }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.reveal, resolvePanelLocation: (_ws: string, id: string) => (h.unplaced.has(id) ? null : { kind: 'dock' }) }))
vi.mock('../lib/activePanel', () => ({ getActivePanelId: () => h.active }))
vi.mock('../lib/workspace/resourceOpen', () => ({ pulseResourcePanel: h.pulse }))
vi.mock('../lib/workspace/fitShownPanel', () => ({ fitShownPanel: vi.fn() }))
vi.mock('./fitExtensionPanel', () => ({ fitExtensionPanel: vi.fn() }))
vi.mock('../lib/workspace/showItem', () => ({ frameShownRect: vi.fn() }))
vi.mock('../lib/workspace/besideOrigin', () => ({
  // As the real one: the caller's own panel when it has a place here, else the chat the agent works in.
  resolveOriginPanel: vi.fn(async (_ws: string, panelId?: string, actorId?: string) => panelId && h.panels[panelId] && !h.unplaced.has(panelId) ? panelId : actorId ? h.actorTargets[actorId] : undefined),
  // `beside: null` is the fallback: the canvas in view, or the active stack when there is no canvas.
  placementBesideOrigin: vi.fn((_ws: string, origin: string | undefined, type: string) => ({ beside: origin ?? null, type, focus: false })),
}))

import type { ExtensionOpenRequest } from '../../shared/extensionData'
import { placementBesideOrigin } from '../lib/workspace/besideOrigin'
import { fitExtensionPanel } from './fitExtensionPanel'
import { findExtensionItemPanel, openExtensionItemAsUser, openExtensionItemPanel, registerExtensionOpenRequests, showExtension } from './openExtensionItem'

const ITEM = 'itm_1a2b3c'
const request = (overrides: Partial<ExtensionOpenRequest> = {}): ExtensionOpenRequest => ({
  requestId: 'req-1', workspaceId: 'ws', extensionId: 'sticky-board', extensionPanelId: 'main', itemId: ITEM, itemName: 'Vendor renewal', recordId: null, focus: false, ...overrides,
})
const open: PanelRow = { id: 'board-panel', type: 'extension', extensionId: 'sticky-board', extensionItemId: ITEM }
const api = {
  contextWindowId: () => 1,
  extensionItem: vi.fn(),
  extensionItems: vi.fn(),
  extensionItemAction: vi.fn(),
  onExtensionOpenRequest: vi.fn(),
  onExtensionFrameTarget: vi.fn(() => () => {}),
  extensionOpenReply: vi.fn(),
}

beforeEach(() => {
  h.panels = { chat: { id: 'chat', type: 'cateAgent' }, terminal: { id: 'terminal', type: 'terminal' } }
  h.remote = []; h.unplaced = new Set(); h.actorTargets = {}; h.active = null
  h.entries = [{ manifest: { id: 'sticky-board', panels: [{ id: 'main' }, { id: 'side' }] } }]
  for (const mock of [h.createExtensionPanel, h.setPanelExtensionRecord, h.reveal, h.pulse, h.refresh, ...Object.values(api).filter(value => 'mockReset' in value)]) (mock as ReturnType<typeof vi.fn>).mockReset()
  vi.mocked(placementBesideOrigin).mockClear()
  vi.mocked(fitExtensionPanel).mockReset()
  h.createExtensionPanel.mockReturnValue('new-panel')
  h.reveal.mockResolvedValue(true)
  api.onExtensionFrameTarget.mockReturnValue(() => {})
  api.extensionItem.mockResolvedValue({ id: ITEM, name: 'Vendor renewal', kind: 'board', extension: 'sticky-board', savedIn: 'workspace', path: '', archived: false, missing: false, readOnly: null })
  api.extensionItems.mockResolvedValue([])
  api.extensionItemAction.mockResolvedValue({ ok: false, code: 'bad-args', message: 'not a single kind' })
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
})

describe('an agent opens an item', () => {
  it('fits the new or existing item using the same panel without taking focus', async () => {
    vi.mocked(fitExtensionPanel).mockResolvedValueOnce({ status: 'fitted', capped: false })
      .mockResolvedValueOnce({ status: 'already-fits', capped: false })
    const command = request({ originPanelId: 'chat', fit: true })
    await expect(openExtensionItemPanel(command)).resolves.toMatchObject({ panelId: 'new-panel', fit: { status: 'fitted', capped: false } })
    h.panels['new-panel'] = { ...open, id: 'new-panel' }
    await expect(openExtensionItemPanel(command)).resolves.toMatchObject({ alreadyOpen: true, fit: { status: 'already-fits' } })
    expect(fitExtensionPanel).toHaveBeenCalledWith('ws', 'new-panel', 'chat')
    expect(h.createExtensionPanel).toHaveBeenCalledOnce()
    expect(h.reveal).not.toHaveBeenCalled()
  })
  it('T-U-040 the panel opens beside the chat by placementBesideOrigin, named after the item, and does not take focus', async () => {
    await expect(openExtensionItemPanel(request({ originPanelId: 'chat' }))).resolves.toStrictEqual({ requestId: 'req-1', panelId: 'new-panel', alreadyOpen: false })
    expect(placementBesideOrigin).toHaveBeenCalledWith('ws', 'chat', 'extension')
    expect(h.createExtensionPanel).toHaveBeenCalledWith('ws', 'sticky-board', 'main', undefined, { beside: 'chat', type: 'extension', focus: false }, 'Vendor renewal', { itemId: ITEM, recordId: null })
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('T-U-040 an item whose panel is already open is revealed with a pulse, not opened twice, and focus does not move', async () => {
    h.panels = { ...h.panels, [open.id]: open }
    await expect(openExtensionItemPanel(request({ originPanelId: 'chat' }))).resolves.toStrictEqual({ requestId: 'req-1', panelId: 'board-panel', alreadyOpen: true })
    expect(h.pulse).toHaveBeenCalledWith('board-panel')
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('T-U-040 a panel of the same extension showing another item is not the item’s panel', async () => {
    h.panels = { ...h.panels, other: { ...open, id: 'other', extensionItemId: 'itm_ffffff' } }
    expect((await openExtensionItemPanel(request())).alreadyOpen).toBe(false)
    expect(h.createExtensionPanel).toHaveBeenCalledTimes(1)
  })

  it('T-U-040 of two records of a panel, the one with a place is the one revealed', () => {
    h.panels = { ...h.panels, stale: { ...open, id: 'stale' }, placed: { ...open, id: 'placed' } }
    h.unplaced = new Set(['stale'])
    expect(findExtensionItemPanel('ws', ITEM)).toBe('placed')
  })

  it('T-U-040 a panel that could not be made, or a workspace this window does not have, is answered with an error and no panel', async () => {
    h.createExtensionPanel.mockReturnValue('')
    await expect(openExtensionItemPanel(request())).resolves.toStrictEqual({ requestId: 'req-1', panelId: null, alreadyOpen: false, error: 'not-opened' })
    await expect(openExtensionItemPanel(request({ workspaceId: 'elsewhere' }))).resolves.toStrictEqual({ requestId: 'req-1', panelId: null, alreadyOpen: false, error: 'no-workspace' })
    h.createExtensionPanel.mockImplementation(() => { throw new Error('no room') })
    await expect(openExtensionItemPanel(request())).resolves.toStrictEqual({ requestId: 'req-1', panelId: null, alreadyOpen: false, error: 'no room' })
  })

  it('T-U-041 a record given with the open is set on a new panel', async () => {
    await openExtensionItemPanel(request({ recordId: 'note-7', originPanelId: 'chat' }))
    expect(h.createExtensionPanel.mock.calls[0][6]).toStrictEqual({ itemId: ITEM, recordId: 'note-7' })
    expect(h.setPanelExtensionRecord).not.toHaveBeenCalled()
  })

  it('T-U-041 a record given with the open is set on a panel that is already open', async () => {
    h.panels = { ...h.panels, [open.id]: { ...open, extensionRecordId: 'note-1' } }
    expect((await openExtensionItemPanel(request({ recordId: 'note-7' }))).alreadyOpen).toBe(true)
    expect(h.setPanelExtensionRecord).toHaveBeenCalledWith('ws', 'board-panel', 'note-7')
  })

  it('T-U-046 the host’s open with no record clears the record an open panel was last opened at, so it is not saved with the workspace', async () => {
    h.panels = { ...h.panels, [open.id]: { ...open, extensionRecordId: 'note-1' } }
    await expect(openExtensionItemPanel(request())).resolves.toStrictEqual({ requestId: 'req-1', panelId: 'board-panel', alreadyOpen: true })
    expect(h.setPanelExtensionRecord.mock.calls).toStrictEqual([['ws', 'board-panel', null]])
    // With focus (the user's own open through the host) it is the same.
    h.setPanelExtensionRecord.mockClear()
    await openExtensionItemPanel(request({ focus: true }))
    expect(h.setPanelExtensionRecord.mock.calls).toStrictEqual([['ws', 'board-panel', null]])
  })

  it('T-U-046 a panel that had no record is told none again, and a new panel is made with none; nothing else is touched', async () => {
    h.panels = { ...h.panels, [open.id]: open }
    await openExtensionItemPanel(request())
    expect(h.setPanelExtensionRecord.mock.calls).toStrictEqual([['ws', 'board-panel', null]])
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
    h.panels = { chat: h.panels.chat! }
    h.setPanelExtensionRecord.mockClear()
    await openExtensionItemPanel(request())
    expect(h.createExtensionPanel.mock.calls[0][6]).toStrictEqual({ itemId: ITEM, recordId: null })
    expect(h.setPanelExtensionRecord).not.toHaveBeenCalled()
  })

  it('T-U-046 the user’s own click on an item that is open, naming no record, leaves the panel’s record as it is; naming one sets it', async () => {
    h.panels = { ...h.panels, [open.id]: { ...open, extensionRecordId: 'note-1' } }
    await openExtensionItemAsUser('ws', ITEM)
    expect(h.reveal).toHaveBeenCalledWith('ws', 'board-panel')
    expect(h.setPanelExtensionRecord).not.toHaveBeenCalled()
    await openExtensionItemAsUser('ws', ITEM, { record: 'note-7' })
    expect(h.setPanelExtensionRecord.mock.calls).toStrictEqual([['ws', 'board-panel', 'note-7']])
  })
})

describe('where a new panel lands', () => {
  const placedBeside = () => (h.createExtensionPanel.mock.calls[0][4] as { beside: string | null }).beside

  it('T-U-043 a terminal caller’s panel opens beside its terminal', async () => {
    await openExtensionItemPanel(request({ placementGroupId: 'terminal' }))
    expect(placedBeside()).toBe('terminal')
  })

  it('T-U-043 a terminal that is one of a group’s windows is found by its group', async () => {
    h.panels = { ...h.panels, grouped: { id: 'grouped', type: 'terminal', placementGroupId: 'group-9' } }
    await openExtensionItemPanel(request({ placementGroupId: 'group-9' }))
    expect(placedBeside()).toBe('grouped')
  })

  it('T-U-043 with no terminal to open beside, it goes to the current canvas, else the active stack', async () => {
    await openExtensionItemPanel(request({ placementGroupId: 'closed-terminal' }))
    expect(placedBeside()).toBeNull()
    expect(placementBesideOrigin).toHaveBeenCalledWith('ws', undefined, 'extension')
  })

  it('T-U-043 a panel’s own `cate.extension.open` opens beside that panel', async () => {
    h.panels = { ...h.panels, caller: { id: 'caller', type: 'extension', extensionId: 'client-tracker', extensionItemId: 'itm_aaaaaa' } }
    await openExtensionItemPanel(request({ originPanelId: 'caller', placementGroupId: 'terminal', actorId: 'agent-1' }))
    expect(placedBeside()).toBe('caller')
  })

  it('T-U-043 an agent with no panel named opens beside the chat it works in', async () => {
    h.actorTargets = { 'agent-1': 'chat' }
    await openExtensionItemPanel(request({ actorId: 'agent-1' }))
    expect(placedBeside()).toBe('chat')
  })

  it('T-U-043 a caller whose own panel has no place here falls back to its group, then its chat', async () => {
    h.unplaced = new Set(['gone'])
    h.panels = { ...h.panels, gone: { id: 'gone', type: 'cateAgent' } }
    h.actorTargets = { 'agent-1': 'chat' }
    await openExtensionItemPanel(request({ originPanelId: 'gone', placementGroupId: 'terminal', actorId: 'agent-1' }))
    expect(placedBeside()).toBe('terminal')
  })
})

describe('the main process asks this window', () => {
  it('T-U-040 every request is answered with its own id', async () => {
    let ask: (incoming: ExtensionOpenRequest) => void = () => {}
    api.onExtensionOpenRequest.mockImplementation((listener: typeof ask) => { ask = listener; return () => {} })
    const stop = registerExtensionOpenRequests()
    // Once per window: a second registration adds no second listener.
    registerExtensionOpenRequests()
    expect(api.onExtensionOpenRequest).toHaveBeenCalledTimes(1)
    ask(request({ requestId: 'req-9', originPanelId: 'chat' }))
    await vi.waitFor(() => expect(api.extensionOpenReply).toHaveBeenCalledWith({ requestId: 'req-9', panelId: 'new-panel', alreadyOpen: false }))
    stop()
  })

  it('T-U-23.4.39 the agent\'s or the CLI\'s open is drawn as the agent\'s work until it is answered; a person\'s is not', async () => {
    let ask: (incoming: ExtensionOpenRequest) => void = () => {}
    api.onExtensionOpenRequest.mockImplementation((listener: typeof ask) => { ask = listener; return () => {} })
    const ended = vi.fn()
    const drawAgentWork = vi.fn(() => ended)
    const stop = registerExtensionOpenRequests(drawAgentWork)
    ask(request({ requestId: 'req-agent', byAgent: true }))
    expect(drawAgentWork).toHaveBeenCalledExactlyOnceWith('ws')
    await vi.waitFor(() => expect(api.extensionOpenReply).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'req-agent', panelId: 'new-panel' })))
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce())
    ask(request({ requestId: 'req-person' }))
    await vi.waitFor(() => expect(api.extensionOpenReply).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'req-person' })))
    expect(drawAgentWork).toHaveBeenCalledOnce()
    stop()
  })
})

describe('the user opens an item', () => {
  it('opens it beside the panel the link was clicked in, on the record named, and shows it', async () => {
    await openExtensionItemAsUser('ws', ITEM, { originPanelId: 'chat', record: 'note-7' })
    expect(h.createExtensionPanel).toHaveBeenCalledWith('ws', 'sticky-board', 'main', undefined, { beside: 'chat', type: 'extension', focus: false }, 'Vendor renewal', { itemId: ITEM, recordId: 'note-7' })
    expect(h.reveal).toHaveBeenCalledWith('ws', 'new-panel', { retry: true })
  })

  it('brings an open panel forward in place of opening a second', async () => {
    h.panels = { ...h.panels, [open.id]: open }
    await openExtensionItemAsUser('ws', ITEM)
    expect(h.reveal).toHaveBeenCalledWith('ws', 'board-panel')
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
    expect(h.pulse).not.toHaveBeenCalled()
  })

  it('brings forward a panel in another window', async () => {
    h.remote = [{ panelId: 'far', workspaceId: 'ws', type: 'extension', extensionId: 'sticky-board', extensionItemId: ITEM, ownerWindowId: 2 }]
    await openExtensionItemAsUser('ws', ITEM)
    expect(h.reveal).toHaveBeenCalledWith('ws', 'far')
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
  })

  it('with no panel named, opens beside the chat in use', async () => {
    h.active = 'chat'
    await openExtensionItemAsUser('ws', ITEM)
    expect((h.createExtensionPanel.mock.calls[0][4] as { beside: string }).beside).toBe('chat')
  })

  it('opens nothing for an item that is gone', async () => {
    api.extensionItem.mockResolvedValue(null)
    await openExtensionItemAsUser('ws', ITEM)
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
    api.extensionItem.mockRejectedValue(new Error('offline'))
    await openExtensionItemAsUser('ws', ITEM)
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
  })
})

describe('Show me', () => {
  it('brings forward a panel of the extension that is already open', async () => {
    h.panels = { ...h.panels, [open.id]: open }
    await showExtension('ws', 'sticky-board', 'chat')
    expect(h.reveal).toHaveBeenCalledWith('ws', 'board-panel')
    expect(api.extensionItemAction).not.toHaveBeenCalled()
  })

  it('opens the one item of a single kind, made if need be', async () => {
    api.extensionItemAction.mockResolvedValue({ id: 'itm_single', name: 'Timer', kind: 'timer', extension: 'sticky-board' })
    api.extensionItem.mockResolvedValue({ id: 'itm_single', name: 'Timer', kind: 'timer', extension: 'sticky-board' })
    await showExtension('ws', 'sticky-board', 'chat')
    expect(api.extensionItemAction).toHaveBeenCalledWith({ action: 'single', workspaceId: 'ws', extensionId: 'sticky-board' })
    expect(h.createExtensionPanel.mock.calls[0][6]).toStrictEqual({ itemId: 'itm_single', recordId: null })
    expect((h.createExtensionPanel.mock.calls[0][4] as { beside: string }).beside).toBe('chat')
  })

  it('otherwise opens the first of its items that is not archived', async () => {
    api.extensionItems.mockResolvedValue([{ id: 'itm_old', archived: true, missing: false }, { id: ITEM, archived: false, missing: false }])
    await showExtension('ws', 'sticky-board')
    expect(api.extensionItems).toHaveBeenCalledWith('ws', 'sticky-board')
    expect(h.createExtensionPanel.mock.calls[0][6]).toStrictEqual({ itemId: ITEM, recordId: null })
  })

  it('opens nothing when the extension has no item to show', async () => {
    api.extensionItems.mockResolvedValue([{ id: 'itm_old', archived: true, missing: false }])
    await showExtension('ws', 'sticky-board')
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
  })
})
