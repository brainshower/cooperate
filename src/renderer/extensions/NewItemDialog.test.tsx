// @vitest-environment jsdom
// Extensions REQ-051.5 (Build Spec C-23): the New <kind>… dialog, and what
// Create does: the item is made as the user and opens where the menu was used.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ reveal: vi.fn(async (..._args: unknown[]) => true), located: null as null | { kind: string } }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.reveal, resolvePanelLocation: () => h.located }))

import { t } from '../../shared/i18n'
import { refusal } from '../../shared/extensionData'
import { useAppStore } from '../stores/appStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useUIStore } from '../stores/uiStore'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { ExtensionItemDialogs } from './ExtensionItemDialogs'
import { NewItemDialog } from './NewItemDialog'
import { extensionView, itemView } from './extensionPanelHarness'

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const appInitial = useAppStore.getState()
const createPanel = vi.fn((..._args: unknown[]) => 'panel-new' as string | null)
const itemAction = vi.fn(async (_request: unknown): Promise<unknown> => null)
const MADE = itemView({ id: 'itm_aaa111', name: 'Vendor renewal' })
const CANVAS = { placement: { target: 'canvas' as const, canvasPanelId: 'canvas-2' }, position: { x: 40, y: 60 } }

const dialog = () => document.querySelector('[data-extension-new-dialog]')
const field = () => document.querySelector<HTMLInputElement>('[data-extension-new-field]')!
const button = (text: string) => [...document.querySelectorAll('button')].find(item => item.textContent === text)!
const create = () => button(t('extensions:dialogs.new.confirm'))
async function type(value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value); field().dispatchEvent(new Event('input', { bubbles: true })) })
}
const submit = () => act(async () => { field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 0)) })
const notice = () => useTransientNoticeStore.getState().notice

beforeEach(() => {
  createPanel.mockReset(); createPanel.mockReturnValue('panel-new'); itemAction.mockReset(); itemAction.mockResolvedValue(MADE); h.reveal.mockClear(); h.located = null
  window.electronAPI = {
    extensionItemAction: itemAction, contextWindowId: () => 1,
    extensionList: vi.fn(async () => useExtensionsStore.getState().entries), extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
    extensionApprovals: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}),
  } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/proj', panels: {} } as never], selectedWorkspaceId: 'ws', createExtensionPanel: createPanel as never })
  useExtensionsStore.setState({ installed: [extensionView()], installedLoaded: true,
    entries: [{ manifest: { id: 'sticky-board', name: 'Sticky Board', panels: [{ id: 'board', label: 'Sticky Board' }] }, enabled: true, installed: true, source: 'sideload', rootDir: '/x' } as never] })
  useTransientNoticeStore.setState({ notice: null })
})
afterEach(() => { act(() => root.unmount()); root = createRoot(host); useUIStore.setState({ extensionItemDialog: null }); useAppStore.setState(appInitial, true); useExtensionsStore.setState({ installed: [], entries: [] }) })

describe('the New <kind>… dialog', () => {
  const onCancel = vi.fn(); const onCreate = vi.fn()
  const render = (kindLabel = 'board') => act(async () => { root.render(<NewItemDialog kindLabel={kindLabel} icon="note" onCancel={onCancel} onCreate={onCreate} />) })
  beforeEach(() => { onCancel.mockClear(); onCreate.mockClear() })

  it('T-U-130 is titled "New <kind>" with the extension\'s icon, and has a "Name" field, empty and focused', async () => {
    await render()
    expect(dialog()!.querySelector('h3')!.textContent).toBe('New board')
    expect(dialog()!.querySelector('h3 svg')).not.toBeNull()
    expect(dialog()!.querySelector('label')!.textContent).toBe('Name')
    expect(dialog()!.querySelector('label')!.getAttribute('for')).toBe(field().id)
    expect(field().value).toBe('')
    expect(document.activeElement).toBe(field())
    await render('contact list')
    expect(dialog()!.querySelector('h3')!.textContent).toBe('New contact list')
  })

  it('T-U-130 has Cancel and Create; Create is disabled while the name is blank and Enter then makes nothing', async () => {
    await render()
    expect(button(t('common:actions.cancel'))).toBeTruthy()
    expect(create().textContent).toBe('Create')
    for (const blank of ['', '   ']) {
      await type(blank)
      expect(create().disabled).toBe(true)
      await submit()
    }
    expect(onCreate).not.toHaveBeenCalled()
    await type('  Vendor renewal ')
    expect(create().disabled).toBe(false)
    await submit()
    expect(onCreate).toHaveBeenCalledWith('Vendor renewal')
  })

  it('T-U-130 Cancel and Escape close it and make nothing', async () => {
    await render()
    await type('Vendor renewal')
    await act(async () => { button(t('common:actions.cancel')).click() })
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(onCreate).not.toHaveBeenCalled()
  })
})

describe('New <kind>… → Create', () => {
  const ask = (place = CANVAS as Record<string, unknown>, kind = 'board') => act(async () => {
    root.render(<ExtensionItemDialogs />)
    useUIStore.getState().setExtensionItemDialog({ type: 'new', workspaceId: 'ws', extensionId: 'sticky-board', kind, place })
  })

  it('T-U-130 makes the item as the user and opens it on the canvas, at the point, where the menu was used', async () => {
    h.located = { kind: 'canvas' }
    await ask()
    expect(dialog()!.querySelector('h3')!.textContent).toBe('New board')
    await type('Vendor renewal')
    await submit()
    // The user's own bridge call: the main process logs it as the user's.
    expect(itemAction).toHaveBeenCalledWith({ action: 'new', workspaceId: 'ws', extensionId: 'sticky-board', kind: 'board', name: 'Vendor renewal' })
    await vi.waitFor(() => expect(createPanel).toHaveBeenCalledTimes(1))
    expect(createPanel).toHaveBeenCalledWith('ws', 'sticky-board', 'board', { x: 40, y: 60 }, { target: 'canvas', canvasPanelId: 'canvas-2' }, 'Vendor renewal', { itemId: 'itm_aaa111', recordId: null })
    // The placement focuses a new canvas window; nothing else moves the view.
    expect(CANVAS.placement).not.toHaveProperty('focus')
    expect(h.reveal).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
    expect(notice()).toBeNull()
  })

  it('T-U-130 with no canvas it opens as a tab where the menu was used and is brought forward', async () => {
    const placed = vi.fn()
    h.located = { kind: 'dock' }
    await ask({ placement: { target: 'dock', zone: 'center' }, placed })
    await type('Vendor renewal')
    await submit()
    await vi.waitFor(() => expect(h.reveal).toHaveBeenCalledWith('ws', 'panel-new', { retry: true }))
    expect(createPanel).toHaveBeenCalledWith('ws', 'sticky-board', 'board', undefined, { target: 'dock', zone: 'center' }, 'Vendor renewal', { itemId: 'itm_aaa111', recordId: null })
    expect(placed).toHaveBeenCalledWith('panel-new')
  })

  it('T-U-130 Cancel makes nothing and opens nothing', async () => {
    await ask()
    await type('Vendor renewal')
    await act(async () => { button(t('common:actions.cancel')).click() })
    expect(dialog()).toBeNull()
    expect(itemAction).not.toHaveBeenCalled()
    expect(createPanel).not.toHaveBeenCalled()
  })

  it('T-U-130 a refusal, or a bridge that fails, opens nothing and says so once', async () => {
    for (const answer of [() => Promise.resolve(refusal('not-local', 'no')), () => Promise.reject(new Error('gone')), () => Promise.resolve(null)]) {
      useTransientNoticeStore.setState({ notice: null })
      itemAction.mockImplementationOnce(answer)
      await ask()
      await type('Vendor renewal')
      await submit()
      await vi.waitFor(() => expect(notice()).not.toBeNull())
      expect(notice()).toMatchObject({ state: 'error', lead: 'Couldn\'t make the board', what: t('extensions:menu.failed.nothingChanged') })
      expect(createPanel).not.toHaveBeenCalled()
      expect(dialog()).toBeNull()
    }
  })

  it('T-U-130 the dialog closes by itself when its extension is removed while it is up', async () => {
    await ask()
    expect(dialog()).not.toBeNull()
    await act(async () => { useExtensionsStore.setState({ installed: [extensionView({ removed: true })] }) })
    expect(dialog()).toBeNull()
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
  })
})
