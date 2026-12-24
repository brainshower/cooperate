// @vitest-environment jsdom
// Extensions REQ-052 (Build Spec C-24): Open… lists what one extension saved in
// this workspace; choosing an item opens or reveals it with focus; Restore
// keeps the dialog open.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ reveal: vi.fn(async (..._args: unknown[]) => true), located: null as null | { kind: string } }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.reveal, resolvePanelLocation: () => h.located }))

import type { ExtensionItemsChanged, ExtensionItemView } from '../../shared/extensionData'
import { refusal } from '../../shared/extensionData'
import { useAppStore } from '../stores/appStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useUIStore } from '../stores/uiStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { ExtensionItemDialogs } from './ExtensionItemDialogs'
import { OpenItemDialog, openItemGroups } from './OpenItemDialog'
import { extensionView, itemView } from './extensionPanelHarness'

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const appInitial = useAppStore.getState()
const ACTIONS = ['new', 'open', 'rename', 'archive', 'delete'] as const
const kind = (id: string, label: string, plural: string, single = false) => ({ kind: id, label, plural, actions: single ? ['open' as const] : [...ACTIONS], single, records: [] })
const STICKY = extensionView()
const TRACKER = extensionView({ id: 'client-tracker', name: 'Client Tracker', icon: 'address-book', itemKinds: [kind('pipeline', 'pipeline', 'pipelines'), kind('contact-list', 'contact list', 'contact lists')] })
const item = (id: string, name: string, updatedAt: string, more: Partial<ExtensionItemView> = {}) => itemView({ id: `itm_${id}`, name, updatedAt, ...more })

let items: ExtensionItemView[]
let changed: ((change: ExtensionItemsChanged) => void) | null
const createPanel = vi.fn((..._args: unknown[]) => 'panel-new' as string | null)
const itemAction = vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true }))
const listItems = vi.fn(async (_workspaceId: string, extensionId?: string) => items.filter(entry => entry.extension === extensionId))
const onClose = vi.fn(); const onChoose = vi.fn()

const dialog = () => document.querySelector('[data-extension-open-dialog]')
const filter = () => document.querySelector<HTMLInputElement>('[data-open-item-filter]')!
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-open-item]')]
const names = () => rows().map(row => row.querySelector('span')!.textContent)
const groups = () => [...document.querySelectorAll('[data-open-item-group]')].map(label => label.textContent)
const highlighted = () => document.querySelector<HTMLElement>('[data-open-item-highlighted]')
const key = (name: string, target: Element = filter()) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
async function type(value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter(), value); filter().dispatchEvent(new Event('input', { bubbles: true })) })
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
async function render(extension = STICKY) {
  await act(async () => { root.render(<OpenItemDialog workspaceId="ws" extension={extension} onClose={onClose} onChoose={onChoose} />) })
  await settle()
}

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  items = []; changed = null
  createPanel.mockReset(); createPanel.mockReturnValue('panel-new'); itemAction.mockReset(); itemAction.mockResolvedValue({ ok: true }); listItems.mockClear(); onClose.mockClear(); onChoose.mockClear(); h.reveal.mockClear(); h.located = null
  window.electronAPI = {
    extensionItems: listItems, extensionItemAction: itemAction, contextWindowId: () => 1,
    onExtensionItemsChanged: (listener: (change: ExtensionItemsChanged) => void) => { changed = listener; return () => { changed = null } },
    extensionList: vi.fn(async () => useExtensionsStore.getState().entries), extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
    extensionApprovals: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}),
  } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/proj', panels: {} } as never], selectedWorkspaceId: 'ws', createExtensionPanel: createPanel as never })
  useExtensionsStore.setState({ installed: [STICKY, TRACKER], installedLoaded: true, entries: [STICKY, TRACKER].map(view => ({ manifest: { id: view.id, name: view.name, panels: [{ id: 'main', label: view.name }] }, enabled: true, installed: true, source: 'sideload', rootDir: '/x' }) as never) })
  useTransientNoticeStore.setState({ notice: null })
  useWindowPanelStore.setState({ panels: [] })
})
afterEach(() => { act(() => root.unmount()); root = createRoot(host); useUIStore.setState({ extensionItemDialog: null }); useAppStore.setState(appInitial, true); useExtensionsStore.setState({ installed: [], entries: [] }) })

describe('Open…', () => {
  it('T-U-131: is titled "Open in <Extension>" with its icon; the "Filter by name" field is focused; items come newest change first', async () => {
    items = [item('000001', 'Kitchen remodel', '2026-11-01T10:00:00.000Z'), item('000002', 'Vendor renewal', '2026-11-12T09:00:00.000Z'), item('000003', 'Q1 planning', '2026-11-05T08:00:00.000Z')]
    await render()
    expect(dialog()!.querySelector('h3')!.textContent).toBe('Open in Sticky Board')
    expect(dialog()!.querySelector('h3 svg')).not.toBeNull()
    expect(filter().placeholder).toBe('Filter by name')
    expect(document.activeElement).toBe(filter())
    expect(listItems).toHaveBeenCalledWith('ws', 'sticky-board')
    expect(names()).toStrictEqual(['Vendor renewal', 'Q1 planning', 'Kitchen remodel'])
    // One kind: no group label. The first row is highlighted and says Open.
    expect(groups()).toStrictEqual([])
    expect(highlighted()!.dataset.openItem).toBe('itm_000002')
    expect(highlighted()!.querySelector('[data-open-item-hint]')!.textContent).toBe('Open')
    expect(document.querySelectorAll('[data-open-item-hint]')).toHaveLength(1)
  })

  it('T-U-131: with several kinds the items sit under each kind\'s plural label, capitalised as New ▸ shows a kind, in declared order, and Archived comes last with Restore', async () => {
    const of = (id: string, name: string, itemKind: string, updatedAt: string, archived = false) => item(id, name, updatedAt, { extension: 'client-tracker', kind: itemKind, archived, readOnly: archived ? 'archived' : null })
    items = [
      of('0000c1', 'Conference leads', 'contact-list', '2026-11-12T12:00:00.000Z'), of('0000a1', 'Partner pilots, 2025', 'pipeline', '2026-11-12T13:00:00.000Z', true),
      of('0000p1', 'New business, Q1', 'pipeline', '2026-11-02T00:00:00.000Z'), of('0000c2', 'Northwind team', 'contact-list', '2026-11-12T12:30:00.000Z'),
      of('0000p2', 'Enterprise renewals', 'pipeline', '2026-11-10T00:00:00.000Z'), of('0000a2', 'Old contacts', 'contact-list', '2026-10-01T00:00:00.000Z', true),
    ]
    await render(TRACKER)
    expect(groups()).toStrictEqual(['Pipelines', 'Contact lists', 'Archived'])
    expect([...document.querySelectorAll('[role="group"]')].map(group => group.getAttribute('aria-label'))).toStrictEqual(['Pipelines', 'Contact lists', 'Archived'])
    expect(names()).toStrictEqual(['Enterprise renewals', 'New business, Q1', 'Northwind team', 'Conference leads', 'Partner pilots, 2025', 'Old contacts'])
    const archived = rows().filter(row => row.hasAttribute('data-open-item-archived'))
    expect(archived.map(row => row.dataset.openItem)).toStrictEqual(['itm_0000a1', 'itm_0000a2'])
    for (const row of archived) expect(row.querySelector('[data-open-item-restore]')!.textContent).toBe('Restore')
    expect(rows().filter(row => !row.hasAttribute('data-open-item-archived')).every(row => !row.querySelector('[data-open-item-restore]'))).toBe(true)
    // A kind with nothing saved has no label.
    items = items.filter(entry => entry.kind !== 'contact-list')
    await act(async () => { changed!({ workspaceId: 'ws', itemId: 'itm_0000c1', kind: 'deleted' }) }); await settle()
    expect(groups()).toStrictEqual(['Pipelines', 'Archived'])
  })

  it('T-U-131: the grouping itself: one kind has no label; a kind with one item per workspace is not listed; equal times fall back to the name', () => {
    const mixed = { itemKinds: [kind('board', 'board', 'boards'), kind('inbox', 'inbox', 'inboxes', true)] }
    const list = [item('000001', 'B', '2026-11-01T00:00:00.000Z'), item('000002', 'A', '2026-11-01T00:00:00.000Z'), item('000003', 'Inbox', '2026-11-12T00:00:00.000Z', { kind: 'inbox' }), item('000004', 'No time', undefined as never)]
    expect(openItemGroups(mixed, list, '', 'Archived')).toStrictEqual([{ label: null, archived: false, items: [list[1], list[0], list[3]] }])
    expect(openItemGroups(mixed, list, '  no T', 'Archived')).toStrictEqual([{ label: null, archived: false, items: [list[3]] }])
    expect(openItemGroups(mixed, [], '', 'Archived')).toStrictEqual([])
  })

  it('T-U-131: a group label is the declared plural with its first letter a capital and the rest as written; the kinds themselves are not changed', () => {
    const declared = { itemKinds: [kind('pipeline', 'pipeline', 'pipelines'), kind('contact-list', 'contact list', 'contact lists'), kind('okr', 'OKR', 'OKRs'), kind('ipad', 'iPad', 'iPad layouts'), kind('bare', 'bare', '')] }
    const before = JSON.stringify(declared)
    const of = (id: string, itemKind: string) => item(id, itemKind, '2026-11-01T00:00:00.000Z', { kind: itemKind })
    const list = [of('000001', 'pipeline'), of('000002', 'contact-list'), of('000003', 'okr'), of('000004', 'ipad'), of('000005', 'bare')]
    expect(openItemGroups(declared, list, '', 'Archived').map(group => group.label)).toStrictEqual(['Pipelines', 'Contact lists', 'OKRs', 'IPad layouts', ''])
    expect(JSON.stringify(declared)).toBe(before)
  })

  it('T-U-131: typing filters by name, in every group, without regard to case; a filter that matches nothing lists nothing', async () => {
    items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z'), item('000002', 'Q1 planning', '2026-11-02T00:00:00.000Z'), item('000003', 'Renewals 2025', '2026-11-01T00:00:00.000Z', { archived: true })]
    await render()
    await type('RENEW')
    expect(names()).toStrictEqual(['Vendor renewal', 'Renewals 2025'])
    expect(groups()).toStrictEqual(['Archived'])
    await type('zzz')
    expect(rows()).toStrictEqual([])
    // Not the "nothing saved" line: the extension has items.
    expect(document.querySelector('[data-open-item-empty]')).toBeNull()
    await key('Enter')
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('T-U-131: the arrow keys move the highlight (wrapping), Enter opens the highlighted item, Escape closes', async () => {
    items = [item('000001', 'First', '2026-11-03T00:00:00.000Z'), item('000002', 'Second', '2026-11-02T00:00:00.000Z'), item('000003', 'Third', '2026-11-01T00:00:00.000Z')]
    await render()
    await key('ArrowDown')
    expect(highlighted()!.dataset.openItem).toBe('itm_000002')
    expect(highlighted()!.getAttribute('aria-selected')).toBe('true')
    await key('ArrowUp'); await key('ArrowUp')
    expect(highlighted()!.dataset.openItem).toBe('itm_000003')
    await key('ArrowDown')
    expect(highlighted()!.dataset.openItem).toBe('itm_000001')
    await key('ArrowDown'); await key('Enter')
    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose.mock.calls[0]![0]).toMatchObject({ id: 'itm_000002', name: 'Second' })
    expect(onClose).not.toHaveBeenCalled()
    await key('Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('T-U-131: clicking a row chooses it; pointing at a row highlights it', async () => {
    items = [item('000001', 'First', '2026-11-03T00:00:00.000Z'), item('000002', 'Second', '2026-11-02T00:00:00.000Z')]
    await render()
    await act(async () => { rows()[1]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })) })
    expect(highlighted()!.dataset.openItem).toBe('itm_000002')
    await act(async () => { rows()[1]!.click() })
    expect(onChoose.mock.calls[0]![0]).toMatchObject({ id: 'itm_000002' })
  })

  it('T-U-131: Restore restores the item as the user and keeps the dialog open, the item back among the others', async () => {
    items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z'), item('000002', 'Q1 planning', '2026-11-02T00:00:00.000Z', { archived: true, readOnly: 'archived' })]
    itemAction.mockImplementation(async () => { items = items.map(entry => ({ ...entry, archived: false, readOnly: null })); return { ok: true } })
    await render()
    expect(groups()).toStrictEqual(['Archived'])
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-open-item-restore]')!.click() }); await settle()
    expect(itemAction).toHaveBeenCalledWith({ action: 'restore', workspaceId: 'ws', itemId: 'itm_000002' })
    expect(onChoose).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog()).not.toBeNull()
    expect(groups()).toStrictEqual([])
    expect(names()).toStrictEqual(['Vendor renewal', 'Q1 planning'])
    expect(document.querySelector('[data-open-item-restore]')).toBeNull()
  })

  it('T-U-131: a Restore that is refused leaves the item archived, says so once, and the dialog stays', async () => {
    items = [item('000002', 'Q1 planning', '2026-11-02T00:00:00.000Z', { archived: true, readOnly: 'archived' })]
    itemAction.mockResolvedValue(refusal('write-failed', 'no'))
    await render()
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-open-item-restore]')!.click() }); await settle()
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: 'Couldn\'t restore the board' })
    expect(groups()).toStrictEqual(['Archived'])
    expect(dialog()).not.toBeNull()
    // Enter on the Restore button is the button's, not "open the highlighted item".
    await key('Enter', document.querySelector('[data-open-item-restore]')!)
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('T-U-131: an item whose folder is gone is shown muted, as "missing", with no Restore, and can still be chosen', async () => {
    items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z'), item('000002', 'Lost board', '2026-11-02T00:00:00.000Z', { missing: true }), item('000003', 'Lost and archived', '2026-11-01T00:00:00.000Z', { missing: true, archived: true })]
    await render()
    const lost = rows().filter(row => row.hasAttribute('data-open-item-missing'))
    expect(lost.map(row => row.dataset.openItem)).toStrictEqual(['itm_000002', 'itm_000003'])
    for (const row of lost) {
      expect(row.className).toContain('text-muted')
      expect(row.textContent).toContain('missing')
      expect(row.querySelector('[data-open-item-restore]')).toBeNull()
    }
    expect(rows()[0]!.className).toContain('text-primary')
    await act(async () => { lost[0]!.click() })
    expect(onChoose.mock.calls[0]![0]).toMatchObject({ id: 'itm_000002', missing: true })
  })

  it('T-U-158: with no items the dialog shows only its title and "Nothing saved in this workspace yet.": no filter field, no other text; Escape still closes', async () => {
    await render()
    const body = dialog()!
    expect(document.querySelector('[data-open-item-filter]')).toBeNull()
    expect(body.querySelectorAll('input')).toHaveLength(0)
    // The dialog itself holds the keyboard, so Escape reaches it.
    expect(document.activeElement).toBe(body)
    expect(body.querySelector('[data-open-item-empty]')!.textContent).toBe('Nothing saved in this workspace yet.')
    expect(rows()).toStrictEqual([])
    expect(groups()).toStrictEqual([])
    // Below the title there is that one line, nothing else: no hint, no button.
    expect(body.textContent).toBe('Open in Sticky Board' + 'Nothing saved in this workspace yet.')
    expect(body.querySelectorAll('button')).toHaveLength(0)
    await key('ArrowDown', body); await key('Enter', body)
    expect(onChoose).not.toHaveBeenCalled()
    await key('Escape', body)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('T-U-158: an extension whose only saved item is of a one-per-workspace kind has nothing to list: the line, and no filter', async () => {
    const mixed = extensionView({ itemKinds: [kind('board', 'board', 'boards'), kind('inbox', 'inbox', 'inboxes', true)] })
    items = [item('000001', 'Inbox', '2026-11-12T00:00:00.000Z', { kind: 'inbox' })]
    await render(mixed)
    expect(document.querySelector('[data-open-item-empty]')!.textContent).toBe('Nothing saved in this workspace yet.')
    expect(document.querySelector('[data-open-item-filter]')).toBeNull()
  })

  it('T-U-158: when a first item is saved while the empty dialog is open, the filter appears, focused, above the item', async () => {
    await render()
    expect(document.querySelector('[data-open-item-filter]')).toBeNull()
    items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z')]
    await act(async () => { changed!({ workspaceId: 'ws', itemId: 'itm_000001', kind: 'changed' }) }); await settle()
    expect(document.querySelector('[data-open-item-empty]')).toBeNull()
    expect(document.activeElement).toBe(filter())
    expect(names()).toStrictEqual(['Vendor renewal'])
    // An archived item is still something saved: the filter stays.
    items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z', { archived: true })]
    await act(async () => { changed!({ workspaceId: 'ws', itemId: 'itm_000001', kind: 'changed' }) }); await settle()
    expect(document.querySelector('[data-open-item-filter]')).not.toBeNull()
    expect(groups()).toStrictEqual(['Archived'])
  })

  it('T-U-158: a list that could not be read is shown as nothing saved, with no filter, and Escape closes', async () => {
    listItems.mockImplementationOnce(async () => { throw new Error('unreadable') })
    await render()
    expect(document.querySelector('[data-open-item-empty]')!.textContent).toBe('Nothing saved in this workspace yet.')
    expect(document.querySelector('[data-open-item-filter]')).toBeNull()
    await key('Escape', dialog()!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('T-U-158: while the list is still loading neither the line nor the filter is shown, the dialog holds the focus and Escape closes it; the items show when the list arrives', async () => {
    let answer: (list: ExtensionItemView[]) => void = () => {}
    listItems.mockImplementationOnce(() => new Promise<ExtensionItemView[]>(resolve => { answer = resolve }))
    await render()
    expect(document.querySelector('[data-open-item-empty]')).toBeNull()
    // Nor is the filter, until there is something to filter.
    expect(document.querySelector('[data-open-item-filter]')).toBeNull()
    expect(document.activeElement).toBe(dialog())
    // Escape closes meanwhile: other keys do nothing, there being nothing to choose.
    await key('ArrowDown', dialog()!); await key('Enter', dialog()!)
    expect(onClose).not.toHaveBeenCalled(); expect(onChoose).not.toHaveBeenCalled()
    await key('Escape', dialog()!)
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () => { answer([item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z')]) }); await settle()
    expect(document.querySelector('[data-open-item-empty]')).toBeNull()
    expect(names()).toStrictEqual(['Vendor renewal'])
  })

  it('T-U-158: a list that could not be read and is then read shows its items, with the filter, in place of the line', async () => {
    listItems.mockImplementationOnce(async () => { throw new Error('unreadable') })
    await render()
    expect(document.querySelector('[data-open-item-empty]')).not.toBeNull()
    items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z')]
    await act(async () => { changed!({ workspaceId: 'ws', itemId: 'itm_000001', kind: 'changed' }) }); await settle()
    expect(document.querySelector('[data-open-item-empty]')).toBeNull()
    expect(document.activeElement).toBe(filter())
    expect(names()).toStrictEqual(['Vendor renewal'])
  })
})

describe('Open… → choosing an item', () => {
  const PLACE = { placement: { target: 'dock' as const, zone: 'center' as const }, placed: vi.fn() }
  async function ask() {
    await act(async () => {
      root.render(<ExtensionItemDialogs />)
      useUIStore.getState().setExtensionItemDialog({ type: 'open', workspaceId: 'ws', extensionId: 'sticky-board', place: PLACE })
    })
    await settle()
  }
  beforeEach(() => { PLACE.placed.mockClear(); items = [item('000001', 'Vendor renewal', '2026-11-03T00:00:00.000Z'), item('000002', 'Q1 planning', '2026-11-02T00:00:00.000Z')] })

  it('T-U-131: an item that is not open opens where the menu was used, with focus, and the dialog closes', async () => {
    h.located = { kind: 'dock' }
    await ask()
    await key('ArrowDown'); await key('Enter')
    expect(dialog()).toBeNull()
    await vi.waitFor(() => expect(h.reveal).toHaveBeenCalledWith('ws', 'panel-new', { retry: true }))
    expect(createPanel).toHaveBeenCalledWith('ws', 'sticky-board', 'main', undefined, { target: 'dock', zone: 'center' }, 'Q1 planning', { itemId: 'itm_000002', recordId: null })
    expect(PLACE.placed).toHaveBeenCalledWith('panel-new')
  })

  it('T-U-131: an item that is already open is revealed with focus, never opened twice', async () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/proj', panels: { 'panel-open': { id: 'panel-open', type: 'extension', extensionId: 'sticky-board', extensionItemId: 'itm_000001' } } } as never] })
    await ask()
    await act(async () => { rows()[0]!.click() })
    await vi.waitFor(() => expect(h.reveal).toHaveBeenCalledWith('ws', 'panel-open'))
    expect(createPanel).not.toHaveBeenCalled()
    expect(PLACE.placed).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
  })

  it('T-U-131: an item open in another window is brought forward there', async () => {
    useWindowPanelStore.setState({ panels: [{ panelId: 'panel-far', workspaceId: 'ws', type: 'extension', extensionItemId: 'itm_000001', ownerWindowId: 7, title: 'Vendor renewal' } as never] })
    await ask()
    await act(async () => { rows()[0]!.click() })
    await vi.waitFor(() => expect(h.reveal).toHaveBeenCalledWith('ws', 'panel-far'))
    expect(createPanel).not.toHaveBeenCalled()
  })

  it('T-U-131: Escape closes the dialog and opens nothing', async () => {
    await ask()
    await key('Escape')
    expect(dialog()).toBeNull()
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
    expect(createPanel).not.toHaveBeenCalled()
    expect(h.reveal).not.toHaveBeenCalled()
  })
})
