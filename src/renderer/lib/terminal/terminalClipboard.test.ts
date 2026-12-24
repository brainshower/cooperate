// @vitest-environment jsdom
import { afterEach, expect, vi, test } from 'vitest'
import { pasteTerminalClipboard } from './terminalClipboard'

afterEach(() => vi.unstubAllGlobals())

test('pastes clipboard text once, leaving multiline handling to xterm', async () => {
  const text = 'first line\nsecond line\n'
  vi.stubGlobal('electronAPI', { terminalClipboardRead: vi.fn().mockResolvedValue(text) })
  const paste = vi.fn()

  await pasteTerminalClipboard({ paste }, () => true)

  expect(paste.mock.calls).toStrictEqual([[text]])
})

test('drops a pending paste when its terminal closes during the clipboard read', async () => {
  vi.stubGlobal('electronAPI', { terminalClipboardRead: vi.fn().mockResolvedValue('pending input') })
  const paste = vi.fn()
  let attached = true

  const pending = pasteTerminalClipboard({ paste }, () => attached)
  attached = false
  await pending

  expect(paste).not.toHaveBeenCalled()
})
