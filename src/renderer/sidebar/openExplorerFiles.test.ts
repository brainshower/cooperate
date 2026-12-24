// Test Plan: pptx-presentations §4.3.1
import { beforeEach, describe, expect, it, vi, test } from 'vitest'

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  preferred: vi.fn<() => string | null>(),
  active: vi.fn<() => unknown>(),
  reveal: vi.fn(),
  existing: vi.fn<(ws: string, path: string) => string | undefined>(),
  openDeck: vi.fn(),
  createBrowser: vi.fn(),
}))
vi.mock('../lib/fs/fileRouting', () => ({ openFileAsPanel: mocks.open }))
vi.mock('../lib/fs/filePanelLookup', () => ({ findFilePanel: mocks.existing }))
vi.mock('../lib/workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: mocks.preferred, placementForActivePanel: mocks.active }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: mocks.reveal }))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ createBrowser: mocks.createBrowser }) } }))
vi.mock('../lib/fs/presentationFiles', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/fs/presentationFiles')>(),
  openPresentationFile: mocks.openDeck,
}))

import { openExplorerFileInBrowser, openExplorerFiles } from './openExplorerFiles'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.preferred.mockReturnValue('canvas-2')
  mocks.active.mockReturnValue(undefined)
  mocks.reveal.mockResolvedValue(true)
  mocks.open.mockReturnValue('panel-1')
  mocks.existing.mockReturnValue(undefined)
})

test('with a canvas, reveals and pins it before opening a file', async () => {
  await openExplorerFiles('ws', ['/repo/a.ts'])
  expect(mocks.reveal).toHaveBeenCalledWith('ws', 'canvas-2')
  expect(mocks.open).toHaveBeenCalledWith('ws', '/repo/a.ts', undefined, { target: 'canvas', canvasPanelId: 'canvas-2' })
})

test('opens a local HTML file in a browser on the canvas with an escaped file URL', async () => {
  await openExplorerFileInBrowser('ws', '/repo/My #page.html', 'canvas')
  expect(mocks.reveal).toHaveBeenCalledWith('ws', 'canvas-2')
  expect(mocks.createBrowser).toHaveBeenCalledWith('ws', 'file:///repo/My %23page.html', undefined, { target: 'canvas', canvasPanelId: 'canvas-2' })
})

test('opens a browser as a workspace tab even without a canvas', async () => {
  mocks.preferred.mockReturnValue(null)
  await openExplorerFileInBrowser('ws', '/repo/index.htm', 'tab')
  expect(mocks.reveal).not.toHaveBeenCalled()
  expect(mocks.createBrowser).toHaveBeenCalledWith('ws', 'file:///repo/index.htm', undefined, { target: 'dock', zone: 'center' })
})

test('does not create a browser when the requested canvas cannot be shown', async () => {
  mocks.reveal.mockResolvedValueOnce(false)
  await openExplorerFileInBrowser('ws', '/repo/index.htm', 'canvas')
  mocks.preferred.mockReturnValue(null)
  await openExplorerFileInBrowser('ws', '/repo/index.htm', 'canvas')
  expect(mocks.createBrowser).not.toHaveBeenCalled()
})

test('opens a selected group on the canvas only after its anchor is placed', async () => {
  await openExplorerFiles('ws', ['/repo/a.ts', '/repo/b.pdf', '/repo/c.ts'])
  expect(mocks.open).toHaveBeenCalledTimes(1)
  mocks.open.mock.calls[0][3].onPlaced('panel-1', 'node-1')
  expect(mocks.open.mock.calls.slice(1).map((call) => call[1])).toStrictEqual(['/repo/b.pdf', '/repo/c.ts'])
  for (const call of mocks.open.mock.calls.slice(1)) {
    expect(call[3]).toStrictEqual({ target: 'canvas', canvasPanelId: 'canvas-2', focus: false, placementGroupId: 'panel-1' })
  }
})

test('with a tab in view, opens next to it; ⌥ (tab) always opens a tab', async () => {
  mocks.active.mockReturnValue({ target: 'dock', zone: 'center', stackId: 's1' })
  await openExplorerFiles('ws', ['/repo/a.ts', '/repo/b.ts'])
  expect(mocks.reveal).not.toHaveBeenCalled()
  expect(mocks.open.mock.calls.map(call => call[3])).toStrictEqual([
    { target: 'dock', zone: 'center', stackId: 's1' }, { target: 'dock', zone: 'center', stackId: 's1' },
  ])
  mocks.active.mockReturnValue({ target: 'canvas', canvasPanelId: 'canvas-2' })
  await openExplorerFiles('ws', ['/repo/c.ts'], 'tab')
  expect(mocks.open).toHaveBeenLastCalledWith('ws', '/repo/c.ts', undefined, { target: 'dock', zone: 'center' })
})

test('the old explicit "dock" mode still means a tab', async () => {
  await openExplorerFiles('ws', ['/repo/a.ts'], 'dock')
  expect(mocks.open).toHaveBeenCalledWith('ws', '/repo/a.ts', undefined, { target: 'dock', zone: 'center' })
})

test('with no canvas, a click opens a tab instead of doing nothing', async () => {
  mocks.preferred.mockReturnValue(null)
  await openExplorerFiles('ws', ['/repo/a.ts'])
  expect(mocks.open).toHaveBeenCalledWith('ws', '/repo/a.ts', undefined, { target: 'dock', zone: 'center' })
  await openExplorerFiles('ws', ['/repo/b.ts'], 'canvas')
  expect(mocks.open).toHaveBeenLastCalledWith('ws', '/repo/b.ts', undefined, { target: 'dock', zone: 'center' })
})

test('a file that is already open is brought into view, not opened twice', async () => {
  mocks.existing.mockImplementation((_ws, path) => path === '/repo/a.ts' ? 'editor-a' : undefined)
  await openExplorerFiles('ws', ['/repo/a.ts'])
  expect(mocks.reveal).toHaveBeenCalledWith('ws', 'editor-a', { retry: true })
  expect(mocks.open).not.toHaveBeenCalled()
  // In a selection, only the files not yet open are opened.
  await openExplorerFiles('ws', ['/repo/a.ts', '/repo/b.ts'], 'tab')
  expect(mocks.open.mock.calls.map(call => call[1])).toStrictEqual(['/repo/b.ts'])
})

test('does nothing for an empty list, and stops if the canvas cannot be shown', async () => {
  await openExplorerFiles('ws', [])
  mocks.reveal.mockResolvedValueOnce(false)
  await openExplorerFiles('ws', ['/repo/a.ts'])
  expect(mocks.open).not.toHaveBeenCalled()
})

describe('openExplorerFiles — decks open in the default app (REQ-013)', () => {
  it('T-U-069 a deck goes to openPresentationFile and opens no panel, in every open mode', async () => {
    mocks.active.mockReturnValue({ target: 'dock', zone: 'center', stackId: 's1' })
    for (const where of ['auto', 'tab', 'canvas', 'dock'] as const) {
      vi.clearAllMocks()
      mocks.reveal.mockResolvedValue(true)
      mocks.preferred.mockReturnValue('canvas-2')
      await openExplorerFiles('ws', ['/repo/Deck.pptx'], where)
      expect(mocks.openDeck).toHaveBeenCalledWith('/repo/Deck.pptx', 'ws')
      expect(mocks.open).not.toHaveBeenCalled()
      expect(mocks.reveal).not.toHaveBeenCalled()
    }
  })

  it('T-U-069 a mixed selection sends decks to the default app and the rest to panels', async () => {
    await openExplorerFiles('ws', ['/repo/a.ts', '/repo/Deck.pptx', '/repo/Brand.POTX', '/repo/b.pdf', '/repo/Deck.pptx'], 'tab')
    expect(mocks.openDeck.mock.calls).toStrictEqual([['/repo/Deck.pptx', 'ws'], ['/repo/Brand.POTX', 'ws']])
    expect(mocks.open.mock.calls.map(call => call[1])).toStrictEqual(['/repo/a.ts', '/repo/b.pdf'])
  })

  it('T-U-069 a mixed selection on a canvas places only the non-deck files as a group', async () => {
    await openExplorerFiles('ws', ['/repo/old.ppt', '/repo/a.ts', '/repo/c.ts'])
    expect(mocks.openDeck).toHaveBeenCalledWith('/repo/old.ppt', 'ws')
    expect(mocks.open).toHaveBeenCalledTimes(1)
    expect(mocks.open.mock.calls[0][1]).toBe('/repo/a.ts')
    mocks.open.mock.calls[0][3].onPlaced('panel-1', 'node-1')
    expect(mocks.open.mock.calls.slice(1).map(call => call[1])).toStrictEqual(['/repo/c.ts'])
  })

  it('T-U-069 an open deck panel is never looked up: decks skip the already-open check', async () => {
    mocks.existing.mockReturnValue('stale-panel')
    await openExplorerFiles('ws', ['/repo/Deck.pptx'])
    expect(mocks.existing).not.toHaveBeenCalled()
    expect(mocks.openDeck).toHaveBeenCalledTimes(1)
  })
})
