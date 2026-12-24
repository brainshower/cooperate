// The install card (Extensions REQ-011, Build Spec C-11): every state's words
// and buttons, rebuilt from the persisted `extension_add` result plus the live
// installed list and approvals.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { ExtensionAddResult, ExtensionView, ServedApproval, ServedExtensions, ServedExtensionView, StoredApproval } from '../../shared/extensionData'
import type { AccessEntry } from '../../shared/extensionDeclaration'
import { t } from '../../shared/i18n'
import { resetServedExtensionsForTests, useExtensionsStore } from '../../renderer/stores/extensionsStore'
import { useAppStore } from '../../renderer/stores/appStore'
import { useUIStore } from '../../renderer/stores/uiStore'
import { useExtensionEntryFocus } from '../../renderer/settings/extensionEntryFocus'
import type { ToolMessage } from './codingStore'
import { ActivityNavigationProvider } from './activityNavigation'

const opened = vi.hoisted(() => ({ showExtension: vi.fn(async () => {}), openExtensionItemAsUser: vi.fn(async () => {}) }))
vi.mock('../../renderer/extensions/openExtensionItem', () => opened)
import { ExtensionInstallCard } from './ExtensionInstallCard'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const own = { id: 'own', kind: 'own', records: 'notes' } as unknown as AccessEntry
const read = { id: 'scope:workspace.read', kind: 'scope', scope: 'workspace.read' } as unknown as AccessEntry
const notify = { id: 'scope:ui.notify', kind: 'scope', scope: 'ui.notify' } as unknown as AccessEntry

function addResult(overrides: Partial<ExtensionAddResult> = {}): ExtensionAddResult {
  return { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, installedVersion: null, newVersion: 1,
    accessEntries: [own, read], moreAccess: [], requestId: 'req-1', ...overrides }
}
function tool(result: unknown, overrides: Partial<ToolMessage> = {}): ToolMessage {
  return { type: 'tool', id: 'add-1', toolCallId: 'add-1', name: 'extension_add', args: { folder: '~/.cooperate/apps/sticky-board' }, status: 'success',
    result: typeof result === 'string' ? result : JSON.stringify(result), ...overrides }
}
function approval(overrides: Partial<StoredApproval> = {}): StoredApproval {
  return { requestId: 'req-1', kind: 'install', extensionId: 'sticky-board', name: 'Sticky Board', icon: 'note', source: '/apps/sticky-board', fingerprint: 'f1',
    installedVersion: null, newVersion: 1, accessEntries: [own, read], chat: 'chat-1', actorId: 'actor-1', workspaceId: 'ws', createdAt: '2026-11-12T00:00:00Z',
    state: 'pending', resolvedAt: null, ...overrides }
}
function installed(overrides: Partial<ExtensionView> = {}): ExtensionView {
  return { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 1, state: 'ready', origin: 'agent', removed: false, whenToUse: 'Loose notes.',
    howTo: 'Double-click anywhere to add a note.', serverBacked: false, access: [own, read], buildChat: 'chat-1', buildWorkspace: 'ws', declared: { name: 'Sticky Board', icon: 'note', whenToUse: 'Loose notes.' }, itemKinds: [], recordKinds: [], ...overrides }
}

let host: HTMLDivElement
let root: Root
let api: {
  extensionApprovalAnswer: ReturnType<typeof vi.fn>; extensionList: ReturnType<typeof vi.fn>; extensionInstalled: ReturnType<typeof vi.fn>
  extensionApprovals: ReturnType<typeof vi.fn>; onExtensionsChanged: ReturnType<typeof vi.fn>
}

function setLists(views: ExtensionView[], approvals: StoredApproval[]) {
  api.extensionInstalled.mockResolvedValue(views)
  api.extensionApprovals.mockResolvedValue(approvals)
  act(() => useExtensionsStore.setState({ installed: views, approvals, installedLoaded: true }))
}
function render(...messages: ToolMessage[]) {
  act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws" sourcePanelId="chat-panel">
    {messages.map(msg => <ExtensionInstallCard key={msg.id} msg={msg} />)}
  </ActivityNavigationProvider>))
}
const card = (index = 0) => host.querySelectorAll<HTMLElement>('[data-install-card]')[index]
const state = (index = 0) => card(index)?.dataset.installCardState
const title = (index = 0) => card(index)?.querySelector('[data-install-card-title]')?.textContent
const titleClass = (index = 0) => card(index)?.querySelector('[data-install-card-title]')?.className ?? ''
const version = (index = 0) => card(index)?.querySelector('[data-install-card-version]')?.textContent
const access = (index = 0) => [...card(index).querySelectorAll('[data-access-entry]')].map(row => row.textContent)
const buttons = (index = 0) => [...card(index).querySelectorAll('button')].map(button => button.textContent)
const press = async (label: string, index = 0) => {
  const button = [...card(index).querySelectorAll('button')].find(candidate => candidate.textContent === label)
  expect(button, label).toBeTruthy()
  await act(async () => { button!.click() })
}

beforeEach(() => {
  api = {
    extensionApprovalAnswer: vi.fn(async () => ({ ok: true, state: 'approved' })),
    extensionList: vi.fn(async () => []), extensionInstalled: vi.fn(async () => []), extensionApprovals: vi.fn(async () => []),
    onExtensionsChanged: vi.fn(() => () => {}),
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api })
  useExtensionsStore.setState({ entries: [], installed: [], approvals: [], installedLoaded: true })
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useExtensionEntryFocus.setState({ extensionId: null })
  opened.showExtension.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the install card states (REQ-011)', () => {
  it('T-U-031 Install: title, Version 1, the access list, Install and Not now', async () => {
    setLists([], [approval()])
    render(tool(addResult()))
    expect(state()).toBe('install')
    expect(title()).toBe('Install the Sticky Board extension?')
    expect(title()).toBe(t('extensions:card.installTitle', { name: 'Sticky Board' }))
    expect(version()).toBe('Version 1')
    expect(access()).toStrictEqual(['Save notes in the folders it creates', 'Read files in your workspaces'])
    expect(card().querySelector('[data-access-new]')).toBeNull()
    expect(buttons()).toStrictEqual([t('extensions:card.install'), t('extensions:card.notNow')])
    expect(buttons()).toStrictEqual(['Install', 'Not now'])
    await press('Install')
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'install')
  })

  it('T-U-031 Replace: both versions, a New tag on each added entry only, Replace and Not now', async () => {
    const entries = [own, read, { ...notify, added: true as const }]
    setLists([installed({ version: 3 })], [approval({ kind: 'replace', installedVersion: 3, newVersion: 4, accessEntries: entries })])
    render(tool(addResult({ installedVersion: 3, newVersion: 4, accessEntries: entries })))
    expect(state()).toBe('replace')
    expect(title()).toBe('Replace the Sticky Board extension?')
    expect(version()).toBe('Version 3 is installed. This is version 4.')
    const rows = [...card().querySelectorAll('[data-access-entry]')]
    expect(rows.map(row => !!row.querySelector('[data-access-new]'))).toStrictEqual([false, false, true])
    expect(rows[2].querySelector('[data-access-new]')?.textContent).toBe(t('extensions:card.new'))
    expect(rows[2].textContent).toBe('Show notificationsNew')
    expect(buttons()).toStrictEqual(['Replace', 'Not now'])
    await press('Not now')
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'not-now')
  })

  it('T-U-031 Ready: the name, the card\'s own version, the how-to line, Show me and Manage', async () => {
    // The extension has moved on to version 3; this card installed version 1.
    setLists([installed({ version: 3 })], [approval({ state: 'approved', resolvedAt: 'later' })])
    render(tool(addResult()))
    expect(state()).toBe('ready')
    expect(title()).toBe('Sticky Board is ready')
    expect(version()).toBe('Version 1')
    expect(card().querySelector('[data-install-card-howto]')?.textContent).toBe('Double-click anywhere to add a note.')
    expect(card().querySelector('[data-install-card-access]')).toBeNull()
    expect(buttons()).toStrictEqual(['Show me', 'Manage'])
    await press('Show me')
    expect(opened.showExtension).toHaveBeenCalledWith('ws', 'sticky-board', 'chat-panel')
    await press('Manage')
    expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'global', section: 'extensions' })
    expect(useExtensionEntryFocus.getState().extensionId).toBe('sticky-board')
    expect(api.extensionApprovalAnswer).not.toHaveBeenCalled()
  })

  it('keeps an updated version checking until its reload completes', () => {
    const update = tool(addResult({ status: 'installed', installedVersion: 1, newVersion: 2, requestId: undefined }))
    setLists([installed({ version: 2, updatePendingVersion: 2 })], [])
    render(update)
    expect(state()).toBe('checking')
    expect(title()).toBe('Checking the Sticky Board update')
    expect(buttons()).toStrictEqual([])
    setLists([installed({ version: 2 })], [])
    expect(state()).toBe('ready')
    expect(buttons()).toStrictEqual(['Show me', 'Manage'])
  })

  it('T-U-031 Ready also for a replace that needed no approval', () => {
    setLists([installed({ version: 2 })], [])
    render(tool(addResult({ status: 'installed', installedVersion: 1, newVersion: 2, requestId: undefined })))
    expect(state()).toBe('ready')
    expect(version()).toBe('Version 2')
  })

  it('T-U-031 approved and still being checked: the request\'s words and nothing to press', () => {
    setLists([installed({ state: 'checking' })], [approval({ state: 'approved' })])
    render(tool(addResult()))
    expect(state()).toBe('checking')
    expect(title()).toBe('Install the Sticky Board extension?')
    expect(version()).toBe('Version 1')
    expect(access()).toHaveLength(2)
    expect(card().querySelector('button')).toBeNull()
  })

  it('T-U-031 Not installed after Not now: a muted icon and one Install button', () => {
    setLists([], [approval({ state: 'declined' })])
    render(tool(addResult()))
    expect(state()).toBe('not-installed')
    expect(title()).toBe("Sticky Board isn't installed")
    expect(version()).toBeUndefined()
    expect(card().querySelector('[data-install-card-access]')).toBeNull()
    expect((card().querySelector('[data-install-card-tile] svg') as SVGElement).style.color).toBe('var(--text-muted)')
    // The title reads as live (the card still offers Install); only the icon is muted (Board 08).
    expect(titleClass()).toContain('text-primary')
    expect(titleClass()).not.toContain('--text-muted')
    expect(buttons()).toStrictEqual(['Install'])
  })

  it('T-U-031 a declined replace says it wasn\'t replaced, names the version still installed, and keeps a Replace button', async () => {
    setLists([installed({ version: 3 })], [approval({ kind: 'replace', installedVersion: 3, newVersion: 4, state: 'declined' })])
    render(tool(addResult({ installedVersion: 3, newVersion: 4 })))
    expect(state()).toBe('not-replaced')
    expect(title()).toBe('Sticky Board wasn\'t replaced')
    expect(version()).toBe('Version 3 is still installed.')
    expect(buttons()).toStrictEqual(['Replace'])
    // The extension is installed: its icon keeps its colour.
    expect(card()?.querySelector('[data-install-card-tile]')?.innerHTML).toContain('--panel-extension')
    await press('Replace')
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'install')
  })

  it('T-U-031 a declined replace of an extension that is still being checked has no button', () => {
    setLists([installed({ version: 3, state: 'checking' })], [approval({ kind: 'replace', installedVersion: 3, newVersion: 4, state: 'declined' })])
    render(tool(addResult({ installedVersion: 3, newVersion: 4 })))
    expect(state()).toBe('not-replaced')
    expect(buttons()).toStrictEqual([])
  })

  it('T-U-031 Removed: every card for it says so and has no button', () => {
    setLists([installed({ removed: true })], [approval({ state: 'approved' }), approval({ requestId: 'req-2', state: 'declined' })])
    render(tool(addResult()), tool(addResult({ requestId: 'req-2' }), { id: 'add-2' }))
    for (const index of [0, 1]) {
      expect(state(index)).toBe('removed')
      expect(title(index)).toBe('Sticky Board was removed')
      expect(card(index).querySelector('button')).toBeNull()
      expect((card(index).querySelector('[data-install-card-tile] svg') as SVGElement).style.color).toBe('var(--text-muted)')
      // Gone: the title is muted too, the only state where it is.
      expect(titleClass(index)).toContain('text-[var(--text-muted)]')
      expect(titleClass(index)).not.toContain('text-primary')
    }
  })

  it('T-U-031 an approved card whose extension is no longer kept reads Removed', () => {
    setLists([], [approval({ state: 'approved' })])
    render(tool(addResult()))
    expect(state()).toBe('removed')
  })

  it('T-U-031 the icon tile is 28px with the extension\'s icon in the extension colour', () => {
    setLists([], [approval()])
    render(tool(addResult()))
    const tile = card().querySelector('[data-install-card-tile]') as HTMLElement
    expect(tile.className).toContain('h-[28px]')
    expect(tile.className).toContain('w-[28px]')
    expect(tile.className).toContain('bg-surface-3')
    expect((tile.querySelector('svg') as SVGElement).style.color).toBe('var(--panel-extension)')
  })

  it('T-U-031 the user\'s own name for the extension shows on the card', () => {
    setLists([installed({ name: 'My Notes' })], [approval({ state: 'approved' })])
    render(tool(addResult()))
    expect(title()).toBe('My Notes is ready')
  })

  it('T-U-031 works after a restart: nothing to press until the lists load, then the live state', () => {
    act(() => useExtensionsStore.setState({ installed: [], approvals: [], installedLoaded: false }))
    render(tool(addResult()))
    expect(title()).toBe('Install the Sticky Board extension?')
    expect(card().querySelector('button')).toBeNull()
    setLists([installed()], [approval({ state: 'approved' })])
    expect(state()).toBe('ready')
  })
})

describe('the install card after Not now and with bad results (REQ-011.4, failure modes)', () => {
  it('T-U-033 Install after Not now asks again and the card turns Ready once approved', async () => {
    setLists([], [approval({ state: 'declined' })])
    render(tool(addResult()))
    api.extensionInstalled.mockResolvedValue([installed()])
    api.extensionApprovals.mockResolvedValue([approval({ state: 'approved' })])
    await press('Install')
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'install')
    expect(state()).toBe('ready')
  })

  it('T-U-033 a folder changed since: the card becomes the new version\'s card', async () => {
    setLists([], [approval({ state: 'declined' })])
    render(tool(addResult()))
    // Main ran the check again: the request is pending once more, with what the new code reaches.
    api.extensionApprovalAnswer.mockResolvedValue({ ok: true, state: 'pending' })
    api.extensionApprovals.mockResolvedValue([approval({ state: 'pending', fingerprint: 'f2', accessEntries: [own, read, notify] })])
    await press('Install')
    expect(state()).toBe('install')
    expect(title()).toBe('Install the Sticky Board extension?')
    expect(access()).toStrictEqual(['Save notes in the folders it creates', 'Read files in your workspaces', 'Show notifications'])
    expect(buttons()).toStrictEqual(['Install', 'Not now'])
  })

  it('T-U-033 a deleted folder: one line of error on the card, which stays Not installed', async () => {
    setLists([], [approval({ state: 'declined' })])
    render(tool(addResult()))
    api.extensionApprovalAnswer.mockResolvedValue({ ok: false, code: 'invalid-extension', message: 'The folder ~/.cooperate/apps/sticky-board is gone.' })
    api.extensionApprovals.mockResolvedValue([approval({ state: 'declined' })])
    await press('Install')
    const error = card().querySelector('[role="alert"]') as HTMLElement
    expect(error.textContent).toBe('The folder ~/.cooperate/apps/sticky-board is gone.')
    expect(error.className).toContain('truncate')
    expect(state()).toBe('not-installed')
    expect(buttons()).toStrictEqual(['Install'])
  })

  it('T-U-033 a bridge failure also shows as one line', async () => {
    setLists([], [approval()])
    render(tool(addResult()))
    api.extensionApprovalAnswer.mockRejectedValue(new Error('bridge closed'))
    await press('Install')
    expect(card().querySelector('[role="alert"]')?.textContent).toBe('bridge closed')
  })

  it.each([
    ['not JSON', 'Installed Sticky Board'],
    ['no extension', { status: 'pending', newVersion: 1, accessEntries: [], requestId: 'req-1' }],
    ['no version', { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: null }, accessEntries: [], requestId: 'req-1' }],
    ['no access list', { status: 'installed', extension: { id: 'sticky-board', name: 'Sticky Board', icon: null }, newVersion: 1 }],
    ['pending with no request', { ...addResult(), requestId: undefined }],
    ['unchanged code', addResult({ status: 'unchanged' })],
  ])('T-U-033 %s falls back to the tool row', (_name, result) => {
    setLists([installed()], [approval()])
    render(tool(result))
    expect(host.querySelector('[data-install-card]')).toBeNull()
    expect(host.textContent).not.toBe('')
  })

  it('T-U-033 a refused call is a tool row, not a card', () => {
    render(tool(addResult(), { status: 'error', error: 'not-local' }))
    expect(host.querySelector('[data-install-card]')).toBeNull()
  })
})

describe('a withdrawn request (REQ-011.11)', () => {
  it('T-U-150 the older card shows Not installed with nothing to press; only the newer card answers', async () => {
    setLists([], [approval({ state: 'superseded' }), approval({ requestId: 'req-2', fingerprint: 'f2' })])
    render(tool(addResult()), tool(addResult({ requestId: 'req-2' }), { id: 'add-2' }))
    expect(state(0)).toBe('not-installed')
    expect(title(0)).toBe("Sticky Board isn't installed")
    expect(card(0).querySelector('button')).toBeNull()
    expect(state(1)).toBe('install')
    await press('Install', 1)
    expect(api.extensionApprovalAnswer).toHaveBeenCalledTimes(1)
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-2', 'install')
  })

  it('T-U-150 the older card shows Ready once the newer request was installed, and its buttons answer nothing', async () => {
    setLists([installed({ version: 2 })], [approval({ state: 'superseded' }), approval({ requestId: 'req-2', state: 'approved' })])
    render(tool(addResult()))
    expect(state()).toBe('ready')
    expect(version()).toBe('Version 2')
    await press('Show me')
    await press('Manage')
    expect(api.extensionApprovalAnswer).not.toHaveBeenCalled()
  })

  it('T-U-150 a withdrawn replace never says "isn\'t installed" while the extension is installed and being checked', () => {
    // The building chat, in its checking turn: a replace that asks (more access), then another add that withdraws it.
    setLists([installed({ version: 1, state: 'checking' })], [approval({ kind: 'replace', installedVersion: 1, newVersion: 2, state: 'superseded' }),
      approval({ requestId: 'req-2', kind: 'replace', installedVersion: 1, newVersion: 2, fingerprint: 'f2' })])
    render(tool(addResult({ installedVersion: 1, newVersion: 2 })), tool(addResult({ requestId: 'req-2', installedVersion: 1, newVersion: 2 }), { id: 'add-2' }))
    expect(state(0)).toBe('not-replaced')
    expect(title(0)).toBe('Sticky Board wasn\'t replaced')
    expect(version(0)).toBe('Version 1 is still installed.')
    expect(buttons(0)).toStrictEqual([])
    expect(card(0)?.querySelector('[data-install-card-tile]')?.innerHTML).toContain('--panel-extension')
    expect(card(0).textContent).not.toContain('isn\'t installed')
    // Only the newer card can be answered.
    expect(state(1)).toBe('replace')
    expect(buttons(1)).toStrictEqual(['Replace', 'Not now'])
  })

  it('T-U-150 once the newer request was installed and is being checked, the withdrawn card shows that outcome, with nothing to press', () => {
    setLists([installed({ version: 2, state: 'checking' })], [approval({ kind: 'replace', installedVersion: 1, newVersion: 2, state: 'superseded' }),
      approval({ requestId: 'req-2', kind: 'replace', installedVersion: 1, newVersion: 2, state: 'approved' })])
    render(tool(addResult({ installedVersion: 1, newVersion: 2 })))
    expect(state()).toBe('checking')
    expect(buttons()).toStrictEqual([])
    expect(card().textContent).not.toContain('isn\'t installed')
    expect(card()?.querySelector('[data-install-card-tile]')?.innerHTML).toContain('--panel-extension')
  })

  it('T-U-150 a withdrawn install whose extension was installed by the newer request and is being checked is not "not installed" either', () => {
    setLists([installed({ version: 1, state: 'checking' })], [approval({ state: 'superseded' }), approval({ requestId: 'req-2', state: 'approved' })])
    render(tool(addResult()))
    expect(state()).toBe('checking')
    expect(buttons()).toStrictEqual([])
    expect(card().textContent).not.toContain('isn\'t installed')
    // When the check ends it reads Ready, like the newer card.
    setLists([installed({ version: 1 })], [approval({ state: 'superseded' }), approval({ requestId: 'req-2', state: 'approved' })])
    expect(state()).toBe('ready')
  })

  it('T-U-150 a request the app no longer keeps is treated the same way', () => {
    setLists([], [])
    render(tool(addResult()))
    expect(state()).toBe('not-installed')
    expect(card().querySelector('button')).toBeNull()
  })
})

test('T-U-131 lists each data source and the access the user is approving', () => {
  const accessEntries: AccessEntry[] = [
    { kind: 'source', id: 'source:contacts', source: 'contacts', sourceTitle: 'Contacts sheet', sourceAccess: 'read-write' },
    { kind: 'source', id: 'source:prices', source: 'prices', sourceTitle: 'Price list', sourceAccess: 'read' },
  ]
  setLists([], [approval({ accessEntries })])
  render(tool(addResult({ accessEntries })))
  expect(access()).toStrictEqual(['Reads and changes a Contacts sheet you choose', 'Reads a Price list you choose'])
})

test('T-U-063 shows the custom writer and its selected file before approval', () => {
  const accessEntries: AccessEntry[] = [{
    kind: 'source', id: 'source:books', source: 'books', sourceTitle: 'Reading list',
    sourceAccess: 'read-write', customFile: 'books.json', extension: 'Book Club',
  }]
  setLists([], [approval({ accessEntries })])
  render(tool(addResult({ accessEntries })))
  expect(state()).toBe('install')
  expect(access()).toStrictEqual(['The Book Club extension uses its own code to change books.json.'])
})

test('T-U-133 names the packaged skills and shows the actual trial before approval', () => {
  const accessEntries: AccessEntry[] = [{kind:'skills',id:'skills:follow-ups,outreach',skillNames:['follow-ups','outreach']}]
  const skillSample = {skill:'follow-ups',request:'Log my call with June.',sample:'I would log the call with June.',calls:[{action:'log-call',input:{name:'June'}}]}
  setLists([], [approval({accessEntries,skillSample})])
  render(tool(addResult({accessEntries,skillSample})))
  expect(access()).toStrictEqual(['Includes skills: follow-ups and outreach'])
  const sample = card().querySelector('[data-extension-skill-trial]')
  expect(sample?.textContent).toContain(skillSample.request)
  expect(sample?.textContent).toContain(skillSample.sample)
})

describe('a request after a remove (REQ-018)', () => {
  it('T-U-23.3.14 a pending request over a removed entry shows Install, with its version', async () => {
    setLists([installed({ removed: true })], [approval({ state: 'approved' }), approval({ requestId: 'req-2', fingerprint: 'f2', newVersion: 2 })])
    render(tool(addResult({ requestId: 'req-2', newVersion: 2 }), { id: 'add-2' }))
    expect(state()).toBe('install')
    expect(buttons()).toStrictEqual(['Install', 'Not now'])
    expect(version()).toBe('Version 2')
    await press('Install')
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-2', 'install')
  })

  it('T-U-23.3.14 a request withdrawn after a remove shows the withdrawn state; the newer one shows Install', () => {
    setLists([installed({ removed: true })], [approval({ state: 'superseded' }), approval({ requestId: 'req-2', fingerprint: 'f2' })])
    render(tool(addResult()), tool(addResult({ requestId: 'req-2' }), { id: 'add-2' }))
    expect(state(0)).toBe('not-installed')
    expect(card(0).querySelector('button')).toBeNull()
    expect(state(1)).toBe('install')
  })

  it('T-U-23.3.14 a request the Remove itself withdrew still reads "was removed"', () => {
    setLists([installed({ removed: true })], [approval({ kind: 'replace', installedVersion: 1, newVersion: 2, state: 'superseded' })])
    render(tool(addResult({ installedVersion: 1, newVersion: 2 })))
    expect(state()).toBe('removed')
    expect(card().querySelector('button')).toBeNull()
  })

  it('T-U-23.3.14 a removed entry with no request waiting stays removed', () => {
    setLists([installed({ removed: true })], [approval({ state: 'approved' })])
    render(tool(addResult()))
    expect(state()).toBe('removed')
    expect(card().querySelector('button')).toBeNull()
  })
})

// Always-On Server Fixes REQ-003 AC1, AC4, AC5, AC6, AC7 (Test Plan §4.1.3):
// always-on-server-fixes
describe('T-I-23.3.04 a joined workspace\'s card reads the server\'s list and requests', () => {
  const JOINED = 'joined-ws'
  const SERVED_KEYS = ['requestId', 'kind', 'extensionId', 'name', 'icon', 'installedVersion', 'newVersion', 'accessEntries', 'createdAt', 'state', 'resolvedAt'] as const
  /** A request as the server serves it: nothing private (its source, fingerprint, asker). */
  const served = (overrides: Partial<StoredApproval> = {}): ServedApproval => {
    const full = approval(overrides)
    return Object.fromEntries(SERVED_KEYS.map(key => [key, full[key]])) as unknown as ServedApproval
  }
  const onServer = (overrides: Partial<ServedExtensionView> = {}): ServedExtensionView => ({
    id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 1, state: 'ready', removed: false, whenToUse: 'Loose notes.', serverBacked: false,
    itemKinds: [], recordKinds: [], origin: 'agent', howTo: 'Double-click anywhere to add a note.', ...overrides,
  })
  let answer: ServedExtensions
  const serve = (next: ServedExtensions) => {
    answer = next
    act(() => useExtensionsStore.setState(state => ({ served: { ...state.served, [JOINED]: next } })))
  }
  const renderIn = (workspaceId: string, ...messages: ToolMessage[]) => {
    act(() => root.render(<ActivityNavigationProvider workspaceId={workspaceId} rootPath="/ws" sourcePanelId="chat-panel">
      {messages.map(msg => <ExtensionInstallCard key={msg.id} msg={msg} />)}
    </ActivityNavigationProvider>))
  }
  beforeEach(() => {
    resetServedExtensionsForTests()
    answer = { kind: 'unreachable' }
    Object.assign(api, { extensionServedViews: vi.fn(async () => answer) })
    useAppStore.setState({ workspaces: [
      { id: JOINED, rootPath: 'cooperate-runtime://srv-1/home/project', connection: { kind: 'server', serverId: 'server-1' }, panels: {} },
      { id: 'ws', rootPath: '/ws', panels: {} },
    ] } as never)
    // This computer's own lists say something else: the joined card must never read them (INV-01).
    setLists([installed({ version: 9, name: 'Laptop copy' })], [approval({ requestId: 'req-1', state: 'declined', resolvedAt: '2026-11-12T00:01:00Z' })])
  })
  afterEach(() => { resetServedExtensionsForTests() })

  it('pending on the server: Install and Not now, whatever this computer\'s lists say', () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    renderIn(JOINED, tool(addResult()))
    expect(state()).toBe('install')
    expect(buttons()).toStrictEqual([t('extensions:card.install'), t('extensions:card.notNow')])
  })

  it('ready on the server: its version, its how-to, Show me (the server\'s extension, in this workspace) and Manage', async () => {
    serve({ kind: 'served', views: [onServer()], approvals: [served({ state: 'approved', resolvedAt: '2026-11-12T00:01:00Z' })] })
    renderIn(JOINED, tool(addResult()))
    expect(state()).toBe('ready')
    expect(version()).toBe(t('extensions:card.version', { version: 1 }))
    expect(card().querySelector('[data-install-card-howto]')?.textContent).toBe('Double-click anywhere to add a note.')
    expect(buttons()).toStrictEqual([t('extensions:card.showMe'), t('extensions:card.manage')])
    await press(t('extensions:card.showMe'))
    expect(opened.showExtension).toHaveBeenCalledWith(JOINED, 'sticky-board', 'chat-panel')
    await press(t('extensions:card.manage'))
    expect(useUIStore.getState().settingsTarget).toMatchObject({ section: 'extensions' })
  })

  it('not installed after Not now on the server, and removed there', () => {
    serve({ kind: 'served', views: [], approvals: [served({ state: 'declined', resolvedAt: '2026-11-12T00:01:00Z' })] })
    renderIn(JOINED, tool(addResult()))
    expect(state()).toBe('not-installed')
    expect(buttons()).toStrictEqual([t('extensions:card.install')])
    serve({ kind: 'served', views: [onServer({ removed: true })], approvals: [served({ state: 'approved', resolvedAt: '2026-11-12T00:01:00Z' })] })
    expect(state()).toBe('removed')
    expect(buttons()).toStrictEqual([])
  })

  it('an update made from either screen shows its state from the server: checking, then its error', () => {
    const replace = addResult({ installedVersion: 1, newVersion: 2, requestId: 'req-2' })
    serve({ kind: 'served', views: [onServer({ version: 1, updatePendingVersion: 2 })], approvals: [served({ requestId: 'req-2', kind: 'replace', installedVersion: 1, newVersion: 2, state: 'approved', resolvedAt: '2026-11-12T00:01:00Z' })] })
    renderIn(JOINED, tool(replace))
    expect(state()).toBe('checking')
    expect(title()).toBe(t('extensions:card.checkingUpdate', { name: 'Sticky Board' }))
    serve({ kind: 'served', views: [onServer({ version: 1, updatePendingVersion: 2, updateError: 'Its page did not load.' })], approvals: (answer as { approvals: ServedApproval[] }).approvals })
    expect(card().querySelector('[role="alert"]')?.textContent).toBe('Its page did not load.')
    serve({ kind: 'served', views: [onServer({ version: 2 })], approvals: (answer as { approvals: ServedApproval[] }).approvals })
    expect(state()).toBe('ready')
  })

  it('Install answers on the server, naming the workspace, and the card reads the server\'s lists again', async () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    renderIn(JOINED, tool(addResult()))
    const readsBefore = (api as unknown as { extensionServedViews: ReturnType<typeof vi.fn> }).extensionServedViews.mock.calls.length
    answer = { kind: 'served', views: [onServer()], approvals: [served({ state: 'approved', resolvedAt: '2026-11-12T00:01:00Z' })] }
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'install', JOINED)
    expect((api as unknown as { extensionServedViews: ReturnType<typeof vi.fn> }).extensionServedViews.mock.calls.length).toBeGreaterThan(readsBefore)
    expect(state()).toBe('ready')
  })

  it('a watching screen\'s Install is refused by the server: the card says nothing new and stays as it was', async () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    api.extensionApprovalAnswer.mockResolvedValueOnce({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Take control to change this.' })
    renderIn(JOINED, tool(addResult()))
    await press(t('extensions:card.install'))
    expect(state()).toBe('install')
    expect(card().querySelector('[data-install-card-error]')).toBeNull()
  })

  it('while the server\'s lists aren\'t here (or it can\'t be reached) there is nothing to press, never this computer\'s state', () => {
    renderIn(JOINED, tool(addResult()))
    expect(state()).toBe('checking')
    expect(buttons()).toStrictEqual([])
    serve({ kind: 'unreachable' })
    expect(state()).toBe('checking')
  })

  it('an older server (no served requests) gives today\'s card, from this computer\'s lists, answered here', async () => {
    serve({ kind: 'served', views: [onServer()] })
    setLists([], [approval()])
    renderIn(JOINED, tool(addResult()))
    expect(state()).toBe('install')
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'install')
  })

  it('a local workspace\'s card is unchanged: this computer\'s lists, answered here', async () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    setLists([], [approval()])
    renderIn('ws', tool(addResult()))
    expect(state()).toBe('install')
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledWith('req-1', 'install')
  })
})
