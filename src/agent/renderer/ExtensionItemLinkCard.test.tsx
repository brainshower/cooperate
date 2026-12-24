// The item link card (Extensions REQ-042.2, Build Spec C-12): what `data_new`
// and `extension_open` leave in the agent's message.
// Test Plan: extensions §4.6.7
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionItemsChanged, ExtensionItemView, ExtensionView } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { useExtensionsStore } from '../../renderer/stores/extensionsStore'
import type { ToolMessage } from './codingStore'
import { ActivityNavigationProvider } from './activityNavigation'

const opened = vi.hoisted(() => ({ showExtension: vi.fn(async () => {}), openExtensionItemAsUser: vi.fn(async () => {}) }))
vi.mock('../../renderer/extensions/openExtensionItem', () => opened)
import { ExtensionItemLinkCard } from './ExtensionItemLinkCard'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const extension: ExtensionView = { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 1, state: 'ready', origin: 'agent', removed: false, whenToUse: '',
  howTo: null, serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: '' }, itemKinds: [], recordKinds: [] }
const item = (overrides: Partial<ExtensionItemView> = {}): ExtensionItemView => ({ id: 'itm_1a2b3c', name: 'Competitor pricing', kind: 'board', extension: 'sticky-board',
  savedIn: 'workspace', path: '.cooperate/extensions/sticky-board/competitor-pricing', archived: false, missing: false, readOnly: null, ...overrides })
const dataNew = (overrides: Partial<ToolMessage> = {}): ToolMessage => ({ type: 'tool', id: 'new-1', toolCallId: 'new-1', name: 'data_new', args: { extension: 'sticky-board', name: 'Competitor pricing' }, status: 'success',
  result: JSON.stringify({ item: { id: 'itm_1a2b3c', name: 'Competitor pricing', extension: { id: 'sticky-board', name: 'Sticky Board', version: 1 }, kind: 'board', savedIn: 'workspace', open: true, inControl: true } }), ...overrides })
const extensionOpen = (extra: Record<string, unknown> = {}): ToolMessage => ({ type: 'tool', id: 'open-1', toolCallId: 'open-1', name: 'extension_open', args: { item: 'itm_1a2b3c' }, status: 'success',
  result: JSON.stringify({ panelId: 'p1', item: { id: 'itm_1a2b3c', name: 'Competitor pricing' }, record: null, focused: false, alreadyOpen: false, ...extra }) })

let host: HTMLDivElement
let root: Root
let current: ExtensionItemView | null
let changed: (payload: ExtensionItemsChanged) => void
let api: { extensionItem: ReturnType<typeof vi.fn>; extensionItemAction: ReturnType<typeof vi.fn>; onExtensionItemsChanged: ReturnType<typeof vi.fn>; extensionList: ReturnType<typeof vi.fn>; onExtensionsChanged: ReturnType<typeof vi.fn> }

async function render(msg: ToolMessage) {
  await act(async () => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws" sourcePanelId="chat-panel"><ExtensionItemLinkCard msg={msg} /></ActivityNavigationProvider>))
}
const card = () => host.querySelector<HTMLButtonElement>('[data-item-card]')
const label = () => card()?.querySelector('[data-item-card-label]')

beforeEach(() => {
  current = item()
  api = {
    extensionItem: vi.fn(async () => current),
    extensionItemAction: vi.fn(async () => ({ ok: true })),
    onExtensionItemsChanged: vi.fn((cb: (payload: ExtensionItemsChanged) => void) => { changed = cb; return () => {} }),
    extensionList: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}),
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api })
  useExtensionsStore.setState({ entries: [], installed: [extension], approvals: [], installedLoaded: true, refresh: async () => {} })
  opened.openExtensionItemAsUser.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the item link card (REQ-042.2)', () => {
  it('reopens the particular record from a persisted show result and reports a failure', async () => {
    const msg = { ...extensionOpen({ record: 'note-7', targetShown: true }), name: 'show_target', args: { kind: 'extension', id: 'itm_1a2b3c', itemId: 'note-7' } }
    await render(msg)
    await act(async () => card()!.click())
    expect(api.extensionItemAction).toHaveBeenCalledWith({ action: 'showRecord', workspaceId: 'ws', itemId: 'itm_1a2b3c', recordId: 'note-7', originPanelId: 'chat-panel' })
    api.extensionItemAction.mockResolvedValueOnce({ ok: false })
    await act(async () => card()!.click())
    expect(label()?.textContent).toBe(t('extensions:itemLink.recordUnavailable'))
  })
  it('T-U-111 shows the extension\'s icon, the item\'s name and Open, as one control', async () => {
    await render(dataNew())
    expect(card()?.style.getPropertyValue('--hue')).toBe('var(--panel-extension)')
    expect(card()?.tagName).toBe('BUTTON')
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(label()?.textContent).toBe('Competitor pricing')
    expect(card()?.getAttribute('aria-label')).toBe(t('extensions:itemLink.open', { name: 'Competitor pricing' }))
    expect((card()!.querySelector('[data-item-card-tile] svg') as SVGElement).style.color).toBe('var(--panel-extension)')
    expect(card()!.querySelector('[data-made-open]')).toBeTruthy()
    expect(api.extensionItem).toHaveBeenCalledWith('ws', 'itm_1a2b3c')
  })

  it('T-U-111 clicking opens or focuses the item beside the chat, as the user', async () => {
    await render(dataNew())
    act(() => card()!.click())
    expect(opened.openExtensionItemAsUser).toHaveBeenCalledWith('ws', 'itm_1a2b3c', { originPanelId: 'chat-panel' })
  })

  it('T-U-111 an extension_open result makes the same card, finding the extension through the item', async () => {
    await render(extensionOpen())
    expect(label()?.textContent).toBe('Competitor pricing')
    expect((card()!.querySelector('[data-item-card-tile] svg') as SVGElement).style.color).toBe('var(--panel-extension)')
    act(() => card()!.click())
    expect(opened.openExtensionItemAsUser).toHaveBeenCalledWith('ws', 'itm_1a2b3c', { originPanelId: 'chat-panel' })
  })

  it('T-U-111 follows a rename live', async () => {
    await render(dataNew())
    current = item({ name: 'Pricing, Q4' })
    await act(async () => changed({ workspaceId: 'ws', itemId: 'itm_1a2b3c', kind: 'changed' }))
    expect(label()?.textContent).toBe('Pricing, Q4')
  })

  it('T-U-111 ignores changes to other items and other workspaces', async () => {
    await render(dataNew())
    await act(async () => { changed({ workspaceId: 'ws', itemId: 'itm_ffffff', kind: 'deleted' }); changed({ workspaceId: 'other', itemId: 'itm_1a2b3c', kind: 'deleted' }) })
    expect(card()?.dataset.itemCardState).toBe('ready')
  })

  it('T-U-111 survives a restart: rebuilt from the persisted result and the live item', async () => {
    current = item({ name: 'Renamed while closed' })
    // A reloaded chat has only the stored result text.
    await render({ ...dataNew(), id: 'reloaded' })
    expect(label()?.textContent).toBe('Renamed while closed')
  })

  it('T-U-111 shows muted "not found" once the item is deleted, and no longer opens', async () => {
    await render(dataNew())
    await act(async () => changed({ workspaceId: 'ws', itemId: 'itm_1a2b3c', kind: 'deleted' }))
    expect(card()?.dataset.itemCardState).toBe('not-found')
    expect(label()?.textContent).toBe('Competitor pricing')
    expect(card()?.textContent).toContain('Deleted')
    expect(label()?.className).toContain('text-[var(--text-muted)]')
    expect((card()!.querySelector('[data-item-card-tile] svg') as SVGElement).style.color).toBe('var(--text-muted)')
    expect(card()!.querySelector('[data-made-open]')).toBeNull()
    act(() => card()!.click())
    expect(opened.openExtensionItemAsUser).not.toHaveBeenCalled()
  })

  it('T-U-111 an item deleted before the chat was reopened also reads not found', async () => {
    current = null
    await render(dataNew())
    expect(card()?.dataset.itemCardState).toBe('not-found')
  })

  it('T-U-111 a refused call or a result naming no item is a tool row, not a card', async () => {
    await render(dataNew({ status: 'error', error: 'no-such-kind' }))
    expect(card()).toBeNull()
    await render(dataNew({ result: JSON.stringify({ item: { name: 'No id' } }) }))
    expect(card()).toBeNull()
    await render(dataNew({ result: 'made it' }))
    expect(card()).toBeNull()
    expect(host.textContent).not.toBe('')
  })
})
