import { afterEach, expect, vi, test } from 'vitest'
import { lastContextMenuLabels, recordContextMenu } from './contextMenuDiagnostics'

afterEach(() => vi.unstubAllGlobals())

test('does not inspect or retain menu labels outside the E2E harness', () => {
  vi.stubGlobal('window', {})
  const label = vi.fn(() => 'New Editor')
  recordContextMenu([{ get label() { return label() } }])
  expect(label).not.toHaveBeenCalled()
  expect(lastContextMenuLabels()).toStrictEqual([])
})
