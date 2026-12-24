// @vitest-environment jsdom
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { useAppStore } from '../../renderer/stores/appStore'
import { useWindowPanelStore } from '../../renderer/stores/windowPanelStore'
import { findFilePanel } from '../../renderer/lib/fs/filePanelLookup'
import { openActivityFile } from './activityNavigation'
const reveal = vi.hoisted(() => vi.fn(async () => true))
vi.mock(import('../../renderer/lib/workspace/panelReveal'), () => ({ revealPanel: reveal }))
const createEditor = vi.fn(() => 'editor'), createDocument = vi.fn(() => 'document')
beforeEach(() => {
  reveal.mockClear(); createEditor.mockClear(); createDocument.mockClear()
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath: '/ws', panels: {} }], createEditor, createDocument } as never)
  useWindowPanelStore.setState({ panels: [] })
  vi.stubGlobal('window', { electronAPI: { fsStat: vi.fn(async () => ({ isFile: true })) } })
})
afterEach(() => vi.unstubAllGlobals())
test('finds normalized editor/document identities across windows and ignores other workspaces', () => {
  useWindowPanelStore.setState({ panels: [{ panelId: 'remote', type: 'editor', workspaceId: 'ws', filePath: '/ws/src/./a.md' }, { panelId: 'other', type: 'document', workspaceId: 'other', filePath: '/ws/b.pdf' }] } as never)
  expect(findFilePanel('ws', '/ws/src/a.md')).toBe('remote')
  expect(findFilePanel('ws', '/ws/b.pdf')).toBeUndefined()
})
test('reuses an existing Markdown editor without changing its preview mode', async () => {
  useWindowPanelStore.setState({ panels: [{ panelId: 'remote', type: 'editor', workspaceId: 'ws', filePath: '/ws/a.md', markdownPreview: false }] } as never)
  await openActivityFile({ workspaceId: 'ws', rootPath: '/ws' }, '/ws/a.md', 12)
  expect(reveal).toHaveBeenCalledWith('ws', 'remote', { retry: true, target: { line: 12 } })
  expect(createEditor).not.toHaveBeenCalled()
})
test('starts only new Markdown editors in preview and leaves placement to the picker', async () => {
  await openActivityFile({ workspaceId: 'ws', rootPath: '/ws' }, '/ws/a.md')
  expect(createEditor).toHaveBeenCalledWith('ws', '/ws/a.md', undefined, undefined, { markdownPreview: true, line: undefined })
  await openActivityFile({ workspaceId: 'ws', rootPath: '/ws' }, '/ws/a.ts', 12)
  expect(createEditor).toHaveBeenLastCalledWith('ws', '/ws/a.ts', undefined, undefined, { markdownPreview: false, line: 12 })
})
test.each([['a.pdf', 'pdf'], ['a.docx', 'docx'], ['a.png', 'image']])('routes %s to the existing document viewer', async (file, type) => {
  await openActivityFile({ workspaceId: 'ws', rootPath: '/ws' }, `/ws/${file}`)
  expect(createDocument).toHaveBeenCalledWith('ws', `/ws/${file}`, type, undefined, undefined, undefined)
  expect(createEditor).not.toHaveBeenCalled()
})
test('rejects a vanished file before creating a panel', async () => {
  vi.mocked(window.electronAPI.fsStat).mockResolvedValue({ isFile: false } as never)
  await expect(openActivityFile({ workspaceId: 'ws', rootPath: '/ws' }, '/ws/gone.md')).rejects.toThrow('File not found')
  expect(createEditor).not.toHaveBeenCalled()
})
