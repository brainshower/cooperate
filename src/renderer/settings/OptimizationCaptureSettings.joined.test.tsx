// Test Plan: optimization-capture §4.6.2
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE, type CaptureOverview } from '../../shared/optimizationCapture'
import type { ServedSettingsView } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
import { OptimizationCaptureSettings } from './OptimizationCaptureSettings'
import { BRAND } from '../../shared/brand'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const server: ServedSettingsView = {
  workspaceId: 'synthetic-workspace', serverId: 'synthetic-server', serverName: 'Test Server',
  values: {}, overrides: {}, reachable: true,
}
const view: CaptureOverview = {
  settings: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '~/Synthetic journal' },
  status: 'paused', notes: [], collected: null, lastCleanup: null,
}

const captureServer = vi.fn()
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  captureServer.mockReset().mockResolvedValue(view)
  vi.stubGlobal('electronAPI', { captureGet: vi.fn().mockResolvedValue(null), captureServer })
  useSettingsStore.setState({ _served: server, optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSettingsStore.setState({ _served: null })
  vi.unstubAllGlobals()
})

test('T-I-24.1.20 shows a paused server notice and keeps its last settings read-only when unreachable', async () => {
  await act(async () => root.render(<OptimizationCaptureSettings />))
  expect(host.textContent).toContain('Capture on Test Server is paused')
  expect(host.textContent).not.toContain('For developers improving')
  const row = (name: string) => host.querySelector<HTMLElement>('[data-anchor="optimization-capture-server-' + name + '"]')!
  expect(row('status').querySelector('[role="status"]')).toHaveProperty('classList', expect.objectContaining({ value: expect.stringContaining('text-secondary') }))
  expect(row('status').querySelector('.connection-dot-waiting')).not.toBeNull()
  expect(row('folder').querySelector('button')?.disabled).toBe(false)
  expect(row('clear').querySelector('button')?.disabled).toBe(true)

  await act(async () => useSettingsStore.setState({ _served: { ...server, reachable: false } }))
  expect(row('folder').textContent).toContain('~/Synthetic journal')
  for (const key of ['switch', 'status', 'collected', 'folder', 'keep-for', 'size-cap', 'clear']) {
    expect(row(key).textContent).toContain("Can't reach Test Server now")
    expect(row(key).querySelector('fieldset:disabled')).not.toBeNull()
  }
})

test('T-I-24.1.20 shows this computer’s settings for a server without capture support', async () => {
  captureServer.mockResolvedValue(null)
  await act(async () => root.render(<OptimizationCaptureSettings />))
  expect(host.querySelector('[data-anchor="optimization-capture-server-switch"]')).toBeNull()
  expect(host.querySelector('[data-anchor="optimization-capture-switch"]')).not.toBeNull()
})

test('T-I-24.1.20 displays the server’s folder notes and reports files its Clear could not delete', async () => {
  const recording: CaptureOverview = {
    ...view, status: 'recording', notes: [{ kind: 'in-workspace', workspace: 'Synthetic workspace' }],
  }
  captureServer.mockImplementation(async (_id: string, method: string) =>
    method === 'clear' ? { notDeleted: { count: 4, names: ['runs/one', 'runs/two', 'runs/three', 'runs/four'] } } : recording,
  )
  await act(async () => root.render(<OptimizationCaptureSettings />))
  expect(host.textContent).toContain('inside the workspace Synthetic workspace')
  const clearRow = host.querySelector<HTMLElement>('[data-anchor="optimization-capture-server-clear"]')!
  act(() => clearRow.querySelector('button')!.click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Test Server')
  const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Clear journal')!
  await act(async () => confirm.click())
  expect(clearRow.textContent).toContain("4 files couldn't be deleted: runs/one, runs/two, runs/three, and 1 more")
  expect(clearRow.textContent).not.toContain('runs/four')
})

test('T-I-24.1.20 shows the folder error only when the server refuses the folder, and a not-saved line on the row whose change failed', async () => {
  const recording: CaptureOverview = { ...view, status: 'recording' }
  let answer: unknown = { ok: false, code: 'unwritable' }
  captureServer.mockImplementation(async (_id: string, method: string) => {
    if (method !== 'set') return recording
    if (answer instanceof Error) throw answer
    return answer
  })
  await act(async () => root.render(<OptimizationCaptureSettings />))
  const row = (name: string) => host.querySelector<HTMLElement>('[data-anchor="optimization-capture-server-' + name + '"]')!
  const folderRefused = "Test Server can't write to that folder. Choose another."
  const notSaved = "Couldn't save this on Test Server. Nothing was changed."

  // A refused folder: the folder's own error, the field stays open.
  act(() => [...row('folder').querySelectorAll('button')].find(button => button.textContent === 'Change…')!.click())
  const useFolder = () => [...row('folder').querySelectorAll('button')].find(button => button.textContent === 'Use this folder')!
  await act(async () => useFolder().click())
  expect(row('folder').textContent).toContain(folderRefused)
  expect(row('folder').querySelector('input')?.getAttribute('aria-invalid')).toBe('true')

  // The server can't be asked: not a folder problem.
  answer = new Error('synthetic connection lost')
  await act(async () => useFolder().click())
  expect(row('folder').textContent).not.toContain(folderRefused)
  expect(row('folder').textContent).toContain(notSaved)
  act(() => [...row('folder').querySelectorAll('button')].find(button => button.textContent === 'Cancel')!.click())

  // A keep-for change the server refuses: the line is on that row, never the folder's error.
  answer = { ok: false, code: 'refused' }
  const keepFor = row('keep-for').querySelector('select')!
  await act(async () => {
    keepFor.value = '7'
    keepFor.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(row('keep-for').textContent).toContain(notSaved)
  expect(row('folder').textContent).not.toContain(folderRefused)
  expect(row('folder').textContent).not.toContain(notSaved)

  // The switch: the same, on the switch row; a later success clears the line.
  await act(async () => row('switch').querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(row('switch').textContent).toContain(notSaved)
  expect(row('keep-for').textContent).not.toContain(notSaved)
  answer = { ok: true }
  const sizeCap = row('size-cap').querySelector('select')!
  await act(async () => {
    sizeCap.value = sizeCap.options[0].value
    sizeCap.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(host.textContent).not.toContain(notSaved)
  expect(host.textContent).not.toContain(folderRefused)
})

test('T-I-24.1.20 shows the joined intro, one On mark on each server row and the statistics, and this computer\'s row with none', async () => {
  const recording: CaptureOverview = {
    ...view, status: 'recording', lastCleanup: { at: '2026-12-11T12:00:00.000Z', days: 1, bytes: 10 },
    collected: { at: new Date().toISOString(), days: [{ day: new Date().toLocaleDateString('sv-SE'), bytes: 10, events: 3 }], bytes: 10, events: 3,
      sessions: 0, workspaces: 0, flags: 0, lastFlagTs: null, toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, appCrashes: 0, panelCrashes: 0 },
  }
  captureServer.mockResolvedValue(recording)
  await act(async () => root.render(<OptimizationCaptureSettings />))
  expect(host.textContent).toContain('Test Server keeps its own journal of the agents and work that run there')
  expect(host.textContent).not.toContain('Records what happens while you use')
  const serverRows = [...host.querySelectorAll<HTMLElement>('[data-anchor^="optimization-capture-server-"]')]
  expect(serverRows.map(row => row.dataset.anchor!.replace('optimization-capture-server-', ''))).toStrictEqual([
    'switch', 'status', 'collected', 'folder', 'keep-for', 'size-cap', 'last-cleanup', 'clear',
  ])
  for (const row of serverRows) {
    const marks = row.querySelectorAll('[data-side-mark="server"]')
    expect(marks, row.dataset.anchor).toHaveLength(1)
    expect(marks[0].textContent).toBe('On Test Server')
  }
  const local = host.querySelector<HTMLElement>('[data-anchor="optimization-capture-switch"]')!
  expect(local.textContent).toContain('Optimization capture on this computer')
  expect(local.textContent).toContain("Record this computer's panels and app into a folder here.")
  expect(local.querySelector('[data-side-mark]')).toBeNull()
  // This computer's rows show only while its capture is on.
  expect(host.querySelector('[data-anchor="optimization-capture-status"]')).toBeNull()
  // No reveal button for a folder on the server.
  const folderButtons = [...host.querySelector('[data-anchor="optimization-capture-server-folder"]')!.querySelectorAll('button')].map(button => button.textContent)
  expect(folderButtons).toStrictEqual(['Change…'])
})

test('T-I-24.1.20 first enable opens the folder field with the server\'s default path and no picker; Escape closes only the field; refused keeps it open; accepted turns the switch on', async () => {
  const off: CaptureOverview = { ...view, status: 'off', settings: { ...DEFAULT_OPTIMIZATION_CAPTURE } }
  let current = off
  const check = Promise.withResolvers<{ ok: boolean; code?: string }>()
  const capturePick = vi.fn()
  Object.assign(window.electronAPI, { capturePick })
  captureServer.mockImplementation(async (_id: string, method: string) => method === 'set' ? check.promise : current)
  await act(async () => root.render(<OptimizationCaptureSettings />))
  const row = (name: string) => host.querySelector<HTMLElement>('[data-anchor="optimization-capture-server-' + name + '"]')!
  const serverSwitch = () => row('switch').querySelector<HTMLButtonElement>('[role="switch"]')!
  act(() => serverSwitch().click())
  const input = () => row('folder').querySelector<HTMLInputElement>('input')
  expect(input()?.value).toBe('~/' + BRAND.name + ' Harness Journal')
  expect(document.activeElement).toBe(input())
  expect(capturePick).not.toHaveBeenCalled()
  expect(captureServer).not.toHaveBeenCalledWith('synthetic-workspace', 'set', expect.anything())

  // Escape closes the field only: Settings would see it handled.
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  const outside = vi.fn()
  document.addEventListener('keydown', outside)
  act(() => { input()!.dispatchEvent(escape) })
  document.removeEventListener('keydown', outside)
  expect(escape.defaultPrevented).toBe(true)
  expect(outside).not.toHaveBeenCalled()
  expect(host.querySelector('[data-anchor="optimization-capture-server-folder"]')).toBeNull()
  expect(serverSwitch().getAttribute('aria-checked')).toBe('false')

  // Enter uses the path; while the server checks, the field and its buttons are disabled.
  act(() => serverSwitch().click())
  act(() => { input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(captureServer).toHaveBeenCalledWith('synthetic-workspace', 'set', [{ folder: '~/' + BRAND.name + ' Harness Journal', enabled: true }])
  expect(input()!.disabled).toBe(true)
  expect([...row('folder').querySelectorAll('button')].every(button => button.disabled)).toBe(true)
  await act(async () => check.resolve({ ok: false, code: 'unwritable' }))
  expect(input()).not.toBeNull()
  expect(input()!.getAttribute('aria-invalid')).toBe('true')
  expect(row('folder').textContent).toContain("Test Server can't write to that folder. Choose another.")
  expect(serverSwitch().getAttribute('aria-checked')).toBe('false')

  // Accepted: the field closes, the switch is on, and the path shows with ~ kept.
  current = { ...view, status: 'recording', settings: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '~/Synthetic journal' } }
  captureServer.mockImplementation(async (_id: string, method: string) => method === 'set' ? { ok: true } : current)
  await act(async () => [...row('folder').querySelectorAll('button')].find(button => button.textContent === 'Use this folder')!.click())
  expect(input()).toBeNull()
  expect(serverSwitch().getAttribute('aria-checked')).toBe('true')
  expect(row('folder').textContent).toContain('~/Synthetic journal')
})

test('T-I-24.1.20 the server\'s own window shows its capture rows with no On marks', async () => {
  useSettingsStore.setState({ _served: null, optimizationCapture: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '/synthetic/journal' } })
  Object.assign(window.electronAPI, { captureGet: vi.fn().mockResolvedValue({ ...view, status: 'recording', settings: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '/synthetic/journal' } }) })
  await act(async () => root.render(<OptimizationCaptureSettings />))
  expect(host.querySelector('[data-anchor="optimization-capture-status"]')).not.toBeNull()
  expect(host.querySelector('[data-side-mark]')).toBeNull()
  expect(host.querySelector('[data-anchor^="optimization-capture-server-"]')).toBeNull()
  expect(captureServer).not.toHaveBeenCalled()
})
