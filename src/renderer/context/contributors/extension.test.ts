// Test Plan: context-service §4.1.19
import { describe, expect, it, vi } from 'vitest'

// The workspace in front is a local one (the served overlay, REQ-030, is the joined case).
vi.mock('../../stores/appStore', () => ({ useAppStore: Object.assign(() => undefined, { getState: () => ({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath: '/work', panels: {} }] }) }) }))
import type { ExtensionView } from '../../../shared/extensionData'
import type { ExtensionListEntry } from '../../../shared/extensions'
import { useExtensionsStore } from '../../stores/extensionsStore'
import { contributeExtension, extensionContributor } from './extension'

describe('extension contributor (REQ-019)', () => {
  it('T-U-033 extension(extensionId, name) leaf and nothing else', () => {
    expect(contributeExtension('acme.notes', 'Acme Notes', 'Notes panel').levels).toEqual([
      { kind: 'extension', id: 'acme.notes', label: 'Acme Notes', detail: { truncated: false } },
    ])
    expect(contributeExtension('acme.notes', undefined, 'Notes panel').levels[0].label).toBe('Notes panel')
    expect(contributeExtension(undefined, undefined, '').levels[0]).toEqual({ kind: 'extension', id: null, label: 'Extension', detail: { truncated: false } })
  })

  it('T-U-125 Extensions REQ-050: an extension panel is named by the name the user saved in Settings, not the one its code declares', () => {
    const panel = { id: 'pnl_1', type: 'extension', title: 'Board', extensionId: 'sticky-board' } as unknown as Parameters<typeof extensionContributor>[0]
    const ctx = { workspaceId: 'ws', windowId: 1, selection: null, panelElement: null }
    useExtensionsStore.setState({ entries: [{ manifest: { id: 'sticky-board', name: 'Sticky Board' } } as ExtensionListEntry], installed: [] })
    expect(extensionContributor(panel, ctx).levels[0].label).toBe('Sticky Board')
    useExtensionsStore.setState({ installed: [{ id: 'sticky-board', name: 'Loose notes' } as ExtensionView] })
    expect(extensionContributor(panel, ctx).levels[0].label).toBe('Loose notes')
    useExtensionsStore.setState({ entries: [], installed: [] })
  })
})
