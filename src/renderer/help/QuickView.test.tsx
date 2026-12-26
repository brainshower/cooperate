// Keyboard Shortcuts — groups, labels and non-modal interaction
// Test Plans: hotkey-review §4.5, canvas-keyboard-navigation §4.1.2, canvas-keyboard-navigation §4.1.6
import { defaultSwitcherEnv } from '../canvas/switcher/switcherStore'
import { act, waitFor, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { storedShortcut } from '../../shared/types'
import { i18n } from '../../shared/i18n'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { setActivePanel, getActivePanelId } from '../lib/activePanel'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { resetWorkspaceControlForTests, useControlStore } from '../lib/workspace/workspaceControl'
import { useShortcuts } from '../hooks/useShortcuts'
import { groups as catalogue, visibleRows, type HelpAction } from './quickViewRows'
import { defaultShortcutsFor } from '../../shared/types'
import { QuickView, ShortcutRow } from './QuickView'
import { groups, still } from './shortcutBoard.fixture'

const app = useAppStore.getState()
const ui = useUIStore.getState()
const prefs = useSettingsStore.getState()
const active = getActivePanelId()
const url = location.href
const root = '/scratch/help'
const full = vi.fn<() => Promise<void>>()
const card = () => screen.getByTestId('quick-view')
const group = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const rows = () => screen.getAllByTestId('quick-view-row')
const row = (title: string) => rows().find(item => within(item).queryByText(title))!
const labels = () => screen.getAllByTestId('quick-view-label').map(el => el.textContent)
const keys = (name: string) => within(row(name)).getAllByTestId('keycap').map(el => el.textContent)
const canvas = () => getOrCreateCanvasStoreForPanel('help-canvas')
const toggle = () => fireEvent.keyDown(document.body, { key: 'H', code: 'KeyH', metaKey: true, shiftKey: true })
const show = (open = true) => act(() => useUIStore.getState().setShowShortcutHelp(open))
const watch = () => act(() => useControlStore.getState().set(root, { inControl: false, holderName: 'Owner', lost: false }))

function Host({ pane }: { pane: boolean }) {
  useShortcuts(canvas())
  return <><textarea aria-label="Editor"/><QuickView {...{ pane }} /></>
}
function mount(platform = 'darwin', pane = false, open = true) {
  history.replaceState(null, '', '?platform=' + platform)
  useUIStore.getState().setShowShortcutHelp(open)
  return render(<Host pane={pane} />)
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('innerWidth', 1440)
  vi.stubGlobal('innerHeight', 900)
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI, windowToggleFullscreen: full, onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {}, setSetting: async () => {}, setSettings: async () => {},
  })
  useSettingsStore.setState({ customShortcuts: {}, optimizationCapture: { ...prefs.optimizationCapture, enabled: false } })
  useAppStore.setState({ selectedWorkspaceId: 'help', workspaces: [{ id: 'help', name: 'Help', color: '', rootPath: root,
    panels: { 'help-canvas': { id: 'help-canvas', type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:local' } } }] })
  setActivePanel('help-canvas')
  canvas().getState().setContainerSize({ width: 1440, height: 900 })
})
afterEach(() => {
  releaseCanvasStoreForPanel('help-canvas')
  setActivePanel(active)
  resetWorkspaceControlForTests()
  useAppStore.setState(app, true)
  useSettingsStore.setState(prefs, true)
  useUIStore.setState(ui, true)
  history.replaceState(null, '', url)
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

// Requirement: REQ-022 AC1. The shortcut shall toggle a non-dialog help view.
test('T-I-27D.1.01 toggles the quick view by key', () => {
  mount('darwin', false, false)
  toggle()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(card()).toBeVisible()
  toggle()
  expect(screen.queryByTestId('quick-view')).toBeNull()
})

// Requirement: REQ-022 AC3. Escape shall close only while help owns the keyboard.
test('T-I-27D.1.02 Escape follows keyboard focus', () => {
  mount()
  expect(card()).toHaveFocus()
  fireEvent.keyDown(card(), { key: 'Escape' })
  expect(screen.queryByTestId('quick-view')).toBeNull()
  toggle()
  const editor = screen.getByRole('textbox', { name: 'Editor' })
  editor.focus()
  fireEvent.keyDown(editor, { key: 'Escape' })
  expect(card()).toBeVisible()
})

// Requirement: REQ-022 AC4. A command or outside click shall leave help open.
test('T-I-27D.1.03 stays open across commands and outside clicks', () => {
  mount()
  fireEvent.keyDown(card(), { key: 'k', code: 'KeyK', metaKey: true })
  expect(useUIStore.getState().showCommandPalette).toBe(true)
  fireEvent.click(screen.getByRole('textbox', { name: 'Editor' }))
  expect(card()).toBeVisible()
})

// Requirement: REQ-023 AC1. The view shall remain in window coordinates when the canvas moves.
test('T-U-27D.2.01 ignores pan and zoom', () => {
  mount()
  expect(card()).toHaveStyle({ width: '600px', height: '640px' })
  const original = card().style.cssText
  act(() => canvas().getState().setZoomAndOffset(0.4, { x: 370, y: 940 }))
  expect(card().style.cssText).toBe(original)
})

function drag() {
  fireEvent.pointerDown(screen.getByTestId('quick-view-header'), { button: 0, clientX: 850, clientY: 220, pointerId: 1 })
  fireEvent.pointerMove(window, { clientX: 62, clientY: 86, pointerId: 1 })
  fireEvent.pointerUp(window, { clientX: 62, clientY: 86, pointerId: 1 })
}

// Requirement: REQ-023 AC2. Drag and resize shall keep both scrolling lists within the window.
test('T-U-27D.2.02 moves over sidebars and clamps on resize', () => {
  mount()
  drag()
  expect(card()).toHaveStyle({ left: '20px', top: '50px' })
  fireEvent.pointerDown(screen.getByTestId('quick-view-close'), { button: 0, clientX: 42, clientY: 80 })
  fireEvent.pointerMove(window, { clientX: 100, clientY: 100 })
  expect(card()).toHaveStyle({ left: '20px', top: '50px' })
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 420)
  fireEvent.resize(window)
  expect(card()).toHaveStyle({ width: '390px', height: '420px', left: '0px', top: '0px' })
  expect(screen.getByRole('navigation')).toHaveClass('overflow-y-auto')
  expect(screen.getByTestId('quick-view-rows')).toHaveClass('overflow-y-auto')
})

// Requirement: REQ-023 AC3. Opening help shall leave the workspace and canvas window inventory unchanged.
test('T-U-27D.2.03 is absent from the canvas, window list and saved layout', () => {
  const before = useAppStore.getState().workspaces
  mount()
  expect(card()).toBeVisible()
  expect(canvas().getState().nodes).toStrictEqual({})
  expect(useAppStore.getState().workspaces).toBe(before)
})

// Requirement: REQ-023 AC1. Only the card shall intercept pointer events.
test('T-U-27D.2.04 allows clicks outside the card', () => {
  mount()
  expect(screen.getByTestId('quick-view-layer')).toHaveClass('pointer-events-none')
  expect(card()).toHaveClass('pointer-events-auto')
})

// Requirement: REQ-023 AC4. The view shall sit between workspace chrome and the palette.
test('T-U-27D.2.05 floats above chrome and below the palette', () => {
  const { container } = mount()
  const layer = screen.getByTestId('quick-view-layer')
  expect(container).not.toContainElement(layer)
  expect(layer).toHaveClass('fixed','z-40')
})

// Requirement: REQ-023 AC5. The browser occlusion observer shall track the card only while open.
test('T-U-27D.2.06 advertises its bounds to native browsers until closed', () => {
  mount()
  const occluder = card()
  expect(occluder).toHaveAttribute('data-browser-occluder')
  show(false)
  expect(occluder).not.toBeInTheDocument()
})

// Requirement: REQ-024 AC1. The first open shall show Start here clear of the bottom toolbar.
test('T-U-27D.3.01 starts at the lower right', () => {
  mount()
  expect(card()).toHaveStyle({ left: '808px', top: '184px' })
  expect(screen.getByText('Start here')).toHaveAttribute('aria-pressed','true')
})

// Requirement: REQ-024 AC2. The last place and group shall survive reopening.
test('T-U-27D.3.02 remembers a drag and selection', () => {
  mount()
  group('Creating')
  drag()
  show(false)
  show()
  expect(card()).toHaveStyle({ left: '20px', top: '50px' })
  expect(screen.getByText('Creating')).toHaveAttribute('aria-pressed','true')
})

// Requirement: REQ-024 AC2. The preferences shall stay on this computer.
test('T-U-27D.3.03 stores group and coordinates outside the workspace', () => {
  const workspaces = useAppStore.getState().workspaces
  mount()
  group('Documents')
  drag()
  expect(useAppStore.getState().workspaces).toBe(workspaces)
  expect(JSON.parse(localStorage.getItem('cooperate.quickView') ?? '{}')).toStrictEqual({ group: 'documents', frame: { left: 20, top: 50 } })
})

// Requirement: REQ-024 AC5. Pane and floating card shall share the remembered group.
test('T-U-27D.3.04 restores the same group in pane mode', () => {
  const { unmount } = mount()
  group('Creating')
  unmount()
  mount('darwin', true)
  expect(screen.getByText('Creating')).toHaveAttribute('aria-pressed','true')
  expect(row('New terminal')).toBeVisible()
})

// Requirement: REQ-024 AC3. The pane shall close by all three controls without changing the workspace layout.
test('T-I-27D.3.01 a tabs-only pane has no grip or persisted panel', () => {
  useAppStore.setState({ workspaces: [{ ...useAppStore.getState().workspaces[0], panels: {} }] })
  const before = useAppStore.getState().workspaces
  mount('darwin', true)
  expect(card()).toHaveAttribute('data-mode','pane')
  expect(screen.queryByTestId('quick-view-grip')).toBeNull()
  fireEvent.click(screen.getByTestId('quick-view-close'))
  expect(screen.queryByTestId('quick-view')).toBeNull()
  toggle()
  fireEvent.keyDown(card(), { key: 'Escape' })
  expect(screen.queryByTestId('quick-view')).toBeNull()
  toggle()
  toggle()
  expect(screen.queryByTestId('quick-view')).toBeNull()
  expect(useAppStore.getState().workspaces).toBe(before)
})

// Requirement: REQ-024 AC3. The fixed pane shall reserve 480 pixels in the dock layout.
test('T-I-27D.3.02 reserves horizontal space without a resize handle', () => {
  const { container } = mount('darwin', true)
  expect(container).toContainElement(card())
  expect(card()).toHaveStyle({ width: '480px', flexShrink: '0' })
  expect(screen.queryByRole('separator')).toBeNull()
})

// Requirement: REQ-025 AC1. Keyboard Shortcuts shall offer all ten groups in board order.
test('T-U-27D.4.01 lists the groups in order', () => {
  mount()
  expect(screen.getAllByTestId('quick-view-group').map(button => button.textContent)).toStrictEqual(groups.map(([name]) => name))
})

// Requirement: REQ-025 AC1. Each platform shall match the design board for every group.
test.each(['darwin','linux'])('T-U-27D.4.02 matches all rows on %s', platform => {
  mount(platform)
  expect(groups.map(([name]) => { group(name); return labels() })).toStrictEqual(groups.map(([,items]) => items.map(([name]) => name)))
})

// Requirement: REQ-025 AC3. Capture shall expose the two local developer rows.
test('T-U-27D.4.03 shows the extra developer keys only with capture enabled', () => {
  mount()
  group('Working with AI')
  expect(labels()).toHaveLength(6)
  act(() => useSettingsStore.setState({ optimizationCapture: { ...prefs.optimizationCapture, enabled: true } }))
  expect(labels().slice(6)).toStrictEqual(['Show context capture','Flag this moment'])
  expect(keys('Show context capture')).toHaveLength(1)
  expect(keys('Flag this moment')).toHaveLength(1)
})

// Requirement: REQ-025 AC4. Terminal shall show its platform keys and no row may render an empty key.
test.each(['darwin','linux'])('T-U-27D.4.04 shows terminal keys and no blank rows on %s', platform => {
  mount(platform)
  group('Terminal')
  expect(keys('Start, end of the line')).toStrictEqual(platform === 'darwin' ? ['⌘←','⌘→'] : ['Home','End'])
  expect(keys('Copy, paste')).toStrictEqual(platform === 'darwin' ? ['⌘C','⌘V'] : ['Ctrl+Shift+C','Ctrl+Shift+V'])
  const blanks = groups.flatMap(([name]) => {
    group(name)
    return rows().filter(item => !within(item).queryAllByTestId('keycap').some(key => key.textContent?.trim()))
  })
  expect(blanks).toStrictEqual([])
})

// Requirement: REQ-025 AC5. The header and footer shall show current shortcuts and link to key settings.
test('T-U-27D.4.05 identifies help and links to Keyboard Shortcuts settings', () => {
  mount()
  const header = screen.getByTestId('quick-view-header')
  expect(header).toHaveTextContent('Keyboard Shortcuts⇧⌘H')
  expect(within(header).getByTestId('help-icon')).toBeVisible()
  expect(card()).toHaveTextContent('Any other command⌘K')
  act(() => useSettingsStore.setState({ customShortcuts: { shortcutHelp: storedShortcut('') } }))
  expect(within(header).queryByTestId('keycap')).toBeNull()
  fireEvent.click(screen.getByText('Change keys'))
  expect(useUIStore.getState().settingsTarget).toMatchObject({ screen: 'global', section: 'keyboard-shortcuts' })
})

// Requirement: REQ-025 AC6. Every group and row shall use the current locale.
test('T-U-27D.4.06 translates group and row names', async () => {
  const locale = i18n.language
  const dictionary = i18n.getResource('en','dialogs','quickView') ?? {}
  const translated = Object.fromEntries(Object.keys(dictionary).map(id => [id, 'translated-' + id]))
  i18n.addResourceBundle('fr','dialogs',{ quickView: translated })
  try {
    await i18n.changeLanguage('fr')
    mount()
    const names = screen.getAllByTestId('quick-view-group').flatMap(button => {
      fireEvent.click(button)
      return [button.textContent, ...labels()]
    })
    expect(names.filter(name => !name?.startsWith('translated-'))).toStrictEqual([])
    group('translated-startHere')
    expect(keys('translated-pan')).toStrictEqual(['translated-drag'])
  } finally {
    await i18n.changeLanguage(locale)
    i18n.removeResourceBundle('fr','dialogs')
  }
})

// Requirement: REQ-026 AC1. Command rows shall display the current platform labels and separators.
test.each(['darwin','linux'])('T-U-27D.5.01 shows all current keys on %s', platform => {
  mount(platform)
  const actual = groups.map(([name]) => {
    group(name)
    return rows().map(item => item.textContent)
  })
  expect(actual).toStrictEqual(groups.map(([,items]) => items.map(([title, mac, linux]) => title + (platform === 'darwin' ? mac : linux).join('/'))))
})

// Requirement: REQ-026 AC2. Open help shall follow rebinding and clearing.
test('T-U-27D.5.02 updates changed and cleared keys without reopening', () => {
  mount()
  group('Moving around')
  expect(keys('Fit to contents')).toStrictEqual(['⌘4'])
  expect(labels()).not.toContain('Fit section to contents')
  act(() => useSettingsStore.setState({ customShortcuts: {
    zoomToFit: storedShortcut('p', { command: true }), zoomIn: storedShortcut(''), zoomReset: storedShortcut(''), fitToContents: storedShortcut(''),
  } }))
  expect(keys('Zoom to fit all windows')).toStrictEqual(['⌘P'])
  expect(keys('Zoom in, out, 100%')).toStrictEqual(['⌘−'])
  expect(labels()).not.toContain('Fit to contents')
})

// Requirement: REQ-026 AC3. Gestures shall expand into the four individual bindings when one changes.
test('T-U-27D.5.03 expands the navigation and pan gestures', () => {
  mount()
  group('Moving around')
  expect(keys('Move to the next window')).toStrictEqual(['⌘ + arrow'])
  expect(keys('Pan the canvas')).toStrictEqual(['⇧ + arrow','Space + drag'])
  act(() => useSettingsStore.setState({ customShortcuts: {
    navigateUp: storedShortcut('i', { command: true }), panDown: storedShortcut('j', { shift: true }),
  } }))
  expect(keys('Move to the next window')).toStrictEqual(['⌘I','⌘↓','⌘←','⌘→'])
  expect(keys('Pan the canvas')).toStrictEqual(['⇧↑','⇧J','⇧←','⇧→','Space + drag'])
})

// Requirement: REQ-026 AC4. Fixed browser, terminal and standard rows shall ignore application key changes.
test.each(['darwin','linux'])('T-U-27D.5.04 keeps fixed keys on %s', platform => {
  mount(platform)
  act(() => useSettingsStore.setState({ customShortcuts: { saveFile: storedShortcut(''), closePanel: storedShortcut('') } }))
  const fixed = groups.slice(7)
  expect(fixed.map(([name,items]) => { group(name); return items.map(([title]) => keys(title)) }))
    .toStrictEqual(fixed.map(([,items]) => items.map(([,mac,linux]) => platform === 'darwin' ? mac : linux)))
})

// Requirement: REQ-026 AC5. Help shall not read palette recents or record usage.
test('T-U-27D.5.05 records only the chosen group', () => {
  const read = vi.spyOn(Storage.prototype,'getItem')
  try {
    mount()
    group('Documents')
    fireEvent.click(row('Preview Markdown'))
    expect(read).not.toHaveBeenCalledWith('cooperate.recentCommands')
    expect(Object.keys(localStorage)).toStrictEqual(['cooperate.quickView'])
    expect(JSON.parse(localStorage.getItem('cooperate.quickView')!)).toStrictEqual({ group: 'documents' })
  } finally { read.mockRestore() }
})

// Requirement: REQ-027 AC2. Only the eighteen informational rows shall have no action.
test('T-U-27D.6.01 separates still rows from clickable commands', () => {
  mount()
  const inert = groups.flatMap(([name]) => {
    group(name)
    return rows().filter(item => item.getAttribute('aria-disabled') === 'true' && item.classList.contains('cursor-default')).map(item => within(item).getByTestId('quick-view-label').textContent)
  })
  expect([...new Set(inert)].sort()).toStrictEqual([...still].sort())
})

const pairs = [
  ['Moving around','Zoom in, out, 100%','zoomIn'],
  ['Finding and viewing','Bigger, smaller, 100% interface','interfaceBigger'],
  ['Windows and tabs','Next, previous window','focusNext'],
  ['Windows and tabs','Next, previous tab','nextTab'],
  ['Windows and tabs','Next, previous workspace','nextWorkspace'],
] as const

// Requirement: REQ-027 AC3. Each pair shall select the first named command.
test.each(pairs)('T-U-27D.6.02 %s runs the first action in %s', (name,title,action) => {
  const id = groups.findIndex(([label]) => label === name)
  const item = groups[id][1].findIndex(([label]) => label === title)
  const commands = visibleRows(catalogue[id].rows, 'darwin', defaultShortcutsFor('darwin'), false)
  const dispatch = vi.fn<(command: HelpAction) => void>()
  render(<ShortcutRow row={commands[item]} invoke={dispatch} tabIndex={0} />)
  fireEvent.click(screen.getByText(title))
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(action)
})

// Requirement: REQ-027 AC6. Tab and arrows shall navigate groups, rows, footer and close button.
test('T-U-27D.6.03 follows the reading order and activates a focused row', async () => {
  const user = userEvent.setup()
  mount()
  await user.tab()
  expect(screen.getByText('Start here')).toHaveFocus()
  await user.keyboard('{ArrowDown}')
  expect(screen.getByText('Moving around')).toHaveFocus()
  await user.tab()
  expect(row('Zoom to fit all windows')).toHaveFocus()
  await user.keyboard('{ArrowDown}{ArrowUp}')
  expect(row('Zoom to fit all windows')).toHaveFocus()
  await user.tab()
  expect(screen.getByText('Change keys')).toHaveFocus()
  await user.tab()
  expect(screen.getByTestId('quick-view-close')).toHaveFocus()
  await user.tab({ shift: true })
  await user.tab({ shift: true })
  group('Start here')
  await user.tab()
  await user.keyboard('{Enter}')
  expect(useUIStore.getState().showCommandPalette).toBe(true)
})

// Requirement: REQ-027 AC1. Global settings and Full screen shall dispatch, while Quit stays inert.
test('T-U-27D.6.04 dispatches only the permitted fixed actions', () => {
  mount()
  group('Keys you already know')
  fireEvent.click(row('Quit'))
  expect(useUIStore.getState().showSettings).toBe(false)
  expect(full).not.toHaveBeenCalled()
  fireEvent.click(row('Full screen'))
  expect(full).toHaveBeenCalledExactlyOnceWith()
  fireEvent.click(row('Global settings'))
  expect(useUIStore.getState().showSettings).toBe(true)
})

// Requirement: REQ-027 AC3. The triple row shall invoke only Zoom In with no nested key buttons.
test('T-U-27D.6.05 clicking the last key runs only Zoom In', async () => {
  mount()
  group('Moving around')
  const zoom = row('Zoom in, out, 100%')
  expect(within(zoom).queryByRole('button')).toBeNull()
  fireEvent.click(within(zoom).getByText('⌘0'))
  await waitFor(() => expect(canvas().getState().zoomLevel).toBe(1.1))
})

// Requirement: REQ-027 AC6. Enter on a still row shall leave the view and the work alone.
test('T-U-27D.6.06 reaches still rows by arrow and ignores Enter', async () => {
  const user = userEvent.setup()
  mount()
  await user.tab()
  await user.tab()
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
  expect(row('Move to the next window')).toHaveFocus()
  expect(card()).toBeVisible()
  expect(useUIStore.getState().showCommandPalette).toBe(false)
})

// Requirement: REQ-027 AC1. A row shall operate on the current selection without transferring it to help.
test('T-I-27D.6.01 zooms to the selected window without changing selection', () => {
  vi.stubGlobal('requestAnimationFrame', undefined)
  mount()
  const id = canvas().getState().addNode('file','editor',{ x: 100, y: 150 },{ width: 600, height: 400 })
  canvas().getState().focusNode(id)
  fireEvent.click(row('Zoom to focused window'))
  expect(canvas().getState().selection).toStrictEqual([id])
  expect(canvas().getState().zoomLevel).toBeGreaterThan(1)
  expect(card()).toBeVisible()
})

// Requirement: REQ-027 AC4. A command without a valid target shall have no effect.
test('T-I-27D.6.02 ignores Markdown without a document', () => {
  mount()
  group('Documents')
  const before = useAppStore.getState().workspaces
  fireEvent.click(row('Preview Markdown'))
  expect(useAppStore.getState().workspaces).toBe(before)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(card()).toBeVisible()
})

// Requirement: REQ-027 AC5. A refused command shall nudge the control strip.
test('T-I-27D.6.03 nudges a watching screen on refusal', () => {
  mount()
  watch()
  group('Creating')
  fireEvent.click(row('New terminal'))
  expect(useControlStore.getState().nudge?.count).toBe(1)
  expect(canvas().getState().nodes).toStrictEqual({})
})

// Requirement: REQ-022 AC5. The canvas shall keep keyboard navigation, activation, clearing and switching while help is open.
test('T-I-27D.1.04 permits canvas navigation outside help', () => {
  mount()
  const left = canvas().getState().addNode('a','editor',{ x: 0, y: 0 },{ width: 400, height: 240 })
  const right = canvas().getState().addNode('b','editor',{ x: 550, y: 0 },{ width: 400, height: 240 })
  canvas().setState({ selection: [left], selectionActive: false, suppressAutoFocus: true })
  fireEvent.keyDown(document.body, { key: 'ArrowRight', code: 'ArrowRight', metaKey: true })
  expect(canvas().getState().selection).toStrictEqual([right])
  fireEvent.keyDown(document.body, { key: 'Enter', code: 'Enter' })
  expect(canvas().getState().selectionActive).toBe(true)
  fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })
  expect(canvas().getState().selection).toStrictEqual([])
  expect(defaultSwitcherEnv.modalOpen()).toBe(false)
  expect(card()).toBeVisible()
})

// Requirement: REQ-012 AC1. Help shall use the common modifier order and omit disabled labels.
test('T-U-27B.2.07 Mac help orders Force Reload and hides disabled keys', () => {
  useSettingsStore.setState({ customShortcuts: { fitToContents: storedShortcut('') } })
  mount()
  group('Browser')
  expect(keys('Reload, hard reload the page')).toContain('⇧⌘R')
  group('Moving around')
  expect(labels()).not.toContain('Fit to contents')
})

// Requirement: REQ-012. Help shall show current window and tab keys.
test('T-U-006 shows tab and canvas keys under Windows and tabs', () => {
  mount()
  group('Windows and tabs')
  expect(keys('Back to the canvas')).toStrictEqual(['⌘Esc'])
  expect(keys('Next, previous tab')).toStrictEqual(['⇧⌘]','⇧⌘['])
})

// Requirement: REQ-025. Help shall describe entering the selected window.
test('T-U-015 shows the Enter gesture under Windows and tabs', () => {
  mount()
  group('Windows and tabs')
  expect(keys('Step into the selected window')).toStrictEqual(['Enter'])
})

// Requirement: REQ-022 AC4. Running Show this list from the list itself shall leave it open.
test('T-I-27D.6.04 Show this list keeps help open when clicked and activated by keyboard', async () => {
  const user = userEvent.setup()
  mount()
  group('Finding and viewing')
  await user.click(row('Show this list'))
  expect(card()).toHaveFocus()
  row('Show this list').focus()
  expect(row('Show this list')).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(card()).toHaveFocus()
})

// Requirement: REQ-024 AC2. Choosing a group shall preserve a position saved by another window.
test('T-U-27D.3.05 remembers a concurrent change of position from a second window', () => {
  mount()
  localStorage.setItem('cooperate.quickView', JSON.stringify({ group: 'browser', frame: { left: 48, top: 63 } }))
  group('Terminal')
  show(false)
  show()
  expect(card()).toHaveStyle({ left: '48px', top: '63px' })
  expect(screen.getByText('Terminal')).toHaveAttribute('aria-pressed','true')
})

// Requirement: REQ-027 AC2. Interactive rows shall use the surface hover fill, and gesture rows shall retain their default appearance.
test('T-U-27D.6.07 exposes the hover and focus fill only on commands', () => {
  mount()
  expect(row('Zoom to fit all windows')).toHaveClass('hover:bg-hover','focus-visible:bg-hover')
  expect(row('Pan the canvas')).not.toHaveClass('hover:bg-hover')
})
