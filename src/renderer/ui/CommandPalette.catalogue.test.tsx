// Command palette — available actions, search, related rows and settings
// Test Plan: hotkey-review §4.3
import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Microphone, ChatCircleDots, Crosshair, Copy, Flag, CaretRight, X, TextAa, ArrowsOutCardinal, ArrowsOutSimple, Trash, ArrowsClockwise, CaretLeft, Globe, FileText, ListBullets, Gear } from '@phosphor-icons/react'
import { SHORTCUT_ACTIONS, storedShortcut, defaultShortcutsFor, type PanelState } from '../../shared/types'
import { platformKeyLabel } from '../../shared/shortcutPlatform'
import { i18n } from '../../shared/i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { useActivePanelStore } from '../lib/activePanel'
import { resetWorkspaceControlForTests, useControlStore } from '../lib/workspace/workspaceControl'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { registerPointerZoom } from '../lib/canvas/zoomToPointer'
import { CommandPalette } from './CommandPalette'

const initialApp = useAppStore.getState()
const initialSettings = useSettingsStore.getState()
const initialUI = useUIStore.getState()
const initialActive = useActivePanelStore.getState()
const url = location.href
const root = '/scratch/project'
const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
const browser = vi.fn<(action: string) => Promise<void>>().mockResolvedValue(undefined)
const panel = (type: PanelState['type'], title: string): PanelState => ({
  id: type, type, title, filePath: root + '/' + title, isDirty: false, owner: null, creatorActorId: 'human:local',
})
const canvas = panel('canvas','Canvas')
const markdown = panel('editor','zoom.md')
const page = panel('browser','News')
const getIds = (kind: string) => screen.queryAllByTestId(kind).map(item => item.getAttribute('data-' + kind)!)
const commands = () => getIds('palette-command')
const related = () => getIds('palette-related')
const settings = () => getIds('palette-setting')
const row = (id: string) => screen.getAllByTestId('palette-command').find(item => item.getAttribute('data-palette-command') === id)!
const search = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
const reopen = () => { act(() => useUIStore.getState().setShowCommandPalette(true)) }

function setup(active = markdown, hasCanvas = true, selected = true, folder = root) {
  const panels = { ...(hasCanvas ? { canvas } : {}), [active.id]: active }
  useAppStore.setState({
    selectedWorkspaceId: selected ? 'ws' : undefined,
    workspaces: selected ? [{ id: 'ws', rootPath: folder, name: 'Zoom Project', color: '', panels }] : [],
  })
  useActivePanelStore.setState({ activePanelId: active.id })
  useUIStore.setState({ showCommandPalette: true, showSettings: false, settingsTarget: null })
  return render(<CommandPalette />)
}
beforeEach(() => {
  history.replaceState(null, '', '?platform=darwin')
  localStorage.clear()
  resetWorkspaceControlForTests()
  if (!Element.prototype.scrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true, value: () => {},
  })
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI, windowForceReload: reload, browserShortcut: browser,
    windowCursorPosition: async () => null,
    fsSearch: async () => [{ name: 'zoom.txt', path: root + '/zoom.txt', relativePath: 'zoom.txt', isDirectory: false }],
  })
})
afterEach(() => {
  useAppStore.setState(initialApp, true)
  useSettingsStore.setState(initialSettings, true)
  useUIStore.setState(initialUI, true)
  useActivePanelStore.setState(initialActive, true)
  localStorage.clear()
  history.replaceState(null, '', url)
  resetWorkspaceControlForTests()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

// Requirement: REQ-015 AC1, AC5. The palette shall list all eligible bindings for each platform.
test.each(['darwin','linux'] as const)('T-U-27C.1.01 shows the current %s catalogue', platform => {
  history.replaceState(null, '', '?platform=' + platform)
  useSettingsStore.setState({ optimizationCapture: { ...useSettingsStore.getState().optimizationCapture, enabled: true } })
  setup()
  const expected = SHORTCUT_ACTIONS.filter(id => !/^(navigate|pan|commandPalette)/.test(id))
  expect(commands()).toStrictEqual(expect.arrayContaining(expected))
  const bindings = defaultShortcutsFor(platform)
  expect(expected.map(id => within(row(id)).queryByTestId('palette-key')?.textContent ?? ''))
    .toStrictEqual(expected.map(id => platformKeyLabel(bindings[id], platform)))
})

// Requirement: REQ-015 AC1. The palette shall omit navigation, panning and itself.
test('T-U-27C.1.02 omits directional commands but includes Zoom Toward Pointer', () => {
  setup()
  expect(commands().filter(id => /^(navigate|pan|commandPalette)/.test(id!))).toStrictEqual([])
  expect(row('zoomToPointer')).toHaveTextContent('⌘3')
})

// Requirement: REQ-015 AC2. Commands shall follow the front panel and available services.
test.each([page, markdown, panel('editor','text.txt'), panel('terminal','Shell')])('T-U-27C.1.03 limits commands for $title without a canvas', active => {
  setup(active, false)
  expect(commands().includes('reload')).toBe(active.type === 'browser')
  expect(commands().includes('markdownPreview')).toBe(active === markdown)
  expect(commands().includes('toggleOutline')).toBe(active.type === 'editor')
  expect(commands()).not.toContain('contextFlag')
  expect(commands()).not.toContain('zoomToPointer')
  expect(commands()).toContain('reloadWindow')
})

// Requirement: REQ-015 AC3. Files shall have a single command showing its current key.
test('T-U-27C.1.04 Files is listed once', () => {
  useSettingsStore.setState({ customShortcuts: { toggleFileExplorer: storedShortcut('j', { command: true }) } })
  setup()
  expect(commands().filter(id => ['nav-section-files','toggleFileExplorer'].includes(id!))).toStrictEqual(['toggleFileExplorer'])
  expect(row('toggleFileExplorer')).toHaveTextContent('Show or Hide Files⌘J')
})

// Requirement: REQ-015 AC1. Force Reload shall target the front browser or the host window exclusively.
test.each([page, markdown])('T-U-27C.1.05 hard reload in $title', active => {
  setup(active)
  expect(screen.getAllByText('Force Reload')).toHaveLength(1)
  fireEvent.click(screen.getByText('Force Reload'))
  expect(browser).toHaveBeenCalledTimes(active === page ? 1 : 0)
  expect(reload).toHaveBeenCalledTimes(active === page ? 0 : 1)
  expect(browser.mock.calls).toStrictEqual(active === page ? [['reloadHard']] : [])
})

// Requirement: REQ-015 AC5. Reopening shall show the changed key.
test('T-U-27C.1.06 a changed key appears on the next open', () => {
  setup()
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  act(() => useSettingsStore.setState({ customShortcuts: { toggleOutline: storedShortcut('m', { command: true }) } }))
  reopen()
  expect(row('toggleOutline')).toHaveTextContent('⌘M')
})

// Requirement: REQ-015 AC6. Each command shall render an icon, including the specified new glyphs.
test('T-U-27C.1.07 checks every row and the new command glyphs', () => {
  useSettingsStore.setState({ optimizationCapture: { ...useSettingsStore.getState().optimizationCapture, enabled: true } })
  setup()
  const icons = {
    voiceNew: Microphone, voiceContinue: Microphone, dictate: Microphone, quickChat: ChatCircleDots,
    contextReadout: Crosshair, contextCopy: Copy, contextFlag: Flag, switchWorkspaceWindow: CaretRight, closeWindow: X,
    interfaceBigger: TextAa, interfaceSmaller: TextAa, interfaceReset: TextAa, fitToContents: ArrowsOutCardinal,
    zoomToPointer: ArrowsOutSimple, deleteNode: Trash, reloadWindow: ArrowsClockwise, markdownPreview: FileText,
    toggleOutline: ListBullets, workspaceConfiguration: Gear, settings: Gear,
  }
  function check(expected: typeof icons | Record<string,typeof Gear>) {
    expect(commands().filter(id => !row(id).innerHTML.includes('<svg'))).toStrictEqual([])
    // Compare the drawn paths, ignoring size and host attributes.
    const mismatches = Object.entries(expected).filter(([id, Icon]) => {
      const glyph = document.createElement('div')
      glyph.innerHTML = renderToStaticMarkup(<Icon size={16} />)
      const drawing = glyph.innerHTML.replace(/^<svg[^>]*>|<\/svg>$/g, '')
      return !row(id).innerHTML.includes(drawing)
    })
    expect(mismatches.map(([id]) => id)).toStrictEqual([])
  }
  check(icons)
  act(() => {
    useAppStore.setState({ workspaces: [{ ...useAppStore.getState().workspaces[0], panels: { canvas, browser: page } }] })
    useActivePanelStore.setState({ activePanelId: page.id })
  })
  check({ reload: ArrowsClockwise, back: CaretLeft, forward: CaretRight, focusUrl: Globe })
})

// Requirement: REQ-015 AC1. Zoom Toward Pointer shall reuse the last pointer on the canvas.
test('T-U-27C.1.08 zooms at the previous canvas pointer after clicking inside the palette', async () => {
  const target = document.createElement('div')
  target.setAttribute('data-canvas-container','')
  document.body.append(target)
  const zoom = vi.fn<(point: { x: number; y: number }) => void>()
  const remove = registerPointerZoom(target, zoom)
  try {
    fireEvent.pointerMove(target, { clientX: 93, clientY: 61 })
    setup()
    fireEvent.click(screen.getByText('Zoom Toward Pointer'))
    await waitFor(() => expect(zoom).toHaveBeenCalledExactlyOnceWith({ x: 93, y: 61 }))
  } finally { remove(); target.remove() }
})

// Requirement: REQ-016 AC2. Previous names and familiar words shall remain searchable.
test.each([['toggle sidebar','toggleSidebar'],['folders','toggleFileExplorer'],['ask','newAgent'],['larger','interfaceBigger'],['speak','voiceNew'],['leave','releaseToCanvas'],['new editor','newEditor'],['mic','dictate']])(
  'T-U-27C.2.05 finds commands by the locale alias %s', (query, id) => {
    setup()
    search(query)
    expect(commands()).toContain(id)
  })

// Requirement: REQ-016 AC3. AI shall find every available AI command and New Agent Chat.
test('T-U-27C.2.06 searches the full AI group', () => {
  useSettingsStore.setState({ optimizationCapture: { ...useSettingsStore.getState().optimizationCapture, enabled: true } })
  setup()
  search('ai')
  expect(commands()).toStrictEqual(expect.arrayContaining(['newAgent','quickChat','voiceNew','voiceContinue','dictate','showRelated','contextCopy','contextReadout','contextFlag']))
})

// Requirement: REQ-016 AC6. No match shall omit empty headings and retain the search action.
test('T-U-27C.2.07 no empty sections', () => {
  setup()
  search('xqvvz')
  expect(screen.queryByText(/^(Commands|Related|Settings)$/)).toBeNull()
  expect(screen.getByText('Search inside files for “xqvvz”')).toBeVisible()
})

// Requirement: REQ-016 AC2. Search terms shall come from the currently loaded locale.
test('T-U-27C.2.08 changing a translation changes matches', () => {
  const key = 'commandAliases.newTerminal'
  const previous = i18n.getResource('en','common',key)
  try {
    i18n.addResource('en','common',key,'consolelocale')
    setup()
    search('consolelocale')
    expect(commands()).toContain('newTerminal')
    search('shell')
    expect(commands()).not.toContain('newTerminal')
  } finally { i18n.addResource('en','common',key,previous) }
})

// Requirement: REQ-017 AC5. A recent command shall disappear when no longer available.
test('T-U-27C.3.05 unavailable recents stay hidden', () => {
  const { unmount } = setup(page)
  fireEvent.click(screen.getByText('Focus Address Bar'))
  unmount()
  setup(markdown)
  expect(commands()).not.toContain('focusUrl')
  expect(commands()).not.toContain('back')
})

// Requirement: REQ-017 AC2. The six direct zoom matches shall retain catalogue order.
test('T-U-27C.3.06 zoom has a stable direct order', () => {
  setup()
  search('zoom')
  expect(commands()).toStrictEqual(['zoomIn','zoomOut','zoomReset','zoomToFit','zoomToSelection','zoomToPointer'])
})

// Requirement: REQ-018 AC2. Related shall show the remaining zoom and paired arrangement commands.
test('T-U-27C.4.02 displays the two related zoom actions in order with keys', () => {
  setup()
  search('zoom')
  expect(related()).toStrictEqual(['fitToContents','tidyUp'])
  expect(screen.getAllByTestId('palette-related').map(item => within(item).getByTestId('palette-key').textContent)).toStrictEqual(['⌘4','⌘G'])
})

// Requirement: REQ-018 AC4. Tab and workspace searches shall cover their families.
test('T-U-27C.4.03 fills the windows and workspace families', () => {
  setup()
  search('tab')
  expect([...commands(),...related()]).toStrictEqual(expect.arrayContaining(['nextTab','previousTab','focusNext','focusPrevious']))
  search('workspace')
  expect([...commands(),...related()]).toStrictEqual(expect.arrayContaining(['newWorkspace','openWorkspace','nextWorkspace','previousWorkspace','switchWorkspaceWindow','closeWindow']))
})

// Requirement: REQ-018 AC1, AC5. Related shall omit duplicates and unavailable commands.
test('T-U-27C.4.04 text size exhausts its family and unavailable rows stay hidden', () => {
  setup()
  search('text size')
  expect(commands()).toStrictEqual(['interfaceBigger','interfaceSmaller','interfaceReset'])
  expect(screen.queryByText('Related')).toBeNull()
  search('voice')
  expect(related()).not.toContain('contextFlag')
  const ids = [...commands(), ...related()]
  expect(new Set(ids).size).toBe(ids.length)
})

// Requirement: REQ-018 AC6. Selecting a related action shall run it.
test('T-U-27C.4.05 related settings action opens Global Settings', () => {
  setup()
  search('keyboard shortcuts')
  expect(related()).toContain('settings')
  fireEvent.click(screen.getByText('Global Settings'))
  expect(useUIStore.getState().showSettings).toBe(true)
  expect(useUIStore.getState().showCommandPalette).toBe(false)
  reopen()
  expect(commands()[0]).toBe('settings')
})

// Requirement: REQ-018 AC3. Voice shall list dictation and settings.
test('T-U-27C.4.06 searches across voice commands and settings', () => {
  setup()
  search('voice')
  expect(commands()).toStrictEqual(expect.arrayContaining(['voiceNew','voiceContinue','dictate']))
  expect(screen.getAllByText('Global settings › Voice').length).toBeGreaterThan(0)
})

// Requirement: REQ-018 AC2. Fit and arrange search words shall omit zoom.
test('T-U-27C.4.07 keeps fit and tidy in Related', () => {
  setup()
  const aliases = ['fitToContents','tidyUp'].map(id => i18n.getResource('en','common','commandAliases.' + id))
  expect(aliases).toStrictEqual([expect.any(String), expect.any(String)])
  search('Fit section to contents')
  expect(commands()).toStrictEqual(['fitToContents'])
  search('Fit window to contents')
  expect(commands()).toStrictEqual(['fitToContents'])
  expect(aliases.join(' ')).not.toMatch(/\bzoom/i)
})

// Requirement: REQ-019 AC2. Text size and zoom shall find the drawn settings and breadcrumbs.
test('T-U-27C.5.01 finds the four appearance controls and Zoom speed', () => {
  setup()
  search('text size')
  expect(settings()).toStrictEqual(['text-size-on-the-canvas','text-size-in-tabs','markdown-preview-text-size','interface-size'])
  expect(screen.getAllByText('Global settings › Appearance')).toHaveLength(4)
  search('zoom')
  expect(settings()).toStrictEqual(['zoom-speed'])
  expect(screen.getByText('Global settings › Canvas')).toBeVisible()
})

// Requirement: REQ-019 AC1. Results shall be capped at eight settings.
test('T-U-27C.5.02 limits common matches', () => {
  setup()
  search('a')
  expect(settings()).toHaveLength(8)
})

// Requirement: REQ-019 AC3. Choosing a setting shall close the palette and set the highlight target.
test('T-U-27C.5.03 opens the individual setting', () => {
  setup()
  search('zoom')
  fireEvent.click(screen.getByText('Zoom speed'))
  expect(useUIStore.getState().showCommandPalette).toBe(false)
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'global', section: 'canvas', anchor: 'zoom-speed' })
})

// Requirement: REQ-019 AC4. Workspace settings shall follow the selected workspace and its capabilities.
test('T-U-27C.5.04 scopes workspace configuration and hides worktree settings without a repo', () => {
  const { unmount } = setup(markdown,true,false)
  search('grid style')
  expect(settings()).not.toContain('grid-style')
  unmount()
  setup(markdown,true,true,'')
  search('linked paths')
  expect(settings()).not.toContain('linked-paths')
  search('grid style')
  expect(screen.getByText('Workspace configuration › Appearance')).toBeVisible()
  fireEvent.click(screen.getByText('Grid style'))
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: 'ws', section: 'appearance', anchor: 'grid-style' })
})

// Requirement: REQ-019 AC5. The settings list shall exclude keyboard binding rows.
test('T-U-27C.5.05 lists zoom speed without keyboard rows', () => {
  setup()
  search('zoom')
  expect(settings()).toContain('zoom-speed')
  expect(screen.queryByText(/› Keyboard shortcuts/i)).toBeNull()
})

// Requirement: REQ-019 AC6. Watching shall permit opening a setting.
test('T-U-27C.5.06 opens Settings while watching', () => {
  setup()
  act(() => useControlStore.getState().set(root, { inControl: false, holderName: 'Owner', lost: false }))
  search('zoom')
  fireEvent.click(screen.getByText('Zoom speed'))
  expect(useUIStore.getState().settingsTarget).toMatchObject({ anchor: 'zoom-speed' })
})

// Requirement: REQ-019 AC7. All nonempty sections shall follow the published order.
test('T-U-27C.5.07 orders commands, related, settings, workspaces, windows, files and search', async () => {
  setup()
  search('zoom')
  await screen.findAllByText('zoom.txt')
  expect(screen.getAllByText(/^(Commands|Related|Settings|Workspaces|Open windows|Files|Search inside files for “zoom”)$/).map(el => el.textContent))
    .toStrictEqual(['Commands','Related','Settings','Workspaces','Open windows','Files','Search inside files for “zoom”'])
})

// Requirement: REQ-020 AC1. The final action shall search file contents with the typed text.
test('T-U-27C.6.01 passes the exact query to file search', () => {
  setup()
  search('Vendor Search')
  const item = screen.getByText('Search inside files for “Vendor Search”')
  expect(screen.getByTestId('palette-search')).toHaveTextContent('⇧⌘F')
  fireEvent.click(item)
  expect(useUIStore.getState().workspaceSearchInvocation?.query).toBe('Vendor Search')
})

// Requirement: REQ-020 AC3. No workspace shall mean no file search action.
test('T-U-27C.6.02 removes the last action without a workspace', () => {
  const { unmount } = setup()
  search('needle')
  expect(screen.getByText('Search inside files for “needle”')).toBeVisible()
  unmount()
  setup(markdown,true,false)
  search('needle')
  expect(screen.queryByText('Search inside files for “needle”')).toBeNull()
})

// Requirement: REQ-020 AC2. The placeholder shall distinguish finding a file from searching its contents.
test('T-U-27C.6.03 only the last action promises a content search', () => {
  setup()
  expect(screen.getByRole('textbox')).toHaveAttribute('placeholder','Find commands, settings, windows, workspaces and files by name')
  search('needle')
  expect(screen.getAllByText(/search inside/i)).toHaveLength(1)
})

// Requirement: REQ-015 AC2. A selected document shall offer the same actions as a focused document.
test('T-U-27C.1.09 a single canvas selection offers Markdown and outline before Enter', () => {
  const store = getOrCreateCanvasStoreForPanel('canvas')
  const id = store.getState().addNode('editor','editor',{ x: 30, y: 40 }, { width: 400, height: 300 })
  store.getState().focusNode(id)
  try {
    setup()
    act(() => useActivePanelStore.setState({ activePanelId: 'canvas' }))
    expect(commands()).toStrictEqual(expect.arrayContaining(['markdownPreview','toggleOutline']))
    act(() => store.setState({ selection: [] }))
    expect(commands()).not.toContain('markdownPreview')
    expect(commands()).not.toContain('toggleOutline')
  } finally { releaseCanvasStoreForPanel('canvas') }
})

// Requirement: REQ-017 AC5. Unavailable commands shall not return through recent history.
test('T-U-27C.3.07 closing the workspace removes its recent configuration command', () => {
  const { unmount } = setup()
  fireEvent.click(screen.getByText('Workspace Configuration'))
  unmount()
  setup(markdown, true, false)
  expect(commands()).not.toContain('workspaceConfiguration')
})

// Requirement: REQ-016 AC2. Each built-in row shall have translated aliases including earlier Settings and Close Window labels.
test.each([page, markdown])('T-U-27C.2.09 locale covers every listed command in $title and former Settings and window names', active => {
  useSettingsStore.setState({ optimizationCapture: { ...useSettingsStore.getState().optimizationCapture, enabled: true } })
  setup(active)
  const missing = commands().filter(id => !i18n.getResource('en','common','commandAliases.' + id))
  expect(missing).toStrictEqual([])
  expect(i18n.getResource('en', 'common', 'commandAliases.closeWindow')).toMatch(/close window/i)
  search('open global settings')
  expect(commands()).toContain('settings')
  search('open workspace configuration')
  expect(commands()).toContain('workspaceConfiguration')
})

// Requirement: REQ-022 AC2. Either word shall find the Keyboard Shortcuts action.
test.each(['keyboard','shortcuts'])('T-U-27D.1.02 finds Keyboard Shortcuts by %s', term => {
  setup()
  search(term)
  expect(row('shortcutHelp')).toHaveTextContent('Keyboard Shortcuts')
})

// Requirement: REQ-030 AC2. The palette shall still offer both ways to access boards and maps.
test('T-U-27D.9.03 retains board and map actions in the palette', () => {
  setup()
  search('board')
  expect(commands()).toStrictEqual(expect.arrayContaining(['newBoard', 'openBoard']))
  search('map')
  expect(commands()).toStrictEqual(expect.arrayContaining(['newMap', 'openMap']))
})
