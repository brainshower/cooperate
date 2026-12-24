// Test Plan: always-on-server-fixes §4.4.1
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

const h = vi.hoisted(() => ({ panels: {} as Record<string, unknown>, reported: [] as unknown[], placed: new Set<string>(), rootPath: '/repo' }))
vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', rootPath: h.rootPath, panels: h.panels }] }) } }))
vi.mock('../../stores/windowPanelStore', () => ({ useWindowPanelStore: { getState: () => ({ panels: h.reported }) } }))
vi.mock('../workspace/canvasAccess', () => ({ resolvePanelLocation: (_ws: string, id: string) => h.placed.has(id) ? { kind: 'canvas' } : null }))
import { findFilePanel } from './filePanelLookup'

beforeEach(() => { h.panels = {}; h.reported = []; h.placed.clear(); h.rootPath = '/repo' })
const panel = (id: string) => ({ id, type: 'editor', filePath: '/repo/a.md' })

test('prefers a placed panel over an earlier unplaced record', () => {
  h.panels = { ghost: panel('ghost'), visible: panel('visible') }
  h.placed.add('visible')
  expect(findFilePanel('ws', '/repo/a.md')).toBe('visible')
})

test('prefers an open panel in another window over an unplaced local record', () => {
  h.panels = { ghost: panel('ghost') }
  h.reported = [{ workspaceId: 'ws', panelId: 'detached', type: 'editor', filePath: '/repo/a.md' }]
  expect(findFilePanel('ws', '/repo/a.md')).toBe('detached')
})

afterEach(() => vi.unstubAllGlobals())

test('ignores a closed local panel still present in the window report', () => {
  vi.stubGlobal('window', { electronAPI: { contextWindowId: () => 1 } })
  h.reported = [{ workspaceId: 'ws', panelId: 'closed', ownerWindowId: 1, ...panel('closed') }]
  expect(findFilePanel('ws', '/repo/a.md')).toBeUndefined()
  h.reported.push({ workspaceId: 'ws', panelId: 'detached', ownerWindowId: 2, ...panel('detached') })
  expect(findFilePanel('ws', '/repo/a.md')).toBe('detached')
})

// Always-On Server Fixes REQ-009 (T-I-23.3.11): a joined workspace's panel holds the server's
// locator; the agent's links give its bare path, and other windows report it bare too.
test('T-I-23.3.11 in a joined workspace a bare server path finds the panel holding its locator, and a locator finds one reported bare', () => {
  h.rootPath = 'cooperate-runtime://srv_1/repo'
  h.panels = { doc: { id: 'doc', type: 'document', filePath: 'cooperate-runtime://srv_1/repo/a.pdf' } }
  h.placed.add('doc')
  expect(findFilePanel('ws', '/repo/a.pdf')).toBe('doc')
  h.panels = {}
  h.reported = [{ workspaceId: 'ws', panelId: 'other', type: 'document', filePath: '/repo/a.pdf' }]
  expect(findFilePanel('ws', 'cooperate-runtime://srv_1/repo/a.pdf')).toBe('other')
})
