// Folders macOS opens onto the app (dock drop, Open With, `open -a`): the main
// process decides what is a folder, so a folder no open workspace covers still
// reaches the window. The window cannot stat it itself: its file reads need a
// workspace scope that covers the path.

import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => void>()
const sent: Array<{ windowId: number; channel: string; payload: unknown }> = []
let activeWindow: { id: number } | null = { id: 7 }

vi.mock('electron', () => ({
  app: { on: (event: string, handler: (...args: unknown[]) => void) => { handlers.set(event, handler) } },
}))
// The real check (dialogs.ts) without the rest of the dialogs module's wiring.
vi.mock('../ipc/dialogs', async () => {
  const { promises } = await import('fs')
  return { isFolderTheSystemGave: async (p: string) => (await promises.stat(p)).isDirectory() }
})
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {} } }))
vi.mock('../windows/reveal', () => ({ IS_E2E: true }))
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => activeWindow,
  focusWindow: () => {},
  sendToWindow: (windowId: number, channel: string, payload: unknown) => { sent.push({ windowId, channel, payload }) },
}))

const { forwardIfFolder, flushPendingOpenPaths, registerOpenFileHandler, setMainWindowReady } = await import('./openPath')
const { APP_OPEN_PATH } = await import('../../shared/ipc-channels')

let scratch: string

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'open-path-'))
  sent.length = 0
  activeWindow = { id: 7 }
  setMainWindowReady(true)
})
afterEach(() => {
  flushPendingOpenPaths()
  rmSync(scratch, { recursive: true, force: true })
})

describe('folders opened onto the app', () => {
  it('a folder no workspace covers is forwarded to the window', async () => {
    const real = mkdtempSync(path.join(scratch, 'project-'))
    await expect(forwardIfFolder(real)).resolves.toBe(true)
    expect(sent).toStrictEqual([{ windowId: 7, channel: APP_OPEN_PATH, payload: real }])
  })

  it('the open-file event stops the default and forwards a folder', async () => {
    const folder = mkdtempSync(path.join(scratch, 'dropped-'))
    const preventDefault = vi.fn()
    registerOpenFileHandler()
    handlers.get('open-file')!({ preventDefault }, folder)
    await vi.waitFor(() => expect(sent.map((s) => s.payload)).toStrictEqual([folder]))
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('a folder opened before the window is ready waits, then arrives once', async () => {
    const folder = mkdtempSync(path.join(scratch, 'early-'))
    setMainWindowReady(false)
    await forwardIfFolder(folder)
    expect(sent).toStrictEqual([])
    setMainWindowReady(true)
    flushPendingOpenPaths()
    flushPendingOpenPaths()
    expect(sent.map((s) => s.payload)).toStrictEqual([folder])
  })
})

describe('what is not forwarded', () => {
  it('a file is not forwarded', async () => {
    const file = path.join(scratch, 'notes.md')
    writeFileSync(file, 'x')
    await expect(forwardIfFolder(file)).resolves.toBe(false)
    expect(sent).toStrictEqual([])
  })

  it('a path that does not exist is not forwarded and does not throw', async () => {
    await expect(forwardIfFolder(path.join(scratch, 'gone'))).resolves.toBe(false)
    expect(sent).toStrictEqual([])
  })
})
