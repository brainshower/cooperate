import { app, screen, type BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Point } from '../../shared/types'

type MoveCursor = (x: number, y: number) => boolean
let moveCursor: MoveCursor | null | undefined

function nativeMoveCursor(): MoveCursor | null {
  if (moveCursor !== undefined) return moveCursor
  try {
    const root = app.getAppPath()
    const path = join(root, 'dist/native/canvas-cursor.node').replace(/\.asar([/\\])/, '.asar.unpacked$1')
    moveCursor = createRequire(join(root, 'package.json'))(path) as MoveCursor
  } catch {
    moveCursor = null
  }
  return moveCursor
}

function isPoint(value: unknown): value is Point {
  if (typeof value !== 'object' || !value) return false
  const { x, y } = value as Partial<Point>
  return Number.isFinite(x) && Number.isFinite(y)
}

export function moveZoomPointer(win: BrowserWindow, previous: unknown, next: unknown): Point | null {
  if (process.platform !== 'darwin' || !win.isFocused() || !isPoint(previous) || !isPoint(next)) return null
  const move = nativeMoveCursor()
  if (!move) return null

  const bounds = win.getContentBounds()
  const scale = win.webContents.getZoomFactor()
  const x = Math.round(next.x * scale)
  const y = Math.round(next.y * scale)
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return null
  const destination = { x: bounds.x + x, y: bounds.y + y }
  const display = screen.getDisplayNearestPoint(destination).bounds
  if (destination.x < display.x || destination.y < display.y ||
    destination.x >= display.x + display.width || destination.y >= display.y + display.height) return null

  // Quartz cursor moves do not post events. Compare the live position so
  // physical movement wins even when a guest owns the mouse events.
  const cursor = screen.getCursorScreenPoint()
  if (cursor.x !== bounds.x + Math.round(previous.x * scale) ||
    cursor.y !== bounds.y + Math.round(previous.y * scale)) return null
  if ((destination.x !== cursor.x || destination.y !== cursor.y) && !move(destination.x, destination.y)) return null
  return { x: x / scale, y: y / scale }
}
