// @vitest-environment jsdom
// Artifacts REQ-025, REQ-026 and REQ-019.1: the Navigator's Artifacts section.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ openArtifact: vi.fn(async () => 'viewer'), git: { isRepo: false, statusFiles: [], tracked: new Set(), branch: '', ahead: 0, behind: 0 } }))
vi.mock('../sidebar/FileExplorer', () => ({ FileExplorer: () => <div data-stub="files" /> }))
vi.mock('../sidebar/SourceControlView', () => ({ SourceControlView: () => <div data-stub="changes" /> }))
vi.mock('../sidebar/WorkspaceContents', () => ({ WorkspaceContents: () => <div data-stub="windows" /> }))
vi.mock('../interrupts/NeedsInputSection', () => ({ NeedsInputSection: () => null }))
vi.mock('../lib/agent/openChat', () => ({ openChat: vi.fn(async () => 'p') }))
vi.mock('../lib/runAction', () => ({ runAction: vi.fn(async () => {}) }))
vi.mock('../stores/gitStatusStore', () => ({ useGitStatusSnapshot: () => mocks.git }))
vi.mock('../artifacts/openArtifact', () => ({ openArtifact: mocks.openArtifact, findArtifactPanel: () => undefined }))

import type { ArtifactSummary } from '../../shared/artifacts'
import type { Chat } from '../../shared/types'
import { DEFAULT_NAV_SIDEBAR } from '../../shared/navSidebar'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { useActivePanelStore } from '../lib/activePanel'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { resetArtifactLists } from '../artifacts/artifactList'
import { NavSidebar } from './NavSidebar'
import { flushNavSave, useNavStore } from './navStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const appInitial = useAppStore.getState()
let host: HTMLDivElement
let root: Root
let artifacts: ArtifactSummary[]
let changed: ((payload: { workspaceId: string; id: string; removed?: boolean }) => void) | null
let menuChoice: string | null
const showContextMenu = vi.fn(async (_items: Array<{ id?: string; label?: string; type?: string }>) => menuChoice)
const api = {
  artifactList: vi.fn(async (_workspaceId: string) => artifacts),
  onArtifactChanged: vi.fn((callback: NonNullable<typeof changed>) => { changed = callback; return () => { changed = null } }),
  artifactRename: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true, label: 'x' })),
  artifactDelete: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true })),
  artifactRelocate: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true, folder: 'artifacts/x' })),
  artifactPickFolder: vi.fn(async (_request: unknown): Promise<string | null> => null),
  showContextMenu,
  navSidebarGet: vi.fn(async () => DEFAULT_NAV_SIDEBAR), navSidebarSet: vi.fn(async (_nav: unknown) => {}), projectChatsLoad: vi.fn(async () => []),
}
const summary = (id: string, label: string, overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id, label, folder: `.cooperate/artifacts/${label.toLowerCase().replace(/\W+/g, '-')}`, file: 'artifact.jsx', kind: 'jsx', creatorChat: null,
  createdAt: '2026-11-10T10:00:00Z', updatedAt: '2026-11-10T10:00:00Z', ready: true, open: false, kept: false, ...overrides })
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })
const VENDORS = summary('art_1a2b3c', 'Vendor comparison', { updatedAt: '2026-11-11T12:00:00Z', createdAt: '2026-11-09T10:00:00Z', creatorChat: 'cate-agent:ws:cate-direct:c1' })
const CHECKLIST = summary('art_2b3c4d', 'launch checklist', { updatedAt: '2026-11-11T09:00:00Z', createdAt: '2026-11-11T08:00:00Z' })
const BUDGET = summary('art_3c4d5e', 'Budget', { updatedAt: '2026-11-10T09:00:00Z', createdAt: '2026-11-10T08:00:00Z', kept: true, folder: 'artifacts/budget' })

function seed(panels: Record<string, unknown> = {}, chats: Chat[] = [chat('c1', { title: 'Compare vendors' })], rootPath = '/repo') {
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'ws', rootPath, panels, color: '' }] as never, selectedWorkspaceId: 'ws' })
  useChatsStore.setState({ chatsByRoot: { [rootPath]: chats }, loadedRoots: { [rootPath]: true } })
}
const render = () => act(async () => { root.render(<NavSidebar />) })
const announce = (id = 'art_1a2b3c', removed = false) => act(async () => { changed!({ workspaceId: 'ws', id, ...(removed ? { removed } : {}) }) })
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const $$ = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)]
const click = (el: Element | null) => act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const rightClick = (el: Element | null) => act(async () => { el!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
const key = (el: Element | null, k: string, init: KeyboardEventInit = {}) => act(async () => { el!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })) })
const rowLabels = () => $$('[data-artifact-row]').map(row => row.querySelector('[data-artifact-title]')?.textContent ?? row.textContent)
const openSection = () => click($('[data-nav-section-toggle="artifacts"]'))
const sectionItems = () => [...document.querySelectorAll<HTMLElement>('[data-nav-sections-item]')].map(item => item.dataset.navSectionsItem)
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  artifacts = []; changed = null; menuChoice = null
  resetArtifactLists()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: {} }, loaded: true, searchFocusRequest: 0 })
  useUIStore.setState({ leftSidebarHidden: false, fileTreeReveal: null })
  useSettingsStore.setState({ showFileExplorerOnLaunch: false })
  useAgentOverviewStore.setState({ workspaces: {} })
  useActivePanelStore.setState({ activePanelId: null })
  useTransientNoticeStore.setState({ notice: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelectorAll('[role="menu"]').forEach(menu => menu.remove())
  useAppStore.setState(appInitial, true)
})

describe('when the section shows', () => {
  it('does not list artifacts until a folderless workspace gets a folder', async () => {
    seed({}, [], '')
    await render()
    expect(api.artifactList).not.toHaveBeenCalled()

    artifacts = [VENDORS]
    await act(async () => useAppStore.setState({
      workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: {}, color: '' }] as never,
    }))
    expect(api.artifactList).toHaveBeenCalledWith('ws')
    expect($('[data-nav-section="artifacts"]')).not.toBeNull()
  })

  it('T-U-053 a workspace with no artifacts has no Artifacts section, in the sidebar or the Sections menu', async () => {
    seed()
    await render()
    expect($('[data-nav-section="artifacts"]')).toBeNull()
    await click($('[data-nav-sections-menu]'))
    expect(sectionItems()).toStrictEqual(['conversations', 'files', 'changes', 'windows'])
  })

  it('T-U-053 the first artifact brings the section in, collapsed, after Windows, with the artifact glyph, colour and count', async () => {
    seed()
    await render()
    artifacts = [VENDORS]
    await announce()
    const section = $('[data-nav-section="artifacts"]')!
    expect($$('[data-nav-section]').map(item => item.dataset.navSection)).toStrictEqual(['files', 'windows', 'artifacts'])
    expect(section.dataset.open).toBe('false')
    expect($('[data-nav-section-toggle="artifacts"]')!.getAttribute('aria-expanded')).toBe('false')
    expect($('[data-nav-section-toggle="artifacts"]')!.textContent).toBe('Artifacts1')
    expect(section.querySelector<SVGElement>('[data-nav-section-toggle] svg:nth-of-type(2)')!.style.color).toBe('var(--panel-artifact)')
    expect($('[data-artifact-row]')).toBeNull()
    await click($('[data-nav-sections-menu]'))
    expect(sectionItems()).toStrictEqual(['conversations', 'files', 'changes', 'windows', 'artifacts'])
  })

  it('T-U-053 the section opens, collapses and hides like the others, and comes back from the Sections menu', async () => {
    artifacts = [VENDORS, CHECKLIST]
    seed()
    await render()
    await openSection()
    expect($('[data-nav-section="artifacts"]')!.dataset.open).toBe('true')
    expect($('[data-nav-section-count]:not(:empty)')).not.toBeNull()
    expect($('[data-nav-section-toggle="artifacts"] [data-nav-section-count]')!.textContent).toBe('2')
    expect($('[data-nav-section-grip="artifacts"]')).not.toBeNull()
    await click($('[data-nav-section-hide="artifacts"]'))
    expect($('[data-nav-section="artifacts"]')).toBeNull()
    expect(useNavStore.getState().nav.hidden).toStrictEqual(['artifacts'])
    await click($('[data-nav-sections-menu]'))
    await click(document.querySelector('[data-nav-sections-item="artifacts"]'))
    expect($('[data-nav-section="artifacts"]')).not.toBeNull()
  })

  it('T-U-053 deleting the last artifact takes the section away again', async () => {
    artifacts = [VENDORS]
    seed()
    await render()
    expect($('[data-nav-section="artifacts"]')).not.toBeNull()
    artifacts = []
    await announce('art_1a2b3c', true)
    expect($('[data-nav-section="artifacts"]')).toBeNull()
  })

  it('T-U-053 a list that cannot be read leaves the section as it was', async () => {
    artifacts = [VENDORS]
    seed()
    await render()
    api.artifactList.mockRejectedValueOnce(new Error('ipc'))
    await announce()
    expect($('[data-nav-section="artifacts"]')).not.toBeNull()
  })
})

describe('rows', () => {
  beforeEach(async () => { artifacts = [VENDORS, CHECKLIST, BUDGET]; seed(); await render(); await openSection() })

  it('T-U-053 each row shows the label and where the artifact lives (its folder once kept, else Unfiled): no chat name, no date, no icon', () => {
    expect(rowLabels()).toStrictEqual(['Vendor comparison', 'launch checklist', 'Budget'])
    expect($$('[data-artifact-place]').map(place => place.textContent)).toStrictEqual(['Unfiled', 'Unfiled', 'artifacts'])
    for (const row of $$('[data-artifact-row]')) {
      expect(row.querySelector('svg')).toBeNull()
      expect(row.children).toHaveLength(2)
      expect(row.className).toContain('min-h-[30px]')
      expect(row.className).toContain('text-[13px]')
    }
  })

  it('T-U-053 a click opens or focuses the artifact, and Enter does the same', async () => {
    await click($('[data-artifact-row="art_2b3c4d"]'))
    expect(mocks.openArtifact).toHaveBeenCalledWith('ws', 'art_2b3c4d')
    await key($('[data-artifact-row="art_3c4d5e"]'), 'Enter')
    expect(mocks.openArtifact).toHaveBeenLastCalledWith('ws', 'art_3c4d5e')
  })

  it('T-U-053 an artifact whose folder is gone shows muted and still opens (to its not-found viewer)', async () => {
    artifacts = [VENDORS, { ...CHECKLIST, missing: true }]
    await announce('art_2b3c4d')
    const row = $('[data-artifact-row="art_2b3c4d"]')!
    expect(row.dataset.missing).toBe('true')
    expect(row.className).toContain('text-muted')
    expect($('[data-artifact-row="art_1a2b3c"]')!.className).toContain('text-primary')
    await click(row)
    expect(mocks.openArtifact).toHaveBeenCalledWith('ws', 'art_2b3c4d')
  })

  it('T-U-053 the row of the viewer in use shows selected, and no row does when another window is in use', async () => {
    await act(async () => {
      seed({ viewer: { id: 'viewer', type: 'artifact', artifactId: 'art_2b3c4d' }, chat: { id: 'chat', type: 'cateAgent' } })
      useActivePanelStore.setState({ activePanelId: 'viewer' })
    })
    const selected = () => $$('[data-artifact-row][aria-current="true"]').map(row => row.dataset.artifactRow)
    expect(selected()).toStrictEqual(['art_2b3c4d'])
    expect($('[data-artifact-row="art_2b3c4d"]')!.className).toContain('bg-surface-3')
    expect($('[data-artifact-row="art_1a2b3c"]')!.className).not.toContain('bg-surface-3')
    await act(async () => { useActivePanelStore.setState({ activePanelId: 'chat' }) })
    expect(selected()).toStrictEqual([])
  })

  it('T-U-053 a create, rename, keep or delete shows as soon as the registry says so', async () => {
    artifacts = [{ ...VENDORS, label: 'Vendors, compared' }, CHECKLIST, BUDGET, summary('art_4d5e6f', 'New one', { updatedAt: '2026-11-11T13:00:00Z' })]
    await announce()
    expect(rowLabels()).toStrictEqual(['New one', 'Vendors, compared', 'launch checklist', 'Budget'])
    artifacts = [CHECKLIST]
    await announce('art_1a2b3c', true)
    expect(rowLabels()).toStrictEqual(['launch checklist'])
    expect($('[data-nav-section-toggle="artifacts"] [data-nav-section-count]')!.textContent).toBe('1')
  })

  it('T-U-053 many artifacts scroll inside the section body', async () => {
    artifacts = Array.from({ length: 60 }, (_, index) => summary(`art_${String(index).padStart(6, '0')}`, `Artifact ${index}`))
    await announce()
    expect($$('[data-artifact-row]')).toHaveLength(60)
    expect($('[data-nav-section-body="artifacts"]')!.className).toContain('overflow-auto')
  })
})

describe('the row menu and inline rename', () => {
  beforeEach(async () => { artifacts = [VENDORS, CHECKLIST, BUDGET]; seed(); await render(); await openSection() })
  const menuLabels = () => showContextMenu.mock.calls.at(-1)![0].map(item => item.type === 'separator' ? '—' : item.label)

  it('T-U-054 right-click lists the row’s actions, naming the creator chat by its title', async () => {
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    expect(menuLabels()).toStrictEqual(['Open', 'Open its chat — Compare vendors', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
    await rightClick($('[data-artifact-row="art_3c4d5e"]'))
    expect(menuLabels()).toStrictEqual(['Open', '—', 'Rename…', 'Move…', '—', 'Delete…'])
  })

  it('T-U-054 Open its chat is absent once the creator chat was deleted; Shift-F10 opens the menu too', async () => {
    await act(async () => { useChatsStore.setState({ chatsByRoot: { '/repo': [] }, loadedRoots: { '/repo': true } }) })
    await key($('[data-artifact-row="art_1a2b3c"]'), 'F10', { shiftKey: true })
    expect(menuLabels()).toStrictEqual(['Open', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
  })

  it('Rename… puts a field in the row, filled and selected; Enter renames', async () => {
    menuChoice = 'rename'
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    const field = $<HTMLInputElement>('[data-artifact-rename]')!
    expect(field.value).toBe('Vendor comparison')
    expect(field.closest('[data-artifact-row]')!.getAttribute('data-artifact-row')).toBe('art_1a2b3c')
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toStrictEqual([0, 'Vendor comparison'.length])
    await type(field, 'Vendors, compared')
    await key(field, 'Enter')
    expect(api.artifactRename).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendors, compared' })
    expect($('[data-artifact-rename]')).toBeNull()
    expect(mocks.openArtifact).not.toHaveBeenCalled()
  })

  it('Escape leaves the label as it was, and so does an empty or blank label', async () => {
    menuChoice = 'rename'
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    await type($<HTMLInputElement>('[data-artifact-rename]')!, 'Something else')
    await key($('[data-artifact-rename]'), 'Escape')
    expect($('[data-artifact-rename]')).toBeNull()
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    await type($<HTMLInputElement>('[data-artifact-rename]')!, '   ')
    await key($('[data-artifact-rename]'), 'Enter')
    expect(api.artifactRename).not.toHaveBeenCalled()
    expect(rowLabels()).toContain('Vendor comparison')
  })

  it('a rename started right after another ends keeps its field open', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let last = 0
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { frames.set(++last, run); return last })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    menuChoice = 'rename'
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    await key($('[data-artifact-rename]'), 'Escape')
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    await act(async () => { for (const run of [...frames.values()]) run(0) })
    expect($('[data-artifact-rename]')).not.toBeNull()
  })

  it('a rename the registry refuses (the artifact was deleted meanwhile) shows one notice', async () => {
    api.artifactRename.mockResolvedValueOnce({ ok: false, code: 'not-found', message: 'No artifact' })
    menuChoice = 'rename'
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    await type($<HTMLInputElement>('[data-artifact-rename]')!, 'Later')
    await key($('[data-artifact-rename]'), 'Enter')
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: "Couldn't rename the artifact", what: 'This artifact no longer exists.' })
  })

  it('Delete… asks in a dialog titled with the label; Cancel deletes nothing, Delete deletes', async () => {
    menuChoice = 'delete'
    await rightClick($('[data-artifact-row="art_3c4d5e"]'))
    const dialog = () => document.querySelector('[data-confirm-dialog]')
    expect(dialog()!.querySelector('h3')!.textContent).toBe('Delete “Budget”?')
    expect(dialog()!.textContent).toContain('artifacts/budget')
    await click([...dialog()!.querySelectorAll('button')].find(item => item.textContent === 'Cancel')!)
    expect(api.artifactDelete).not.toHaveBeenCalled()
    await rightClick($('[data-artifact-row="art_3c4d5e"]'))
    await click([...dialog()!.querySelectorAll('button')].find(item => item.textContent === 'Delete')!)
    expect(api.artifactDelete).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_3c4d5e' })
  })

  it('Keep in workspace… that is refused shows one error notice and the row stays', async () => {
    api.artifactPickFolder.mockResolvedValueOnce('/repo/src')
    api.artifactRelocate.mockResolvedValueOnce({ ok: false, code: 'not-empty', message: 'The folder must be empty' })
    menuChoice = 'relocate'
    await rightClick($('[data-artifact-row="art_1a2b3c"]'))
    expect(api.artifactPickFolder).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: "Couldn't move the artifact" })
    expect(rowLabels()).toContain('Vendor comparison')
  })
})

describe('sorting', () => {
  beforeEach(async () => { artifacts = [VENDORS, CHECKLIST, BUDGET]; seed(); await render(); await openSection() })
  const sortButton = () => $<HTMLButtonElement>('[data-artifact-sort]')!
  const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Sort by"]')
  const items = () => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  const checked = () => items().filter(item => item.getAttribute('aria-checked') === 'true').map(item => item.textContent)
  const choose = (text: string) => click(items().find(item => item.textContent === text)!)

  it('T-U-055 rows start by Date updated, newest first', () => {
    expect(rowLabels()).toStrictEqual(['Vendor comparison', 'launch checklist', 'Budget'])
  })

  it('the sort button sits in the header left of Hide, named "Sort artifacts"', () => {
    expect(sortButton().getAttribute('aria-label')).toBe('Sort artifacts')
    expect(sortButton().className).toContain('w-[22px]')
    const hide = $('[data-nav-section-hide="artifacts"]')!
    // In the header row itself, before Hide: not in the section's body.
    expect(hide.parentElement!.contains(sortButton())).toBe(true)
    expect(sortButton().compareDocumentPosition(hide) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect($('[data-nav-section-body="artifacts"]')!.contains(sortButton())).toBe(false)
  })

  it('the menu is headed Sort by, lives in the document body, and checks one item in each group', async () => {
    await click(sortButton())
    expect(menu()!.parentElement).toBe(document.body)
    expect(menu()!.querySelector('[data-artifact-sort-heading]')!.textContent).toBe('Sort by')
    expect(menu()!.querySelector('[data-artifact-sort-heading]')!.className).toContain('uppercase')
    expect(items().map(item => item.textContent)).toStrictEqual(['Date updated', 'Date created', 'Name', 'Newest first', 'Oldest first'])
    expect(menu()!.querySelectorAll('[role="separator"]')).toHaveLength(1)
    expect(checked()).toStrictEqual(['Date updated', 'Newest first'])
    expect(sortButton().getAttribute('aria-pressed')).toBe('true')
  })

  it('choosing Name reorders at once (A to Z, without regard to case), closes the menu, and the direction pair then reads A to Z / Z to A', async () => {
    await click(sortButton())
    await choose('Name')
    expect(menu()).toBeNull()
    expect(rowLabels()).toStrictEqual(['Budget', 'launch checklist', 'Vendor comparison'])
    await click(sortButton())
    expect(items().map(item => item.textContent)).toStrictEqual(['Date updated', 'Date created', 'Name', 'A to Z', 'Z to A'])
    expect(checked()).toStrictEqual(['Name', 'A to Z'])
    await choose('Z to A')
    expect(rowLabels()).toStrictEqual(['Vendor comparison', 'launch checklist', 'Budget'])
    expect(menu()).toBeNull()
  })

  it('Date created and Oldest first reorder too', async () => {
    await click(sortButton())
    await choose('Date created')
    expect(rowLabels()).toStrictEqual(['launch checklist', 'Budget', 'Vendor comparison'])
    await click(sortButton())
    await choose('Oldest first')
    expect(rowLabels()).toStrictEqual(['Vendor comparison', 'Budget', 'launch checklist'])
  })

  it('the choice is saved with this workspace’s sections, and survives opening and collapsing the section', async () => {
    await click(sortButton())
    await choose('Name')
    flushNavSave()
    expect(api.navSidebarSet).toHaveBeenLastCalledWith(expect.objectContaining({ byRoot: { '/repo': expect.objectContaining({ artifactSort: { by: 'name', dir: 'asc' }, artifacts: { open: true } }) } }))
    await openSection()
    await openSection()
    expect(useNavStore.getState().nav.byRoot['/repo'].artifactSort).toStrictEqual({ by: 'name', dir: 'asc' })
    expect(rowLabels()).toStrictEqual(['Budget', 'launch checklist', 'Vendor comparison'])
  })

  it('going back to the default stores nothing extra', async () => {
    await click(sortButton())
    await choose('Name')
    await click(sortButton())
    await choose('Date updated')
    expect(useNavStore.getState().nav.byRoot['/repo'].artifactSort).toBeUndefined()
    expect(rowLabels()).toStrictEqual(['Vendor comparison', 'launch checklist', 'Budget'])
  })

  it('Escape closes the menu and changes nothing', async () => {
    await click(sortButton())
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(menu()).toBeNull()
    expect(rowLabels()).toStrictEqual(['Vendor comparison', 'launch checklist', 'Budget'])
  })
})
