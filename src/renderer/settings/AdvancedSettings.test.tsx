// @vitest-environment jsdom
// Test Plan: optimization-capture §4.4.1
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE, type CaptureOverview } from '../../shared/optimizationCapture'
import { useSettingsStore } from '../stores/settingsStore'
const app = vi.hoisted(() => ({ selectedWorkspaceId: null as string | null }))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => app } }))
vi.mock(import('../lib/fs/fileRouting'), () => ({ openFileAsPanel: vi.fn() }))
vi.mock('../canvas/worktree/territoryPolicy', () => ({ useTerritoryPolicy: () => ({ enabled: true }), chooseTerritory: vi.fn() }))
import { AdvancedSettings } from './AdvancedSettings'
import { SETTINGS_REGISTRY, searchSettings } from './registry'
import { t } from '../../shared/i18n'
import { BRAND } from '../../shared/brand'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { useUIStore } from '../stores/uiStore'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement, root: Root
beforeEach(() => {
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}), settingsLaunchGpu: vi.fn(async () => false), captureServer: vi.fn(async () => null) } })
  useSettingsStore.setState({ disableGpuRasterization: false, optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE })
  app.selectedWorkspaceId = null
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
test('phase17 T-I-051 compares GPU state to launch across section remounts and removes the note when restored', async () => {
  await act(async () => root.render(<AdvancedSettings />))
  expect(host.textContent).not.toContain('Restart CoOperate')
  act(() => useSettingsStore.getState().setSetting('disableGpuRasterization', true))
  expect(host.textContent).toContain('Restart CoOperate for this to take effect.')
  act(() => root.render(null))
  await act(async () => root.render(<AdvancedSettings />))
  expect(host.textContent).toContain('Restart CoOperate for this to take effect.')
  act(() => useSettingsStore.getState().setSetting('disableGpuRasterization', false))
  expect(host.textContent).not.toContain('Restart CoOperate')
})

test('phase17 T-I-051 shows the Advanced rows and the GPU description, with no Restart button', async () => {
  await act(async () => root.render(<AdvancedSettings />))
  const labels = [...host.querySelectorAll('.settings-row')].map(
    (row) => row.firstElementChild?.firstElementChild?.textContent,
  )
  expect(labels).toEqual([
    'Optimization capture',
    'Close panels when discarding a worktree',
    'Worktree territories',
    'Disable GPU text rendering',
    'Open settings.json',
  ])
  expect(host.textContent).toContain(
    'Turn on if letters sometimes go missing or look garbled. Text is then drawn by the processor ' +
      'instead of the graphics chip; terminals and the canvas still use the graphics chip. ' +
      'Takes effect after you restart CoOperate.',
  )
  act(() => useSettingsStore.getState().setSetting('disableGpuRasterization', true))
  expect(host.textContent).toContain('Restart CoOperate for this to take effect.')
  const buttons = [...host.querySelectorAll('button')].map((b) => b.textContent ?? '')
  expect(buttons.filter((text) => /restart/i.test(text))).toEqual([])
})

test.each([
  { case: 'a workspace open', workspaceId: 'ws-1' },
  { case: 'no workspace', workspaceId: null },
])('phase17 T-I-052 Open settings.json with $case', async ({ workspaceId }) => {
  app.selectedWorkspaceId = workspaceId
  const file = '/profile/settings.json'
  const showInFolder = vi.fn(async () => {})
  Object.assign(window.electronAPI, {
    settingsOpenInEditor: vi.fn(async () => file),
    shellShowInFolder: showInFolder,
  })
  const closeSettings = vi.fn()
  const previousClose = useUIStore.getState().closeSettings
  useUIStore.setState({ closeSettings })
  vi.mocked(openFileAsPanel).mockClear()
  try {
    await act(async () => root.render(<AdvancedSettings />))
    const buttons = [...host.querySelectorAll('button')]
    const open = buttons.find((b) => b.textContent === 'Open settings.json')!
    await act(async () => open.click())
    expect(closeSettings).toHaveBeenCalledExactlyOnceWith()
    if (workspaceId) {
      // This computer's own file, kept as it is in a remote workspace too (REQ-009 `thisComputer`).
      expect(openFileAsPanel).toHaveBeenCalledExactlyOnceWith('ws-1', file, undefined, undefined, undefined, { thisComputer: true })
      expect(showInFolder).not.toHaveBeenCalled()
    } else {
      expect(showInFolder).toHaveBeenCalledExactlyOnceWith(file)
      expect(openFileAsPanel).not.toHaveBeenCalled()
    }
  } finally {
    useUIStore.setState({ closeSettings: previousClose })
  }
})

test('phase17 T-I-051 explains worktrees under their sub-heading', async () => {
  await act(async () => root.render(<AdvancedSettings />))
  const headings = [...host.querySelectorAll('.settings-subheading')]
  expect(headings.map((heading) => heading.textContent)).toEqual(['Optimization capture', 'Worktrees', 'Display', 'Settings file'])
  expect(headings[1].nextElementSibling?.textContent).toBe(
    'A worktree is a separate copy of a git repo that the agent gives a coding agent, so its changes can be reviewed and then kept or thrown away.',
  )
})

test('DGAP-018 while a joined workspace is in front, the Settings file row says this computer’s file opens outside the app and the server’s here; locally it keeps its description', async () => {
  act(() => useSettingsStore.setState({ _served: { workspaceId: 'ws-1', serverId: 'srv-1', serverName: 'home-mac', values: {}, overrides: {}, reachable: true } }))
  try {
    await act(async () => root.render(<AdvancedSettings />))
    expect(host.textContent).toContain(
      "Open settings.json opens this computer's Global Settings outside CoOperate, in the editor this computer uses for JSON files. home-mac's settings.json opens here, below.",
    )
    expect(host.textContent).not.toContain('in an editor panel')
    expect(host.textContent).not.toContain('the app')
  } finally {
    act(() => useSettingsStore.setState({ _served: null }))
  }
  await act(async () => root.render(<AdvancedSettings />))
  expect(host.textContent).toContain('Edit Global Settings as JSON in an editor panel, or reveal the file with no workspace open.')
})


test('T-I-24.1.14 shows the capture rows first and only their available actions while paused', async () => {
  const capture = { ...DEFAULT_OPTIMIZATION_CAPTURE, folder: '/synthetic/journal', enabled: true }
  let view: CaptureOverview = { settings: capture, status: 'recording', notes: [], collected: null, lastCleanup: null }
  const captureGet = vi.fn(async () => view)
  Object.assign(window.electronAPI, { captureGet })
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-anchor^="optimization-capture-"]')]
  await act(async () => root.render(<AdvancedSettings />))
  expect(host.querySelector('.settings-subheading')?.textContent).toBe('Optimization capture')
  expect(rows().map(row => row.dataset.anchor)).toEqual(['optimization-capture-switch'])
  expect(rows()[0].textContent).toContain('Off by default.')
  try {
    vi.useFakeTimers()
    await act(async () => useSettingsStore.setState({ optimizationCapture: capture }))
    expect(rows().map(row => row.dataset.anchor?.replace('optimization-capture-', ''))).toEqual([
      'switch', 'status', 'collected', 'folder', 'keep-for', 'size-cap', 'clear',
    ])
    expect(rows()[1].querySelector('.connection-dot-connected')).not.toBeNull()
    expect(rows()[1].querySelector('[role="status"]')?.textContent).toBe('Recording')
    // The group intro, from the locale file, under the kept heading.
    expect(host.textContent).toContain(t('settings:advanced.capture.intro', { appName: BRAND.name }))
    // Last cleanup appears only after a first removal, between Size cap and Clear journal.
    expect(host.querySelector('[data-anchor="optimization-capture-last-cleanup"]')).toBeNull()
    view = { ...view, lastCleanup: { at: '2026-12-11T12:00:00.000Z', days: 3, bytes: 4000 } }
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(rows().map(row => row.dataset.anchor?.replace('optimization-capture-', '')).slice(-2)).toEqual(['last-cleanup', 'clear'])
    view = { ...view, status: 'paused' }
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    const status = rows()[1].querySelector('[role="status"]')!
    expect(status.textContent).toBe('Paused: folder not available')
    expect(status.classList.contains('text-secondary')).toBe(true)
    expect(status.querySelector('.connection-dot-waiting')).not.toBeNull()
    expect(host.querySelector('.settings-capture-paused')).not.toBeNull()
    expect(host.querySelector('.settings-capture-paused')?.textContent).toBe(
      'Capture is paused: the journal folder is not available. The drive may be unmounted or the folder moved. Nothing is written anywhere else. Capture resumes when the folder is back, and the journal records the gap.')
    expect(host.querySelector('[role="banner"]')).toBeNull()
    expect(host.querySelector('.settings-subheading')?.textContent).toBe('Optimization capture')
    expect(host.textContent).not.toContain('For developers improving')
    const [change, reveal] = [...rows()[3].querySelectorAll('button')]
    expect(change.disabled).toBe(false)
    expect(reveal.disabled).toBe(true)
    expect(rows().at(-1)?.querySelector('button')?.disabled).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})


test('T-I-24.1.14 names optimization capture first in the Advanced intro, gives every capture row its own registry entry, and search finds the group', () => {
  expect(t('settings:intros.advanced')).toMatch(/^Additional controls for optimization capture,/)
  const rows = ['switch', 'status', 'collected', 'folder', 'keep-for', 'size-cap', 'last-cleanup', 'clear']
  for (const prefix of ['optimization-capture-', 'optimization-capture-server-']) {
    for (const row of rows) {
      const entries = SETTINGS_REGISTRY.filter(entry => entry.anchor === prefix + row)
      expect(entries, prefix + row).toHaveLength(1)
      expect(entries[0]).toMatchObject({ screen: 'global', section: 'advanced' })
    }
  }
  for (const word of ['optimization', 'capture', 'journal', 'flag']) {
    expect(searchSettings(word, t).map(entry => entry.anchor), word).toContain('optimization-capture-switch')
  }
  expect(searchSettings('optimization', t).every(entry => entry.section === 'advanced')).toBe(true)
})
