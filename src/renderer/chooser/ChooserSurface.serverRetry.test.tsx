// The open chooser asks again for the servers whose list didn't load — Phase 23.4 (Remote Works Like Local REQ-022 AC8)
// Test Plan: remote-works-like-local §4.5.2
// Main's answer (how many servers have no list, and when to ask again) is stood in for; which
// servers main asks again is T-U-23.4.43, and a server started while the chooser is open is T-E-23.4.40.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { ChooserSurface } = await import('./ChooserSurface')

let roots: Root[] = []
/** The chooser shown mid-session; `unmount` closes it. */
async function render(): Promise<{ unmount(): void }> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => { root.render(<ChooserSurface mode="mid-session" />) })
  return { unmount: () => act(() => root.unmount()) }
}
function cleanup(): void {
  for (const root of roots) act(() => root.unmount())
  roots = []
  document.body.innerHTML = ''
}

let refresh: ReturnType<typeof vi.fn>
let answers: Array<{ unloaded: number; retryMs: number } | Error>

/** Lets the chooser's pending promises settle without moving the clock. */
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  answers = []
  refresh = vi.fn(async () => {
    const next = answers.shift() ?? { unloaded: 0, retryMs: 15_000 }
    if (next instanceof Error) throw next
    return next
  })
  Object.assign(window, {
    electronAPI: {
      ...(window as unknown as { electronAPI?: object }).electronAPI,
      chooserData: vi.fn(async () => ({ history: [], sessions: [], servers: [], open: [] })),
      onChooserServerList: vi.fn(() => () => {}),
      chooserRefreshServers: refresh,
    },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('T-I-23.4.35 the open chooser asks again for the servers whose list didn\'t load', () => {
  it('a server with no list is asked again after the wait main names, only those; once every list loads it stops asking', async () => {
    answers = [{ unloaded: 1, retryMs: 15_000 }, { unloaded: 1, retryMs: 15_000 }, { unloaded: 0, retryMs: 15_000 }]
    await render()
    await settle()
    expect(refresh.mock.calls).toStrictEqual([[undefined]])

    await act(async () => { vi.advanceTimersByTime(14_999) })
    expect(refresh).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(1) })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(refresh.mock.calls[1]).toStrictEqual([{ onlyUnloaded: true }])

    await act(async () => { vi.advanceTimersByTime(15_000) })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(3)
    await act(async () => { vi.advanceTimersByTime(120_000) })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('every list loaded, or main not answering: nothing is asked again', async () => {
    await render()
    await settle()
    await act(async () => { vi.advanceTimersByTime(120_000) })
    expect(refresh).toHaveBeenCalledTimes(1)
    cleanup()

    answers = [new Error('no handler')]
    await render()
    await settle()
    await act(async () => { vi.advanceTimersByTime(120_000) })
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('a chooser that closes stops asking', async () => {
    answers = [{ unloaded: 2, retryMs: 15_000 }]
    const view = await render()
    await settle()
    view.unmount()
    await act(async () => { vi.advanceTimersByTime(120_000) })
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
