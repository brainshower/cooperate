// @vitest-environment jsdom
// Always-On Server REQ-020, REQ-030 AC9 (run log "Mirroring step 5", left for step 6): a new
// item panel is a change to the workspace. From a screen not in control of a joined workspace,
// the host's open request (EXTENSION_OPEN_REQUEST) and the user's own open make no panel, and the
// strip nudges. Bringing a panel that is already open forward is each screen's own.
// Test Plan: remote-works-like-local §4.1.3
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: vi.fn(async () => true), resolvePanelLocation: () => ({ kind: 'dock' }) }))
vi.mock('../lib/workspace/fitShownPanel', () => ({ fitShownPanel: vi.fn() }))
vi.mock('./fitExtensionPanel', () => ({ fitExtensionPanel: vi.fn() }))
vi.mock('../lib/workspace/resourceOpen', () => ({ pulseResourcePanel: vi.fn() }))
vi.mock('../lib/workspace/besideOrigin', () => ({
  resolveOriginPanel: vi.fn(async () => undefined),
  placementBesideOrigin: vi.fn(() => ({ beside: null, type: 'extension', focus: false })),
}))

import type { ExtensionOpenRequest } from '../../shared/extensionData'
import { useAppStore } from '../stores/appStore'
import { useControlStore } from '../lib/workspace/workspaceControl'
import { createExtensionPanelAt, openExtensionItemPanel } from './openExtensionItem'

const ROOT = 'cooperate-runtime://srv-1/w'
const request = (overrides: Partial<ExtensionOpenRequest> = {}): ExtensionOpenRequest => ({
  requestId: 'req-1', workspaceId: 'ws', extensionId: 'sticky-board', extensionPanelId: 'main', itemId: 'itm_1', itemName: 'Vendor renewal', recordId: null, focus: true, ...overrides,
})
const createExtensionPanel = vi.fn(() => 'new-panel')

function workspace(panels: Record<string, unknown> = {}) {
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath: ROOT, panels }], createExtensionPanel, setPanelExtensionRecord: vi.fn() } as never)
}
const watching = (inControl: boolean) => useControlStore.setState({ views: { [ROOT]: { inControl, holderName: 'home-mac' } } as never, nudge: null })

beforeEach(() => {
  createExtensionPanel.mockClear()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { contextWindowId: () => 1 }
  workspace()
})

describe('opening an item panel from a screen not in control', () => {
  it('makes no panel and nudges the strip, for the host\'s request', async () => {
    watching(false)
    const reply = await openExtensionItemPanel(request())
    expect(reply).toMatchObject({ requestId: 'req-1', panelId: null, alreadyOpen: false, error: 'not-in-control' })
    expect(createExtensionPanel).not.toHaveBeenCalled()
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
  })

  it('makes no panel for the user\'s own open from a menu', () => {
    watching(false)
    expect(createExtensionPanelAt('ws', 'sticky-board', 'main', {})).toBeNull()
    expect(createExtensionPanel).not.toHaveBeenCalled()
  })

  it('still brings forward a panel that is already open', async () => {
    watching(false)
    workspace({ shown: { id: 'shown', type: 'extension', extensionId: 'sticky-board', extensionItemId: 'itm_1' } })
    const reply = await openExtensionItemPanel(request())
    expect(reply).toMatchObject({ panelId: 'shown', alreadyOpen: true })
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('opens the panel from the screen in control', async () => {
    watching(true)
    const reply = await openExtensionItemPanel(request())
    expect(reply).toMatchObject({ panelId: 'new-panel', alreadyOpen: false })
    expect(createExtensionPanel).toHaveBeenCalledOnce()
  })

  // T-U-23.4.39: the agent's or the CLI's open (main marks it) isn't a person's change: the window
  // draws it as the agent's work, which goes into the shared layout while another screen is in control.
  it('T-U-23.4.39 opens the panel the agent asked for, with no nudge', async () => {
    watching(false)
    const reply = await openExtensionItemPanel(request({ byAgent: true, focus: false }))
    expect(reply).toMatchObject({ panelId: 'new-panel', alreadyOpen: false })
    expect(createExtensionPanel).toHaveBeenCalledOnce()
    expect(useControlStore.getState().nudge).toBeNull()
  })
})
