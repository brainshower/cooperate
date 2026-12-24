// =============================================================================
// cateHost preload — verifies the `window.cooperate` shim shapes each call onto the
// CATE_HOST_INVOKE wire correctly: the guest identity (from the webview URL) and
// the per-method { method, args } payload the main-process dispatch expects. The
// tests exercise the actual bridge between the extension and dispatchCateInvoke.
//
// .tsx so it runs under jsdom (needs window.location / history).
// =============================================================================

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { extensionPanelQuery } from '../shared/extensionHostNames'
import { CATE_HOST_EVENT, CATE_HOST_SUBSCRIBE, CATE_HOST_UNSUBSCRIBE, CATE_PANEL_APPLY_UPDATE, CATE_PANEL_UPDATE_RESULT } from '../shared/ipc-channels'

const { invoke, exposeInMainWorld, on, removeListener, sendSync, sendToHost, attach } = vi.hoisted(() => {
  // `cate.panel.attach` is held open until a test lets it go, so calls made before the frame is ready can be watched.
  const attach: { release: () => void } = { release: () => {} }
  const held = new Promise<void>((resolve) => { attach.release = resolve })
  return {
    attach,
    invoke: vi.fn(async (_channel: string, payload?: { method?: string }) => { if (payload?.method === 'cate.panel.attach') await held; return { ok: true } }),
    exposeInMainWorld: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    sendSync: vi.fn((): unknown => ({ type: 'dark', vars: { '--background': '#101010', '--primary': '#5eead4' } })),
    sendToHost: vi.fn(),
  }
})
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke, on, removeListener, sendSync, sendToHost },
}))

const IDENTITY = { extensionId: 'ext-1', workspaceId: 'ws-1', panelId: 'panel-1' }

 
let cate: any
let extensionGlobal: string

beforeAll(async () => {
  // The preload reads identity from the webview URL's query string at import time.
  window.history.pushState({}, '', `/?${extensionPanelQuery(IDENTITY)}`)
  await import('./extensionHost')
  ;[extensionGlobal, cate] = exposeInMainWorld.mock.calls[0]
  // What the preload did as it loaded; mock call history is cleared between tests.
  atLoad.themeSync = [...sendSync.mock.calls]
  atLoad.listeners = (on.mock.calls as unknown as Array<[string, (e: unknown, payload: unknown) => void]>).filter(([channel]) => channel === 'cate:event').map(([, listener]) => listener)
  atLoad.channels = (on.mock.calls as unknown as Array<[string, () => void]>).map(([channel, listener]) => [channel, listener])
})
const atLoad: { themeSync: unknown[][]; listeners: Array<(e: unknown, payload: unknown) => void>; channels: Array<[string, () => void]> } = { themeSync: [], listeners: [], channels: [] }

beforeEach(() => invoke.mockClear())

describe('cateHost preload — invoke wire contract', () => {
  it('acknowledges a deferred reload only after the guest finishes saving', async () => {
    let save!: () => void
    const pendingSave = new Promise<void>(resolve => { save = resolve })
    const prepare = vi.fn(() => pendingSave)
    const stop = cate.panel.onBeforeUpdate(prepare)
    const receive = atLoad.channels.find(([channel]) => channel === CATE_PANEL_APPLY_UPDATE)?.[1] as unknown as (
      event: unknown, requestId: number,
    ) => Promise<void>
    sendToHost.mockClear()
    try {
      const reply = receive({}, 17)
      await Promise.resolve()
      expect(prepare).toHaveBeenCalledOnce()
      expect(sendToHost).not.toHaveBeenCalled()
      save()
      await reply
      expect(sendToHost).toHaveBeenLastCalledWith(CATE_PANEL_UPDATE_RESULT, 17, true)
      prepare.mockRejectedValueOnce(new Error('save failed'))
      await receive({}, 18)
      expect(sendToHost).toHaveBeenLastCalledWith(CATE_PANEL_UPDATE_RESULT, 18, false)
    } finally { stop() }
  })

  it('exposes the CoOperate global and the panel identity', () => {
    expect(extensionGlobal).toBe('cooperate')
    expect(cate).toBeTypeOf('object')
    expect(cate.panel.id).toBe(IDENTITY.panelId)
    expect(cate.agent.send).toBeTypeOf('function')
  })

  it('routes version, workspace, and theme reads to the host', async () => {
    await cate.version()
    await cate.workspace.get()
    await cate.theme.get()

    expect(invoke.mock.calls).toStrictEqual(['cate.version', 'cate.workspace.get', 'cate.theme.get'].map(method =>
      ['cate:invoke', { ...IDENTITY, method, args: undefined }]))
  })

  it('routes extension-wide and per-panel storage to the corresponding host methods', async () => {
    await cate.storage.get('notes')
    await cate.storage.set('notes', 'draft')
    await cate.storage.keys()
    await cate.storage.delete('notes')
    await cate.storage.panel.get('counter')
    await cate.storage.panel.set('counter', 4)

    expect(invoke.mock.calls).toStrictEqual([
      ['cate.storage.get', { key: 'notes' }],
      ['cate.storage.set', { key: 'notes', value: 'draft' }],
      ['cate.storage.keys', undefined],
      ['cate.storage.delete', { key: 'notes' }],
      ['cate.storage.panel.get', { key: 'counter' }],
      ['cate.storage.panel.set', { key: 'counter', value: 4 }],
    ].map(([method, args]) => ['cate:invoke', { ...IDENTITY, method, args }]))
  })

  it('subscribes to storage changes for this panel and clears the subscription on unsubscribe', () => {
    const listener = vi.fn()
    const unsubscribe = cate.storage.onChange(listener)
    const [channel, receive] = on.mock.lastCall as [string, (event: unknown, payload: unknown) => void]
    expect(channel).toBe(CATE_HOST_EVENT)
    expect(invoke).toHaveBeenCalledWith(CATE_HOST_SUBSCRIBE, { ...IDENTITY, topic: 'storage.change' })
    receive({}, { panelId: 'other-panel', topic: 'storage.change', payload: { key: 'other' } })
    receive({}, { panelId: IDENTITY.panelId, topic: 'storage.change', payload: { key: 'notes' } })
    expect(listener.mock.calls).toStrictEqual([['notes']])

    unsubscribe()
    expect(removeListener).toHaveBeenCalledWith(CATE_HOST_EVENT, receive)
    expect(invoke).toHaveBeenLastCalledWith(CATE_HOST_UNSUBSCRIBE, { panelId: IDENTITY.panelId, topic: 'storage.change' })
  })

  it('forwards file location, panel creation, title, and notification requests', async () => {
    await cate.editor.openFile('notes.md')
    await cate.editor.openFile('notes.md', { line: 3, column: 2 })
    await cate.canvas.createPanel('extension', { extensionPanelId: 'about' })
    await cate.panel.setTitle('Notes')
    await cate.ui.notify('Saved', 'info')

    expect(invoke.mock.calls).toStrictEqual([
      ['cate.editor.openFile', { path: 'notes.md' }],
      ['cate.editor.openFile', { path: 'notes.md', line: 3, column: 2 }],
      ['cate.canvas.createPanel', { type: 'extension', extensionPanelId: 'about' }],
      ['cate.panel.setTitle', { title: 'Notes' }],
      ['cate.ui.notify', { message: 'Saved', level: 'info' }],
    ].map(([method, args]) => ['cate:invoke', { ...IDENTITY, method, args }]))
  })

  it('agent.open maps a resume handle', async () => {
    await cate.agent.open({ resume: 'h-1' })
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.agent.open', args: { resume: 'h-1' } })
  })

  it('agent.open with no opts sends resume undefined', async () => {
    await cate.agent.open()
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.agent.open', args: { resume: undefined } })
  })

  it('agent.send carries { sessionId, prompt } in order', async () => {
    await cate.agent.send('s1', 'hello')
    expect(invoke).toHaveBeenCalledWith('cate:invoke', {
      ...IDENTITY,
      method: 'cate.agent.send',
      args: { sessionId: 's1', prompt: 'hello' },
    })
  })

  it('agent.dispose maps the sessionId', async () => {
    await cate.agent.dispose('s1')
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.agent.dispose', args: { sessionId: 's1' } })
  })

  it('cancel takes no args; the removed methods are off the bridge entirely', async () => {
    await cate.agent.cancel()
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.agent.cancel', args: undefined })
    // v3 cuts: not present at all, so feature detection is a simple `in` check.
    expect(cate.agent.run).toBeUndefined()
    expect(cate.browser.list).toBeUndefined()
    expect(cate.browser.back).toBeUndefined()
    expect(cate.browser.forward).toBeUndefined()
    expect(cate.browser.current).toBeUndefined()
    expect(cate.editor.active).toBeUndefined()
  })

  it('browser fill and conditional wait preserve agent protocol options', async () => {
    await cate.browser.fill({ ref: '@s2e4', text: 'Anton', panelId: 'browser-1', includeSnapshot: true })
    expect(invoke).toHaveBeenLastCalledWith('cate:invoke', {
      ...IDENTITY,
      method: 'cate.browser.fill',
      args: { ref: '@s2e4', text: 'Anton', panelId: 'browser-1', includeSnapshot: true },
    })

    await cate.browser.wait({
      panelId: 'browser-1',
      condition: { kind: 'text', value: 'Saved' },
      timeoutMs: 8000,
      includeSnapshot: true,
    })
    expect(invoke).toHaveBeenLastCalledWith('cate:invoke', {
      ...IDENTITY,
      method: 'cate.browser.wait',
      args: {
        panelId: 'browser-1',
        condition: { kind: 'text', value: 'Saved' },
        timeoutMs: 8000,
        includeSnapshot: true,
      },
    })
  })
})

describe('cateHost preload — files.onDrop', () => {
  beforeEach(() => { on.mockClear(); removeListener.mockClear() })

  it('delivers files for this panel and ignores other topics/panels', () => {
    const seen: unknown[] = []
    const off = cate.files.onDrop((files: unknown) => seen.push(files))
    // The preload registered a cate:event listener; grab it.
    const [channel, listener] = on.mock.calls.at(-1) as [string, (...a: unknown[]) => void]
    expect(channel).toBe('cate:event')

    const dropped = [{ name: 'a.jsonl', path: '/a.jsonl', text: '{}', truncated: false }]
    listener({}, { panelId: 'panel-1', topic: 'files.drop', payload: { files: dropped } })
    expect(seen).toStrictEqual([dropped])

    // Wrong panel and wrong topic are both ignored.
    listener({}, { panelId: 'other', topic: 'files.drop', payload: { files: dropped } })
    listener({}, { panelId: 'panel-1', topic: 'storage.change', payload: {} })
    expect(seen).toHaveLength(1)

    // A drop with no files array yields an empty list, not a throw.
    listener({}, { panelId: 'panel-1', topic: 'files.drop', payload: {} })
    expect(seen.at(-1)).toStrictEqual([])

    off()
    expect(removeListener).toHaveBeenCalledWith('cate:event', listener)
  })
})

// Extensions stage 3: the panel's data, context and theme API (REQ-020, REQ-021).
describe('cateHost preload — extension data and context', () => {
  /** Deliver a host event to the listeners the preload registered. */
  const emit = (event: { panelId: string; topic: string; payload?: unknown }) => {
    for (const listener of atLoad.listeners) listener({}, event)
    const removed = new Set((removeListener.mock.calls as unknown as Array<[string, unknown]>).map(([, listener]) => listener))
    for (const [channel, listener] of on.mock.calls as unknown as Array<[string, (e: unknown, payload: unknown) => void]>) if (channel === 'cate:event' && !removed.has(listener)) listener({}, event)
  }

  it('T-U-061 the theme variables are on the page before anything renders', () => {
    expect(atLoad.themeSync).toStrictEqual([['cate:themeSync', IDENTITY]])
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('#101010')
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('#5eead4')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('T-U-064 calls made before the frame is ready are queued, then sent in order', async () => {
    const early = [cate.panel.context(), cate.data.records({ item: 'itm_7c2e19' }), cate.extension.open({ item: 'itm_3be771', record: 'person_d1a2b3' })]
    await Promise.resolve()
    expect(invoke).not.toHaveBeenCalled()
    attach.release()
    await Promise.all(early)
    expect(invoke.mock.calls.map(call => (call[1] as { method: string }).method)).toStrictEqual(['cate.panel.context', 'cate.data.records', 'cate.extension.open'])
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.extension.open', args: { target: 'itm_3be771', record: 'person_d1a2b3' } })
  })

  it('T-U-062 window.cooperate.data has every data command and returns what the host returns', async () => {
    const { DATA_COMMAND_NAMES } = await import('../shared/dataCommands')
    for (const command of DATA_COMMAND_NAMES) expect(cate.data[command], command).toBeTypeOf('function')
    expect(Object.keys(cate.data).sort()).toStrictEqual([...DATA_COMMAND_NAMES, 'attachmentUrl', 'onChange'].sort())
    // No way to delete an item from a panel.
    expect(cate.data.delete).toBeUndefined()

    invoke.mockResolvedValueOnce({ record: { id: 'note_b7713c', kind: 'note' } } as never)
    await expect(cate.data.add({ item: 'itm_7c2e19', kind: 'note', set: { color: 'pink' }, body: 'Clause 9.2' })).resolves.toStrictEqual({ record: { id: 'note_b7713c', kind: 'note' } })
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.data.add', args: { item: 'itm_7c2e19', kind: 'note', set: { color: 'pink' }, body: 'Clause 9.2' } })
    // A refusal is returned, not thrown.
    const refused = { ok: false, code: 'not-declared', message: 'This extension did not declare changing deals in Client Tracker' }
    invoke.mockResolvedValueOnce(refused as never)
    await expect(cate.data.edit({ item: 'itm_c9e402', record: 'deal_000001', set: { stage: 'won' } })).resolves.toStrictEqual(refused)
    await cate.data.list()
    expect(invoke).toHaveBeenLastCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.data.list', args: {} })
  })

  it('T-U-062 the panel carries no identity of its own: the host decides who is acting', async () => {
    await cate.data.edit({ item: 'itm_c9e402', record: 'deal_000001', set: { stage: 'won' }, by: { kind: 'agent' } })
    const sent = invoke.mock.calls.at(-1)![1] as Record<string, unknown>
    expect(Object.keys(sent).sort()).toStrictEqual(['args', 'extensionId', 'method', 'panelId', 'workspaceId'])
    expect(sent).toMatchObject(IDENTITY)
  })

  it('T-U-064 data.onChange, panel.onOpenRecord, panel.onContextChange and theme.onChange deliver this panel\'s events and unsubscribe', () => {
    const seen: unknown[] = []
    const stop = [
      cate.data.onChange((change: unknown) => seen.push(['change', change])),
      cate.panel.onOpenRecord((record: unknown) => seen.push(['record', record])),
      cate.panel.onContextChange((context: unknown) => seen.push(['context', context])),
      cate.theme.onChange((theme: unknown) => seen.push(['theme', theme])),
    ]
    for (const topic of ['data.change', 'panel.record', 'panel.context']) expect(invoke).toHaveBeenCalledWith('cate:subscribe', { ...IDENTITY, topic })

    const change = { item: 'itm_7c2e19', changes: [{ action: 'edit', record: 'note_8b10e4', kind: 'note', fields: ['color'] }], by: { kind: 'agent', id: 'agent:a', name: 'A' } }
    emit({ panelId: 'panel-1', topic: 'data.change', payload: change })
    emit({ panelId: 'panel-1', topic: 'panel.record', payload: { record: 'note_8b10e4' } })
    emit({ panelId: 'panel-1', topic: 'panel.context', payload: { item: { id: 'itm_7c2e19', name: 'Vendor renewal', kind: 'board' }, record: null, readOnly: 'archived' } })
    emit({ panelId: 'panel-1', topic: 'theme.change', payload: { type: 'light', vars: { '--background': '#ffffff' } } })
    // Another panel's events are not this panel's.
    emit({ panelId: 'panel-2', topic: 'data.change', payload: change })
    expect(seen).toStrictEqual([
      ['change', change],
      ['record', 'note_8b10e4'],
      ['context', { item: { id: 'itm_7c2e19', name: 'Vendor renewal', kind: 'board' }, record: null, readOnly: 'archived' }],
      ['theme', { type: 'light', vars: { '--background': '#ffffff' } }],
    ])
    // The variables were replaced in place, with no reload.
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('#ffffff')
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    for (const unsubscribe of stop) unsubscribe()
    emit({ panelId: 'panel-1', topic: 'data.change', payload: change })
    emit({ panelId: 'panel-1', topic: 'theme.change', payload: { type: 'dark', vars: {} } })
    expect(seen).toHaveLength(4)
    expect(invoke).toHaveBeenCalledWith('cate:unsubscribe', { panelId: 'panel-1', topic: 'data.change' })
  })

  it('T-U-041 onOpenRecord asks the host for the record the panel was opened at, and delivers what the host sends back', () => {
    const records: unknown[] = []
    const stop = cate.panel.onOpenRecord((record: unknown) => records.push(record))
    // Asking is what makes the host send a record this page was not there to hear.
    expect(invoke).toHaveBeenCalledWith('cate:subscribe', { ...IDENTITY, topic: 'panel.record' })
    expect(records).toStrictEqual([])
    emit({ panelId: 'panel-1', topic: 'panel.record', payload: { record: 'note_8b10e4' } })
    expect(records).toStrictEqual(['note_8b10e4'])
    // A record for another panel, and anything after it stopped listening, is not this panel's.
    emit({ panelId: 'panel-2', topic: 'panel.record', payload: { record: 'note_000000' } })
    stop()
    emit({ panelId: 'panel-1', topic: 'panel.record', payload: { record: 'note_ffffff' } })
    expect(records).toStrictEqual(['note_8b10e4'])
  })

  const calls = (channel: string, topic: string) => invoke.mock.calls.filter(([sentChannel, payload]) => sentChannel === channel && (payload as { topic?: string } | undefined)?.topic === topic)
  const record = (id: string) => emit({ panelId: 'panel-1', topic: 'panel.record', payload: { record: id } })
  /** Take whatever record an earlier test left with no listener, so each case starts with none waiting. */
  const noRecordWaiting = async () => { const stop = cate.panel.onOpenRecord(() => {}); await Promise.resolve(); stop(); invoke.mockClear() }

  it('T-U-041 with two onOpenRecord listeners, removing one leaves the other hearing records; the host is asked once and told to stop only when the last one leaves', () => {
    const first: unknown[] = []; const second: unknown[] = []
    const stopFirst = cate.panel.onOpenRecord((id: unknown) => first.push(id))
    const stopSecond = cate.panel.onOpenRecord((id: unknown) => second.push(id))
    expect(calls('cate:subscribe', 'panel.record')).toHaveLength(1)
    record('note_000001')
    expect([first, second]).toStrictEqual([['note_000001'], ['note_000001']])

    stopFirst()
    expect(calls('cate:unsubscribe', 'panel.record')).toHaveLength(0)
    record('note_000002')
    expect([first, second]).toStrictEqual([['note_000001'], ['note_000001', 'note_000002']])
    // Stopping the same listener again takes nothing from the one that is left.
    stopFirst()
    expect(calls('cate:unsubscribe', 'panel.record')).toHaveLength(0)
    record('note_000003')
    expect(second).toStrictEqual(['note_000001', 'note_000002', 'note_000003'])

    stopSecond()
    expect(calls('cate:unsubscribe', 'panel.record')).toStrictEqual([['cate:unsubscribe', { panelId: 'panel-1', topic: 'panel.record' }]])
    record('note_000004')
    expect([first, second]).toStrictEqual([['note_000001'], ['note_000001', 'note_000002', 'note_000003']])
  })

  it('T-U-041 the same function given twice is two listeners, and a listener that throws does not stop the rest', () => {
    const heard: unknown[] = []
    const listener = (id: unknown) => heard.push(id)
    const stops = [cate.panel.onOpenRecord(listener), cate.panel.onOpenRecord(() => { throw new Error('page bug') }), cate.panel.onOpenRecord(listener)]
    record('note_000001')
    expect(heard).toStrictEqual(['note_000001', 'note_000001'])
    stops[0]()
    record('note_000002')
    expect(heard).toStrictEqual(['note_000001', 'note_000001', 'note_000002'])
    for (const stop of stops) stop()
    expect(calls('cate:unsubscribe', 'panel.record')).toHaveLength(1)
  })

  it('T-U-041 subscribe, unsubscribe, subscribe in one go (a double effect) still receives the record the panel was opened at', async () => {
    await noRecordWaiting()
    const dropped: unknown[] = []; const kept: unknown[] = []
    cate.panel.onOpenRecord((id: unknown) => dropped.push(id))()
    const stop = cate.panel.onOpenRecord((id: unknown) => kept.push(id))
    // The host is asked, told to stop, and asked again, in that order; it answers the first ask with the record.
    expect(invoke.mock.calls.filter(([, payload]) => (payload as { topic?: string } | undefined)?.topic === 'panel.record').map(([channel]) => channel)).toStrictEqual(['cate:subscribe', 'cate:unsubscribe', 'cate:subscribe'])
    record('note_8b10e4')
    expect(kept).toStrictEqual(['note_8b10e4'])
    expect(dropped).toStrictEqual([])
    stop()
  })

  it('T-U-041 a record that arrives while nothing is listening is kept for the next listener, which hears it once; later listeners do not', async () => {
    await noRecordWaiting()
    const early: unknown[] = []; const late: unknown[] = []; const later: unknown[] = []
    cate.panel.onOpenRecord((id: unknown) => early.push(id))()
    // The host's answer to the first ask arrives after the page stopped listening, and before it listens again.
    record('note_000001')
    record('note_8b10e4')
    expect(early).toStrictEqual([])
    const stop = cate.panel.onOpenRecord((id: unknown) => late.push(id))
    // Not during the call: the page has its unsubscribe function first.
    expect(late).toStrictEqual([])
    await Promise.resolve()
    // The newest record is the one to land on.
    expect(late).toStrictEqual(['note_8b10e4'])
    const stopLater = cate.panel.onOpenRecord((id: unknown) => later.push(id))
    await Promise.resolve()
    expect(later).toStrictEqual([])
    record('note_ffffff')
    expect([late, later]).toStrictEqual([['note_8b10e4', 'note_ffffff'], ['note_ffffff']])
    stop(); stopLater()
  })

  it('T-U-041 a listener that stops before the kept record reaches it does not hear it; the record waits for the next one', async () => {
    await noRecordWaiting()
    record('note_8b10e4')
    const gone: unknown[] = []; const next: unknown[] = []
    cate.panel.onOpenRecord((id: unknown) => gone.push(id))()
    await Promise.resolve()
    expect(gone).toStrictEqual([])
    const also: unknown[] = []
    const stop = cate.panel.onOpenRecord((id: unknown) => next.push(id))
    // Two parts of a page that start listening together both hear it, once.
    const stopAlso = cate.panel.onOpenRecord((id: unknown) => also.push(id))
    await Promise.resolve()
    expect([next, also, gone]).toStrictEqual([['note_8b10e4'], ['note_8b10e4'], []])
    stop(); stopAlso()
  })

  it('T-U-041 a kept record is only for onOpenRecord: a data change with no listener is not replayed, and other topics count their own listeners', async () => {
    await noRecordWaiting()
    emit({ panelId: 'panel-1', topic: 'data.change', payload: { item: 'itm_7c2e19', changes: [] } })
    const changes: unknown[] = []
    const stopChange = cate.data.onChange((change: unknown) => changes.push(change))
    const stopRecord = cate.panel.onOpenRecord(() => {})
    await Promise.resolve()
    expect(changes).toStrictEqual([])
    stopRecord()
    expect(calls('cate:unsubscribe', 'data.change')).toHaveLength(0)
    emit({ panelId: 'panel-1', topic: 'data.change', payload: { item: 'itm_7c2e19', changes: [] } })
    expect(changes).toHaveLength(1)
    stopChange()
    expect(calls('cate:unsubscribe', 'data.change')).toHaveLength(1)
  })

  it('T-U-064 panel.ready tells the frame and the host; context and attachmentUrl go to the host', async () => {
    cate.panel.ready()
    expect(sendToHost).toHaveBeenCalledWith('cate:panelReady')
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.panel.ready', args: undefined })
    await cate.panel.context()
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.panel.context', args: undefined })
    await cate.data.attachmentUrl({ item: 'itm_7c2e19', record: 'note_3fa2c1', name: 'pricing-sheet.png' })
    expect(invoke).toHaveBeenCalledWith('cate:invoke', { ...IDENTITY, method: 'cate.data.attachmentUrl', args: { item: 'itm_7c2e19', record: 'note_3fa2c1', name: 'pricing-sheet.png' } })
  })

  it('T-U-064 every addition is typed in extension-host-api.d.ts', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const typings = fs.readFileSync(path.resolve(__dirname, '../shared/extension-host-api.d.ts'), 'utf8')
    for (const name of ['context(): Promise<CatePanelContext>', 'onOpenRecord(', 'onContextChange(', 'ready(): void', 'data: CateData', 'onChange(cb: (change: CateDataChange)', 'attachmentUrl(',
      'open(args: { item: string; record?: string })', 'onChange(cb: (theme: CateHostTheme)']) expect(typings, name).toContain(name)
  })

  // Drag and Drop REQ-003.4, for panels: a press that began in the panel and was released over the app's own page.
  it('ends a press the panel never saw released when its frame says the pointer was released outside', async () => {
    const { CATE_POINTER_RELEASED } = await import('../shared/ipc-channels')
    const released = atLoad.channels.find(([channel]) => channel === CATE_POINTER_RELEASED)?.[1]
    expect(released, 'the preload listens on the shared channel name').toBeTypeOf('function')
    const seen: string[] = []
    const listening = new AbortController()
    document.addEventListener('mouseup', event => { seen.push(`mouseup@${(event as MouseEvent).clientX},${(event as MouseEvent).clientY}`) }, { signal: listening.signal })
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      document.body.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }))

    // Nothing held: the word from the frame does nothing.
    released!()
    expect(seen).toStrictEqual([])
    // Pressed, dragged to the panel's edge, and released where the panel cannot see it.
    pointer('pointerdown', 120, 80, 1)
    pointer('pointermove', 6, 90, 1)
    released!()
    expect(seen).toStrictEqual(['mouseup@6,90'])
    // Once: a second release on the app's page is not the panel's.
    released!()
    expect(seen).toHaveLength(1)
    // A press the panel saw released needs nothing.
    pointer('pointerdown', 50, 50, 1)
    pointer('pointerup', 52, 51, 0)
    released!()
    expect(seen).toHaveLength(1)
    listening.abort()
  })
})
