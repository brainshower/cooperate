// Settings → Extensions — installed extensions and transfer
// Extensions REQ-048, Build Spec C-16. The installed
// list with Remove…, the empty screen, and nothing left of the catalog.
// Test Plans: extensions §4.8.1, extension-import-export §1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionView } from '../../shared/extensionData'
import type { AccessEntry } from '../../shared/extensionDeclaration'
import { t } from '../../shared/i18n'
import * as ipcChannels from '../../shared/ipc-channels'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { useExtensionsStore } from '../stores/extensionsStore'
import { SETTINGS_REGISTRY, searchSettings } from './registry'
import { requestExtensionEntry, useExtensionEntryFocus } from './extensionEntryFocus'
import { ExtensionsIntroMore } from './ExtensionsIntroMore'
import { ExtensionsSettings } from './ExtensionsSettings'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const access = [
  { id: 'scope:workspace.read', kind: 'scope', scope: 'workspace.read' },
  { id: 'own', kind: 'own', records: 'notes' },
  { id: 'scope:ui.notify', kind: 'scope', scope: 'ui.notify' },
] as unknown as AccessEntry[]
function extension(overrides: Partial<ExtensionView> = {}): ExtensionView {
  return { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 4, state: 'ready', origin: 'agent', removed: false,
    whenToUse: 'Loose notes that belong together but aren\'t tasks yet.', howTo: null, serverBacked: false, access, buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: 'Loose notes that belong together but aren\'t tasks yet.' },
    itemKinds: [{ kind: 'board', label: 'board', plural: 'boards', actions: ['new', 'open'], single: false, records: ['note'] }],
    recordKinds: [{ kind: 'note', label: 'note', plural: 'notes' }], ...overrides }
}
const readingList = extension({ id: 'reading-list', name: 'Reading List', icon: 'book-open', version: 1, whenToUse: 'Articles, papers and books to read.' })
const legacy = extension({ id: 'acme.whiteboard', name: 'Whiteboard', icon: null, version: 1, origin: 'legacy', whenToUse: '', access: [], itemKinds: [], recordKinds: [] })

const reload = useExtensionsStore.getState().refresh
let host: HTMLDivElement
let root: Root
let api: Record<string, ReturnType<typeof vi.fn>>

function mount() {
  act(() => root.render(<><p data-intro>{t('settings:intros.extensions')}<ExtensionsIntroMore /></p><ExtensionsSettings /></>))
}
const entries = () => [...host.querySelectorAll<HTMLElement>('[data-extension-entry]')]
const entry = (id: string) => host.querySelector<HTMLElement>(`[data-extension-entry="${id}"]`)!

beforeEach(() => {
  api = {
    extensionList: vi.fn(async () => []), extensionInstalled: vi.fn(async () => []), extensionApprovals: vi.fn(async () => []),
    onExtensionsChanged: vi.fn(() => () => {}), extensionRemove: vi.fn(async () => ({ ok: true })),
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api })
  // The list is set by hand in each test; the real reload is put back where a test needs it.
  useExtensionsStore.setState({ entries: [], installed: [], approvals: [], installedLoaded: true, refresh: async () => {} })
  useExtensionEntryFocus.setState({ extensionId: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelectorAll('[data-confirm-dialog]').forEach(node => node.remove())
})

describe('Settings → Extensions: the installed list (REQ-048.1, .2, .6)', () => {
  it('T-U-121 the intro, and one entry per ready extension with icon, name, version, access sentence, Remove… and When to use it', () => {
    useExtensionsStore.setState({ installed: [extension(), readingList] })
    mount()
    expect(host.querySelector('[data-intro]')?.textContent).toBe('Extensions are panels the agent builds for you. An installed extension is available in every workspace, and what you save with it stays in that workspace. To get a new one or change one, ask the agent in any chat.')
    expect(entries().map(node => node.dataset.extensionEntry)).toStrictEqual(['sticky-board', 'reading-list'])
    const sticky = entry('sticky-board')
    expect(sticky.querySelector('[data-extension-entry-name]')?.textContent).toBe('Sticky Board')
    expect(sticky.querySelector('[data-extension-entry-version]')?.textContent).toBe('Version 4')
    expect(sticky.querySelector('[data-extension-entry-version]')?.textContent).toBe(t('settings:extensions.version', { version: 4 }))
    expect(sticky.querySelector('[data-extension-entry-access]')?.textContent).toBe('Can read files in your workspaces, save notes in the folders it creates, and show notifications.')
    const tile = sticky.querySelector('[data-extension-entry-tile]') as HTMLElement
    expect(tile.className).toContain('h-[32px]')
    expect(tile.className).toContain('rounded-[8px]')
    expect((tile.querySelector('svg') as SVGElement).style.color).toBe('var(--panel-extension)')
    const when = sticky.querySelector('[data-extension-entry-when]')!
    expect(when.children[0].textContent).toBe(t('settings:extensions.whenToUse'))
    expect(when.children[0].textContent).toBe('When to use it')
    expect(when.children[1].textContent).toBe('Loose notes that belong together but aren\'t tasks yet.')
    const remove = sticky.querySelector('[data-extension-entry-remove]') as HTMLElement
    expect(remove.textContent).toBe('Remove…')
    expect(remove.className).toContain('text-[var(--status-failed)]')
    expect(sticky.id).toBe('extension-entry-sticky-board')
    expect(host.querySelector('[data-extensions-empty]')).toBeNull()
  })

  it('T-U-121 an entry\'s controls are Edit, Export… and Remove…', () => {
    useExtensionsStore.setState({ installed: [extension()] })
    mount()
    expect([...entry('sticky-board').querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Edit', 'Export…', 'Remove…'])
  })

  it('T-U-121 nothing installed: the intro without its last sentence, and the empty line', () => {
    mount()
    expect(host.querySelector('[data-intro]')?.textContent).toBe('Extensions are panels the agent builds for you. An installed extension is available in every workspace, and what you save with it stays in that workspace.')
    expect(host.querySelector('[data-extensions-empty]')?.textContent).toBe('You don\'t have any yet. Ask the agent in any chat to build one.')
    expect(host.querySelector('[data-extensions-empty]')?.textContent).toBe(t('settings:extensions.empty'))
    expect(entries()).toHaveLength(0)
  })

  it('T-U-121 an extension still being checked, or removed, is not listed', () => {
    useExtensionsStore.setState({ installed: [extension({ state: 'checking' }), extension({ id: 'gone', removed: true })] })
    mount()
    expect(entries()).toHaveLength(0)
    expect(host.querySelector('[data-extensions-empty]')).toBeTruthy()
  })

  it('T-U-121 the empty line waits for the list to load', () => {
    useExtensionsStore.setState({ installedLoaded: false })
    mount()
    expect(host.querySelector('[data-extensions-empty]')).toBeNull()
  })

  it('T-U-121 updates live when an extension becomes ready, is replaced, or is removed', () => {
    useExtensionsStore.setState({ installed: [extension({ state: 'checking' })] })
    mount()
    expect(entries()).toHaveLength(0)
    act(() => useExtensionsStore.setState({ installed: [extension()] }))
    expect(entries()).toHaveLength(1)
    expect(host.querySelector('[data-intro]')?.textContent).toContain('To get a new one or change one, ask the agent in any chat.')
    act(() => useExtensionsStore.setState({ installed: [extension({ version: 5 })] }))
    expect(entry('sticky-board').querySelector('[data-extension-entry-version]')?.textContent).toBe('Version 5')
    act(() => useExtensionsStore.setState({ installed: [extension({ removed: true })] }))
    expect(entries()).toHaveLength(0)
    expect(host.querySelector('[data-extensions-empty]')).toBeTruthy()
  })

  it('T-U-121 Remove… asks first; Remove removes that extension and Cancel removes nothing', async () => {
    useExtensionsStore.setState({ installed: [extension(), readingList] })
    mount()
    act(() => (entry('reading-list').querySelector('[data-extension-entry-remove]') as HTMLElement).click())
    const dialog = () => document.querySelector('[data-confirm-dialog]')
    expect(dialog()?.querySelector('h3')?.textContent).toBe('Remove Reading List?')
    act(() => [...dialog()!.querySelectorAll('button')].find(button => button.textContent === t('common:actions.cancel'))!.click())
    expect(dialog()).toBeNull()
    expect(api.extensionRemove).not.toHaveBeenCalled()
    act(() => (entry('reading-list').querySelector('[data-extension-entry-remove]') as HTMLElement).click())
    await act(async () => [...dialog()!.querySelectorAll('button')].find(button => button.textContent === 'Remove')!.click())
    expect(api.extensionRemove).toHaveBeenCalledExactlyOnceWith('reading-list')
    expect(dialog()).toBeNull()
  })

  it('T-U-121 a card\'s Manage brings that extension\'s entry into view, once', () => {
    const scrolled = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrolled
    useExtensionsStore.setState({ installed: [extension(), readingList] })
    requestExtensionEntry('reading-list')
    mount()
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(entry('reading-list'))
    expect(entry('reading-list').hasAttribute('data-settings-highlight')).toBe(true)
    expect(useExtensionEntryFocus.getState().extensionId).toBeNull()
  })

  it('T-U-121 a request for an extension that is not listed is dropped', () => {
    useExtensionsStore.setState({ installed: [extension()] })
    requestExtensionEntry('never-installed')
    mount()
    expect(useExtensionEntryFocus.getState().extensionId).toBeNull()
  })
})

describe('Settings → Extensions: what is gone (REQ-048.3, .5)', () => {
  it('T-U-122 no catalog, sources, Add local folder, toggles or permission rows', () => {
    useExtensionsStore.setState({ installed: [extension(), legacy],
      entries: [{ manifest: { id: 'acme.other', name: 'Other', panels: [{ id: 'main', label: 'Other' }] }, enabled: false, source: 'catalog', rootDir: '', installed: false, description: '' }] as never })
    mount()
    expect(host.querySelector('input, select, textarea, [role="switch"], [role="checkbox"], [role="searchbox"]')).toBeNull()
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Import…', 'Edit', 'Export…', 'Remove…', 'Edit', 'Remove…'])
    expect([...host.querySelectorAll('[data-anchor]')].map(node => node.getAttribute('data-anchor'))).toStrictEqual(['extensions'])
    // A catalog entry that was never enabled is not an installed extension.
    expect(host.textContent).not.toContain('Other')
    for (const word of ['Catalog', 'catalog', 'Add local folder', 'source', 'Refresh']) expect(host.textContent, word).not.toContain(word)
  })

  it('T-U-122 no catalog is configured by default, and no channel for the catalog, its sources, a local folder or the enable switch exists', () => {
    expect(DEFAULT_SETTINGS.extensionCatalogSources).toStrictEqual([])
    expect(DEFAULT_SETTINGS.extensionSideloadPaths).toStrictEqual([])
    expect(DEFAULT_SETTINGS.enabledExtensions).toStrictEqual([])
    const channels = Object.entries(ipcChannels).filter(([name]) => name.startsWith('EXTENSION_'))
    expect(channels.map(([name]) => name)).toStrictEqual(expect.arrayContaining(['EXTENSION_LIST', 'EXTENSION_REMOVE', 'EXTENSION_APPROVAL_ANSWER']))
    expect(channels.filter(([name, channel]) => /CATALOG|SIDELOAD|ENABLE|DISABLE|UNINSTALL|REINSTALL/.test(name) || /catalog|sideload|enable|disable|uninstall|reinstall/i.test(String(channel)))).toStrictEqual([])
    for (const gone of ['EXTENSION_INSTALL', 'EXTENSION_UPDATE']) expect(channels.map(([name]) => name), gone).not.toContain(gone)
  })

  it('T-U-122 their settings search anchors are gone', () => {
    const anchors = SETTINGS_REGISTRY.filter(item => item.screen === 'global' && item.section === 'extensions').map(item => item.anchor)
    expect(anchors).toStrictEqual(['extensions'])
    for (const anchor of ['catalog', 'catalog-sources', 'add-local-folder']) expect(SETTINGS_REGISTRY.some(item => item.anchor === anchor), anchor).toBe(false)
    for (const query of ['catalog source', 'sideload', 'add local folder']) expect(searchSettings(query, t).filter(item => item.section === 'extensions'), query).toStrictEqual([])
    expect(searchSettings('extensions', t).some(item => item.section === 'extensions')).toBe(true)
  })

  it('T-U-122 an extension enabled before this change is listed and removable the same way', async () => {
    useExtensionsStore.setState({ installed: [legacy] })
    mount()
    const row = entry('acme.whiteboard')
    expect(row.querySelector('[data-extension-entry-name]')?.textContent).toBe('Whiteboard')
    expect(row.querySelector('[data-extension-entry-version]')?.textContent).toBe('Version 1')
    // Nothing declared: no access sentence and no When to use it block, rather than empty ones.
    expect(row.querySelector('[data-extension-entry-access]')).toBeNull()
    expect(row.querySelector('[data-extension-entry-when]')).toBeNull()
    act(() => (row.querySelector('[data-extension-entry-remove]') as HTMLElement).click())
    await act(async () => [...document.querySelector('[data-confirm-dialog]')!.querySelectorAll('button')].find(button => button.textContent === 'Remove')!.click())
    expect(api.extensionRemove).toHaveBeenCalledExactlyOnceWith('acme.whiteboard')
  })

  it('T-U-122 a Remove that fails leaves the list as the registry has it', async () => {
    api.extensionRemove.mockRejectedValue(new Error('offline'))
    api.extensionInstalled.mockResolvedValue([extension()])
    useExtensionsStore.setState({ installed: [extension()], refresh: reload })
    mount()
    act(() => (entry('sticky-board').querySelector('[data-extension-entry-remove]') as HTMLElement).click())
    await act(async () => [...document.querySelector('[data-confirm-dialog]')!.querySelectorAll('button')].find(button => button.textContent === 'Remove')!.click())
    expect(entries()).toHaveLength(1)
  })
})

// Requirement: REQ-002: Ready cards shall export only the chosen extension.
it('T-U-18.90.01 import works with no extensions and export identifies its own card', async () => {
  api.extensionTransfer = vi.fn(async () => ({ kind: 'exported' }))
  mount()
  expect(host.querySelector('[data-testid="extension-import"]')).toBeEnabled()
  act(() => useExtensionsStore.setState({ installed: [extension(), readingList, extension({ id: 'busy', state: 'checking' })] }))
  expect(host.querySelectorAll('[data-testid="extension-export"]')).toHaveLength(2)
  await act(async () => { entry('reading-list').querySelector<HTMLButtonElement>('[data-testid="extension-export"]')!.click() })
  expect(api.extensionTransfer).toHaveBeenCalledExactlyOnceWith({ action: 'export', id: 'reading-list' })
})
// Requirement: REQ-003: Joined lists shall have no import or export controls.
it('T-U-18.90.02 transfer actions follow the active list', async () => {
  const { setServedSettings } = await import('../stores/settingsStore')
  api.servedListsGet = vi.fn(async () => ({ reachable: true, extensions: [], externalTools: [] }))
  useExtensionsStore.setState({ installed: [readingList] })
  try {
    setServedSettings({ workspaceId: 'ws', serverId: 'srv', serverName: 'Here', values: {}, overrides: {}, reachable: true })
    await act(async () => { root.render(<ExtensionsSettings />) })
    expect(host.querySelectorAll('[data-testid^="extension-"]')).toHaveLength(0)
    await act(async () => { setServedSettings(null) })
    expect(host.querySelector('[data-testid="extension-import"]')).toBeEnabled()
  } finally { act(() => setServedSettings(null)) }
})
// Requirement: REQ-013: The review shall name both versions, declared access and the trust decision.
it('T-U-18.90.08 a replacement shows its proposed version and extra access with Cancel focused', async () => {
  api.extensionTransfer = vi.fn(async () => ({ kind: 'review', name: 'Example', token: 'one', id: 'example', installedVersion: 2, version: 3, sourceVersion: 7, access, added: access }))
  mount()
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="extension-import"]')!.click() })
  const dialog = document.querySelector('[data-confirm-dialog]')!
  expect(dialog).toHaveTextContent('Example')
  expect(dialog).toHaveTextContent(/version 7/i)
  expect(dialog).toHaveTextContent(/version 3/i)
  expect(dialog).toHaveTextContent(/version 2/i)
  expect(dialog).toHaveTextContent(/read files/i)
  expect(dialog).toHaveTextContent(/trust/)
  expect(dialog.querySelector('[data-testid="confirm-cancel"]')).toHaveFocus()
})
// Requirement: REQ-006: A pending picker shall block repeated submissions and restore focus on failure.
it('T-U-18.90.09 an error allows a focused retry', async () => {
  let finish!: () => void
  api.extensionTransfer = vi.fn(() => new Promise(resolve => { finish = () => resolve({ kind: 'error', message: 'Try again' }) }))
  mount()
  const open = host.querySelector<HTMLButtonElement>('[data-testid="extension-import"]')!
  act(() => { open.click(); open.click() })
  expect(api.extensionTransfer).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(open).toBeEnabled()
  expect(open).toHaveFocus()
  expect(host).toHaveTextContent('Try again')
})
