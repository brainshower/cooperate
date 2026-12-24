// @vitest-environment jsdom
// PDF Thumbnails Test Plan §4.1.8 — a window takes UI state another window set (Spec §6.1.8, REQ-008).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_STATE } from '../../shared/types'
import { useUIStateStore } from './uiStateStore'

afterEach(() => { delete (window as unknown as { electronAPI?: unknown }).electronAPI })

describe('uiStateStore (renderer) — changes from other windows (REQ-008)', () => {
  it('T-U-023 a key another window sets replaces this window\'s copy; an unknown key is ignored', async () => {
    let changed: ((key: string, value: unknown) => void) | null = null
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      uiStateGetAll: vi.fn(async () => ({ ...DEFAULT_UI_STATE })),
      uiStateSet: vi.fn(async () => {}),
      onUIStateChanged: (cb: typeof changed) => { changed = cb; return () => {} },
    }
    await useUIStateStore.getState().loadUIState()
    expect(changed).not.toBeNull()
    changed!('pdfThumbnailsLast', { shown: false, width: 240 })
    expect(useUIStateStore.getState().pdfThumbnailsLast).toStrictEqual({ shown: false, width: 240 })
    changed!('somethingElse', 5)
    expect((useUIStateStore.getState() as unknown as Record<string, unknown>).somethingElse).toBeUndefined()
    expect(useUIStateStore.getState().minimapCorner).toBe(DEFAULT_UI_STATE.minimapCorner)
  })
})
