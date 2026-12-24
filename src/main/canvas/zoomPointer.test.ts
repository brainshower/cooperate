import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { moveZoomPointer } from './zoomPointer'

const { getCursorScreenPoint, move } = vi.hoisted(() => ({
  getCursorScreenPoint: vi.fn(() => ({ x: -200, y: 230 })),
  move: vi.fn(() => true),
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '/fake/app.asar' },
  screen: {
    getCursorScreenPoint,
    getDisplayNearestPoint: () => ({ bounds: { x: -1440, y: 0, width: 1440, height: 900 } }),
  },
}))

vi.mock('node:module', () => ({ createRequire: () => () => move }))

it.skipIf(process.platform !== 'darwin')('projects onto the display and moves only while focused and still tracking the pointer', () => {
  const isFocused = vi.fn(() => true)
  const win = {
    isFocused,
    getContentBounds: () => ({ x: -400, y: 30, width: 400, height: 600 }),
    webContents: { getZoomFactor: () => 2 },
  } as unknown as BrowserWindow
  const start = { x: 100, y: 100 }
  const next = { x: 150.2, y: 175 }
  expect(moveZoomPointer(win, start, next)).toStrictEqual({ x: 150, y: 175 })
  expect(move).toHaveBeenCalledExactlyOnceWith(-100, 380)

  getCursorScreenPoint.mockReturnValue({ x: -205, y: 230 })
  expect(moveZoomPointer(win, start, next)).toBeNull()
  isFocused.mockReturnValue(false)
  getCursorScreenPoint.mockReturnValue({ x: -200, y: 230 })
  expect(moveZoomPointer(win, start, next)).toBeNull()
  expect(move).toHaveBeenCalledTimes(1)
})
