// PDF Thumbnails Test Plan §4.1.8 — main's ui-state normalize for pdfThumbnailsLast (Spec §6.1.8, REQ-008 AC1).
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  state: {} as Record<string, unknown>,
  broadcastToAllExcept: vi.fn(),
}))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) } }))
vi.mock('./jsonStateFile', () => ({
  createJsonStateFile: () => ({
    get: () => h.state,
    update: (fn: (cur: Record<string, unknown>) => Record<string, unknown>) => { h.state = fn(h.state) },
    startWatching: vi.fn(),
    flushPendingWritesSync: vi.fn(),
  }),
}))
vi.mock('./windowRegistry', () => ({
  broadcastToAllExcept: h.broadcastToAllExcept,
  windowFromEvent: (event: { winId: number }) => ({ id: event.winId }),
}))

const { normalizeUIState, registerUIStateHandlers } = await import('./uiStateStore')
const { DEFAULT_UI_STATE } = await import('../shared/types')

const last = (value: unknown) => normalizeUIState({ ...DEFAULT_UI_STATE, pdfThumbnailsLast: value }, DEFAULT_UI_STATE).pdfThumbnailsLast

describe('uiStateStore — pdfThumbnailsLast (REQ-008)', () => {
  it('T-U-009 keeps a valid value; wrong types, an out-of-range width or a missing value give the default', () => {
    expect(DEFAULT_UI_STATE.pdfThumbnailsLast).toStrictEqual({ shown: true, width: 168 })
    expect(last({ shown: false, width: 240 })).toStrictEqual({ shown: false, width: 240 })
    expect(last({ shown: true, width: 96 })).toStrictEqual({ shown: true, width: 96 })
    expect(last({ shown: true, width: 2000 })).toStrictEqual({ shown: true, width: 2000 })
    for (const bad of [undefined, null, 'docked', { shown: 'yes', width: 200 }, { shown: true, width: '200' }, { shown: true, width: 95 }, { shown: true, width: 2001 }, { shown: true, width: Number.NaN }, { shown: true }]) {
      expect(last(bad)).toStrictEqual(DEFAULT_UI_STATE.pdfThumbnailsLast)
    }
    expect(normalizeUIState({}, DEFAULT_UI_STATE).pdfThumbnailsLast).toStrictEqual(DEFAULT_UI_STATE.pdfThumbnailsLast)
    // The other keys are untouched by the new one.
    expect(normalizeUIState({ minimapCorner: 'top-left' }, DEFAULT_UI_STATE).minimapCorner).toBe('top-left')
  })
})

describe('uiStateStore — other windows hear a change (REQ-008)', () => {
  it('T-U-022 a set key is saved normalized and sent to every other window, not back to the one that set it', async () => {
    h.state = { ...DEFAULT_UI_STATE }
    registerUIStateHandlers()
    const set = h.handlers.get('uiState:set')!
    await set({ winId: 7 }, 'pdfThumbnailsLast', { shown: false, width: 240 })
    expect(h.state.pdfThumbnailsLast).toStrictEqual({ shown: false, width: 240 })
    expect(h.broadcastToAllExcept).toHaveBeenLastCalledWith(7, 'uiState:changed', 'pdfThumbnailsLast', { shown: false, width: 240 })
    // An invalid value is saved, and sent, as the default.
    await set({ winId: 7 }, 'pdfThumbnailsLast', { shown: 'no', width: 5 })
    expect(h.broadcastToAllExcept).toHaveBeenLastCalledWith(7, 'uiState:changed', 'pdfThumbnailsLast', DEFAULT_UI_STATE.pdfThumbnailsLast)
    // An unknown key is ignored and sent nowhere.
    h.broadcastToAllExcept.mockClear()
    await set({ winId: 7 }, 'notAKey', 1)
    expect(h.broadcastToAllExcept).not.toHaveBeenCalled()
  })
})
