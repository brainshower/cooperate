import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { useTerminalCwd } from './terminalCwd'
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { getEntry: () => ({ ptyId: 'pty-1' }) } }))
let root: ReturnType<typeof createRoot> | undefined
let host: HTMLDivElement
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { act(() => root?.unmount()); host?.remove(); vi.useRealTimers() })
test('T-U-036 / T-I-056: debounces output-settled cwd reads, refreshes on focus and retains the folder on failure', async () => {
  vi.useFakeTimers()
  let output: (id: string, data: string) => void = () => {}
  const lookup = vi.fn().mockResolvedValue('/fixture/local-account/Projects')
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { terminalGetCwd: lookup, onTerminalData: (cb: typeof output) => { output = cb; return vi.fn() } } })
  function View({ focused }: { focused: boolean }) { return <span>{useTerminalCwd('panel-1', focused, 0, 0)}</span> }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root!.render(<View focused={false} />) })
  expect(host.textContent).toBe('/fixture/local-account/Projects')
  lookup.mockResolvedValue('/fixture/local-account/Downloads')
  await act(async () => { output('other', ''); output('pty-1', 'a'); output('pty-1', 'b'); vi.advanceTimersByTime(249) })
  expect(lookup).toHaveBeenCalledTimes(1)
  await act(async () => { vi.advanceTimersByTime(1) })
  expect(host.textContent).toBe('/fixture/local-account/Downloads')
  lookup.mockRejectedValue(new Error('unavailable'))
  await act(async () => { root!.render(<View focused />) })
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(host.textContent).toBe('/fixture/local-account/Downloads')
})
test('T-U-036 stale canvas-focus lookup cannot overwrite newer output-settled cwd', async () => {
  vi.useFakeTimers()
  let output: (id: string, data: string) => void = () => {}
  let finishFocus: (value: string) => void = () => {}
  const lookup = vi.fn().mockResolvedValue('/initial')
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { terminalGetCwd: lookup, onTerminalData: (cb: typeof output) => { output = cb; return vi.fn() } } })
  function View({ focused }: { focused: boolean }) { return <span>{useTerminalCwd('panel-1', focused, 0, 0)}</span> }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root!.render(<View focused={false} />) })
  lookup.mockReturnValueOnce(new Promise<string>(resolve => { finishFocus = resolve }))
  await act(async () => { root!.render(<View focused />) })
  lookup.mockResolvedValue('/newer')
  await act(async () => { output('pty-1', 'cd output'); vi.advanceTimersByTime(250) })
  expect(host.textContent).toBe('/newer')
  await act(async () => { finishFocus('/stale') })
  expect(host.textContent).toBe('/newer')
})
