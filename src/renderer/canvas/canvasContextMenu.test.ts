// Canvas context menu — creation, selection, and arrangement groups.
// Test Plan: hotkey-review §4.2.3, §4.6.2
// NO-TRACE: Unit coverage for the canvas menu ordering exercised by T-E-016.
import { storedShortcut } from "../../shared/types"
import { useSettingsStore } from "../stores/settingsStore"
import { expect, test, vi } from 'vitest'
import { createCanvasStore } from '../stores/canvasStore'
import type { NativeContextMenuItem as Item } from '../../shared/electron-api'
import { t } from '../../shared/i18n'
import { canvasMenuItems } from './canvasContextMenu'
import { label, saveName } from './sectionCommands'

vi.mock(import('../lib/workspace/workspaceControl'), () => ({ watchingWorkspace: () => false, thisWindowWorkspaceId: () => undefined }))
vi.mock(import('./smartArrange'), () => ({ relatedEdges: () => [] }))
vi.mock(import('./windowTitles'), () => ({ windowTitle: () => '' }))

const panels = [{ id: 'new-terminal' }, { id: 'new-editor' }]
const tools = [
  { label: 'board', submenu: [{ id: 'tool:board:new' }, { id: 'tool:board:open' }, { id: 'tool:board:manage' }] },
  { label: 'map', submenu: [{ id: 'tool:map:new' }, { id: 'tool:map:open' }] },
  { label: 'extension', submenu: [{ id: 'extension:notes:new:board', label: 'New Board…' }] },
]
const apps = t('canvas:contextMenu.appsAndExtensions')
const creation = ['new-terminal', 'new-editor', 'tool:board:new', 'tool:map:new']
const order = (items: Item[]) => items.map(item => item.id ?? item.type ?? item.label)
function scene() {
  const store = createCanvasStore()
  const ids = [0, 500, 1000].map(x => store.getState().addNode(String(x), 'editor', { x, y: 0 }, { width: 300, height: 200 }, true))
  store.setState({ selection: ids.slice(0, 2), selectionActive: false })
  const menu = (only = false) => canvasMenuItems(store.getState(), only, null, panels, tools)
  return { store, ids, menu }
}

test('keeps selection commands together and creation off the selected window', () => {
  const { menu } = scene()
  expect(order(menu(true))).toStrictEqual(['create-section', label('arrange'), 'separator', 'zoom-selection'])
  expect(order(menu())).toStrictEqual([
    'create-section', label('arrange'), 'zoom-selection', 'separator', 'zoom-to-fit',
    'separator', ...creation, 'separator', apps,
  ])
  expect(order(menu().at(-1)!.submenu!)).toStrictEqual(['board', 'map', 'separator', 'extension'])
})

test('leads with creation on open canvas and omits empty groups', () => {
  const { store, ids, menu } = scene()
  store.setState({ selection: [] })
  expect(order(menu())).toStrictEqual([...creation, 'separator', apps, 'separator', label('arrange'), 'zoom-to-fit'])
  expect(order(canvasMenuItems(store.getState(), false, null, [], []))).toStrictEqual([label('arrange'), 'zoom-to-fit'])
  store.setState({ selection: [ids[0]] })
  expect(order(menu())).toStrictEqual([
    ...creation, 'separator', apps, 'separator', 'create-section', 'zoom-selection',
    'separator', label('arrange'), 'zoom-to-fit',
  ])
})

test('keeps open, manage, and extension commands under Apps & Extensions', () => {
  const { menu } = scene()

  expect(menu().find(item => item.label === apps)?.submenu).toStrictEqual([
    { label: 'board', submenu: [{ id: 'tool:board:open' }, { id: 'tool:board:manage' }] },
    { label: 'map', submenu: [{ id: 'tool:map:open' }] },
    { type: 'separator' },
    tools[2],
  ])
})

test('keeps section actions and whole-canvas arrangement off the group menu', () => {
  const { store, ids, menu } = scene()
  store.setState({ sectionPrompt: { ids: ids.slice(0, 2) } })
  expect(saveName(store, 'Work')).toBe(true)
  expect(order(menu(true))).toStrictEqual([label('arrange'), 'separator', 'zoom-selection'])
  expect(order(menu())).toContain('fit-section')
  store.setState({ selection: [ids[0], ids[2]] })
  expect(menu(true)[0].submenu).toContainEqual({ label: label('mixed'), enabled: false })
  store.setState({ selection: ids })
  expect(order(menu(true))).toStrictEqual(['zoom-selection'])
  expect(order(menu())).toContain(label('entire'))
})

test('explains when a pin leaves too few movable windows without disabling selection zoom', () => {
  const { store, ids, menu } = scene()
  store.getState().togglePin(ids[0])
  const items = menu(true)
  const arrange = items.find(item => item.label === label('arrange'))!
  expect(arrange.submenu).toContainEqual({ label: label('few'), enabled: false })
  expect(arrange.submenu!.filter(item => item.id).every(item => item.enabled === false)).toBe(true)
  expect(items.at(-1)).toStrictEqual({ id: 'zoom-selection', label: label('zoomSelection') })
})

// Requirement: REQ-013 AC1. Canvas commands shall show their platform accelerators.
test.each(['darwin', 'linux'] as const)('T-U-27B.3.01 exposes creation, fit and zoom keys on %s', platform => {
  vi.stubGlobal('location', { search: '?platform=' + platform })
  try {
    const { store, ids } = scene()
    store.setState({ sectionPrompt: { ids: ids.slice(0, 2) } })
    expect(saveName(store, 'Work')).toBe(true)
    const create = ['terminal', 'editor', 'browser', 'cateAgent', 'canvas'].map(type => ({ id: 'new-' + type }))
    const menu = canvasMenuItems(store.getState(), false, null, create, [])
    const keys = Object.fromEntries(menu.map(item => [item.id, item.accelerator]))
    expect(keys).toMatchObject({
      'new-terminal': 'CmdOrCtrl+T', 'new-editor': 'CmdOrCtrl+Shift+E', 'new-browser': 'CmdOrCtrl+Shift+B',
      'new-cateAgent': 'CmdOrCtrl+Shift+A', 'new-canvas': 'CmdOrCtrl+Shift+N', 'zoom-to-fit': 'CmdOrCtrl+1',
      'fit-section': platform === 'darwin' ? 'CmdOrCtrl+Shift+G' : 'Ctrl+Shift+G',
    })
  } finally { vi.unstubAllGlobals() }
})

// Requirement: REQ-013 AC6. The menu shall follow rebindings and remove cleared keys.
test('T-U-27B.3.02 reads the current terminal key every time the menu opens', () => {
  const { menu } = scene()
  const key = () => menu().find(item => item.id === 'new-terminal')?.accelerator
  const previous = useSettingsStore.getState().customShortcuts
  try {
    useSettingsStore.setState({ customShortcuts: { newTerminal: storedShortcut('j', { command: true }) } })
    expect(key()).toBe('CmdOrCtrl+J')
    useSettingsStore.setState({ customShortcuts: { newTerminal: storedShortcut('') } })
    expect(key()).toBeUndefined()
  } finally { useSettingsStore.setState({ customShortcuts: previous }) }
})

// Requirement: REQ-030: The empty canvas context menu shall retain board and map creation and opening.
test('T-U-27D.9.02 keeps New and Open for boards and maps on an empty canvas', () => {
  const menu = canvasMenuItems(createCanvasStore().getState(), false, null, panels, tools)
  expect(order(menu)).toContain('tool:board:new')
  expect(order(menu)).toContain('tool:map:new')
  const entries = menu.find(item => item.label === apps)!.submenu!.flatMap(item => item.submenu ?? [])
  expect(order(entries)).toContain('tool:board:open')
  expect(order(entries)).toContain('tool:map:open')
})
