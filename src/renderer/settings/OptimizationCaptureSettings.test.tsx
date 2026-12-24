// Test Plan: optimization-capture §4.1.2, optimization-capture §4.1.3, optimization-capture §4.1.13, optimization-capture §4.4.3
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE, type CaptureOverview } from '../../shared/optimizationCapture'
import { useSettingsStore } from '../stores/settingsStore'
import { OptimizationCaptureSettings } from './OptimizationCaptureSettings'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const off: CaptureOverview = {
  settings: DEFAULT_OPTIMIZATION_CAPTURE, status: 'off', notes: [], collected: null, lastCleanup: null,
}
const recording: CaptureOverview = {
  ...off, settings: { ...off.settings, enabled: true, folder: '/synthetic/journal' }, status: 'recording',
}
const api = {
  captureGet: vi.fn(),
  capturePick: vi.fn(),
  captureReveal: vi.fn(),
}
let host: HTMLDivElement
let root: Root
const row = (name: string) => host.querySelector<HTMLElement>('[data-anchor="optimization-capture-' + name + '"]')!
const captureSwitch = () => row('switch').querySelector<HTMLButtonElement>('[role="switch"]')!

beforeEach(() => {
  api.captureGet.mockReset().mockResolvedValue(off)
  api.capturePick.mockReset()
  api.captureReveal.mockReset()
  vi.stubGlobal('electronAPI', api)
  useSettingsStore.setState({ optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE, _served: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSettingsStore.setState({ optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE })
  vi.unstubAllGlobals()
})

test('T-I-24.1.02 keeps capture off until the picker succeeds and reports errors on the relevant row', async () => {
  const accept = Promise.withResolvers<'selected'>()
  api.capturePick.mockResolvedValueOnce('cancelled').mockResolvedValueOnce('unwritable').mockReturnValueOnce(accept.promise)
  await act(async () => root.render(<OptimizationCaptureSettings />))
  await act(async () => captureSwitch().click())
  expect(captureSwitch().getAttribute('aria-checked')).toBe('false')
  expect(row('switch').querySelector('[role="alert"]')).toBeNull()
  await act(async () => captureSwitch().click())
  expect(captureSwitch().getAttribute('aria-checked')).toBe('false')
  expect(row('switch').querySelector('[role="alert"]')?.textContent).toContain("can't write to that folder")
  act(() => captureSwitch().click())
  expect(captureSwitch().getAttribute('aria-checked')).toBe('false')
  expect(captureSwitch().disabled).toBe(true)
  expect(row('switch').querySelector('[role="alert"]')).toBeNull()
  api.captureGet.mockResolvedValue(recording)
  await act(async () => accept.resolve('selected'))
  expect(captureSwitch().getAttribute('aria-checked')).toBe('true')
  expect(row('folder').textContent).toContain('/synthetic/journal')

  const [change, reveal] = [...row('folder').querySelectorAll('button')]
  api.capturePick.mockResolvedValueOnce('unwritable')
  await act(async () => change.click())
  expect(row('folder').querySelector('[role="alert"]')?.textContent).toContain("can't write to that folder")
  expect(row('switch').querySelector('[role="alert"]')).toBeNull()
  expect(row('folder').textContent).toContain('/synthetic/journal')
  api.captureGet.mockResolvedValue({ ...recording, settings: { ...recording.settings, folder: '/synthetic/next' } })
  api.capturePick.mockResolvedValueOnce('selected')
  await act(async () => change.click())
  expect(row('folder').textContent).toContain('/synthetic/next')
  expect(row('folder').querySelector('[role="alert"]')).toBeNull()
  act(() => reveal.click())
  expect(api.captureReveal).toHaveBeenCalledExactlyOnceWith()
})

test('T-I-24.1.22 renders server-independent folder notes in order with their tones', async () => {
  api.captureGet.mockResolvedValue({
    ...recording,
    notes: [
      { kind: 'in-workspace', workspace: 'Fixture workspace' },
      { kind: 'git-remote' },
      { kind: 'cloud-sync', provider: 'Dropbox' },
    ],
  })
  useSettingsStore.setState({ optimizationCapture: recording.settings })
  await act(async () => root.render(<OptimizationCaptureSettings />))
  const notes = [...row('folder').querySelectorAll('.settings-capture-folder-note')]
  expect(notes).toHaveLength(3)
  expect(notes[0].textContent).toContain('Fixture workspace')
  expect(notes[1].textContent).toContain('remote')
  expect(notes[2].textContent).toContain('Dropbox')
  expect(notes.map(note => [...note.classList].find(token => /^settings-notice-(warning|info)$/.test(token)))).toStrictEqual([
    'settings-notice-warning', 'settings-notice-info', 'settings-notice-warning',
  ])
  api.captureGet.mockResolvedValue(recording)
  await act(async () => useSettingsStore.setState({ optimizationCapture: { ...recording.settings, retentionDays: 7 } }))
  expect(row('folder').querySelector('.settings-capture-folder-note')).toBeNull()
})

test('T-I-24.1.23 keeps retention choices and fresh cleanup figures scoped to the open journal', async () => {
  const settings = { ...recording.settings, retentionDays: 45, sizeCapBytes: 3_000_000_000 }
  const save = vi.fn().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { settingsSet: save })
  useSettingsStore.setState({ optimizationCapture: settings })
  api.captureGet.mockResolvedValue({ ...recording, settings })
  await act(async () => root.render(<OptimizationCaptureSettings />))
  const choices = (name: string) => row(name).querySelector('select')!
  const values = (name: string) => [...choices(name).options].map(option => option.value)
  expect(row('last-cleanup')).toBeNull()
  expect(values('keep-for')).toStrictEqual(['45', '7', '14', '30', '60', '90'])
  expect(values('size-cap')).toStrictEqual(['3000000000', '1000000000', '2000000000', '5000000000', '10000000000', '20000000000'])
  expect(choices('keep-for').value).toBe('45')
  expect(choices('size-cap').value).toBe('3000000000')

  api.captureGet.mockResolvedValue({ ...recording, settings: { ...settings, retentionDays: 30 },
    lastCleanup: { at: '2026-12-11T12:00:00.000Z', days: 2, bytes: 2000 } })
  await act(async () => {
    choices('keep-for').value = '30'
    choices('keep-for').dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(save).toHaveBeenCalledWith('optimizationCapture', { ...settings, retentionDays: 30 })
  expect(values('keep-for')).toStrictEqual(['7', '14', '30', '60', '90'])
  const lines = row('last-cleanup').querySelector('.settings-row-control > div')!.children
  expect(lines).toHaveLength(2)
  expect(lines[0].textContent).toContain('2026')
  expect(lines[1].textContent).toMatch(/2 days.*2 kB/)
})

test('T-I-24.1.16 asks before Clear, clears nothing until confirmed, then shows Nothing yet, and reports files it could not delete', async () => {
  const today = new Date().toLocaleDateString('sv-SE')
  const collected = {
    at: new Date().toISOString(), days: [{ day: today, bytes: 1_500_000, events: 40 }], bytes: 1_500_000, events: 40,
    sessions: 1, workspaces: 1, flags: 1, lastFlagTs: null, toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, appCrashes: 0, panelCrashes: 0,
  }
  const full: CaptureOverview = { ...recording, collected, lastCleanup: { at: '2026-12-11T12:00:00.000Z', days: 2, bytes: 2000 } }
  const cleared: CaptureOverview = { ...recording, collected: null, lastCleanup: null }
  const captureClear = vi.fn()
  Object.assign(api, { captureClear })
  useSettingsStore.setState({ optimizationCapture: recording.settings })
  api.captureGet.mockResolvedValue(full)
  try {
    await act(async () => root.render(<OptimizationCaptureSettings />))
    const button = row('clear').querySelector('button')!
    expect(button.textContent).toBe('Clear journal…')
    expect(button.className).not.toMatch(/danger/)
    const dialog = () => document.querySelector<HTMLElement>('[data-confirm-dialog]')
    const open = () => act(() => button.click())

    // Cancel has the focus, Escape cancels, and nothing is cleared.
    open()
    expect(dialog()?.textContent).toContain('Clear the journal?')
    expect(dialog()?.textContent).toContain('This will clear 1.5 MB of journal data')
    expect(dialog()?.textContent).toContain('Capture stays on')
    expect(document.activeElement?.textContent).toBe('Cancel')
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(dialog()).toBeNull()
    open()
    act(() => (document.activeElement as HTMLButtonElement).click())
    expect(dialog()).toBeNull()
    expect(captureClear).not.toHaveBeenCalled()
    expect(row('last-cleanup')).not.toBeNull()

    // A partial Clear: at most three names, then "and N more".
    captureClear.mockResolvedValueOnce(['runs/a.jsonl', 'runs/b.jsonl', 'flags/c.md', 'archive/d', 'details/e.json'])
    api.captureGet.mockResolvedValue(cleared)
    open()
    const confirm = () => [...dialog()!.querySelectorAll('button')].find(item => item.textContent === 'Clear journal')!
    await act(async () => confirm().click())
    expect(captureClear).toHaveBeenCalledExactlyOnceWith()
    expect(row('clear').querySelector('[role="alert"]')?.textContent)
      .toBe("5 files couldn't be deleted: runs/a.jsonl, runs/b.jsonl, flags/c.md, and 2 more")
    expect(row('collected').textContent).toContain('Nothing yet')
    expect(row('collected').querySelector('button')).toBeNull()
    expect(row('last-cleanup')).toBeNull()

    // The next Clear removes the line.
    captureClear.mockResolvedValueOnce([])
    open()
    expect(row('clear').querySelector('[role="alert"]')).toBeNull()
    await act(async () => confirm().click())
    expect(captureClear).toHaveBeenCalledTimes(2)
    expect(row('clear').querySelector('[role="alert"]')).toBeNull()
  } finally {
    delete (api as Partial<typeof api & { captureClear: unknown }>).captureClear
  }
})
