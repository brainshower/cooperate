// Test Plan: phase-2-actors-and-ownership §4.2
import { beforeEach, describe, expect, it, vi } from 'vitest'

const panels = vi.hoisted(() => [] as Array<{
  ownerWindowId: number
  workspaceId: string
  panelId: string
}>)
const recordHumanPanelWrite = vi.hoisted(() => vi.fn(() => ({ actorId: 'human:one' })))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: { on: vi.fn() },
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => panels }))
vi.mock('../panelWriteHistory', () => ({ recordHumanPanelWrite }))

import { recordOwnedHumanPanelWrite } from './panelWriteHistory'

describe('human panel write IPC boundary', () => {
  beforeEach(() => {
    panels.length = 0
    recordHumanPanelWrite.mockClear()
  })

  it('AUX-2.2.17 records only an allowed action for a panel owned by the sending window', () => {
    panels.push({ ownerWindowId: 7, workspaceId: 'ws-1', panelId: 'browser-1' })

    expect(recordOwnedHumanPanelWrite(7, 'ws-1', 'browser-1', 'click')).toBe(true)
    expect(recordOwnedHumanPanelWrite(8, 'ws-1', 'browser-1', 'type')).toBe(false)
    expect(recordOwnedHumanPanelWrite(7, 'ws-2', 'browser-1', 'navigate')).toBe(false)
    expect(recordOwnedHumanPanelWrite(7, 'ws-1', 'browser-1', 'forged')).toBe(false)
    expect(recordHumanPanelWrite).toHaveBeenCalledOnce()
    expect(recordHumanPanelWrite).toHaveBeenCalledWith('ws-1', 'browser-1', 'click')
  })
})
