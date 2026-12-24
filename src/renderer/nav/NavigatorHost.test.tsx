// @vitest-environment jsdom
// The main window draws the Navigator while main says it hosts it.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./NavSidebar', () => ({ NavSidebar: ({ mode }: { mode?: string }) => <div data-stub-sidebar={mode} /> }))

import { NavigatorHost } from './NavigatorHost'
import { useNavigatorStore } from './navigatorStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let api: Record<string, ReturnType<typeof vi.fn>>
let pushHost: (message: unknown) => void
let child: Document
let fakeWindow: Window & { close: ReturnType<typeof vi.fn> }

beforeEach(() => {
  api = {
    navigatorStatusGet: vi.fn(async () => ({ poppedOut: false, follow: true, mainWindows: 1 })),
    navigatorViewReady: vi.fn(),
    navigatorHostGet: vi.fn(async () => null),
    navigatorSetPoppedOut: vi.fn(async () => {}),
    onNavigatorStatus: vi.fn(() => () => {}),
    onNavigatorHost: vi.fn((callback: (message: unknown) => void) => { pushHost = callback; return () => {} }),
  }
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  child = document.implementation.createHTMLDocument('')
  fakeWindow = Object.assign(child.defaultView ?? {}, { document: child, closed: false, close: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
  useNavigatorStore.setState({ status: { poppedOut: false, follow: true, mainWindows: 1 }, host: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const settle = () => act(async () => { await Promise.resolve() })

describe(NavigatorHost, () => {
  it('opens the window and draws the sidebar in it when told to host, and closes it when told not to', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(fakeWindow)
    act(() => root.render(<NavigatorHost />))
    await settle()
    expect(open).not.toHaveBeenCalled()
    act(() => pushHost({ generation: 1 }))
    expect(open).toHaveBeenCalledWith('', 'cate-navigator-1', '')
    expect(child.querySelector('[data-stub-sidebar="navigator"]')).not.toBeNull()
    expect(document.querySelector('[data-stub-sidebar]')).toBeNull()
    expect(api.navigatorViewReady).toHaveBeenCalledWith(1, true)
    act(() => pushHost(null))
    expect(fakeWindow.close).toHaveBeenCalled()
  })

  it('reports a failed child view without docking the previous workspace', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    act(() => root.render(<NavigatorHost />))
    await settle()
    act(() => pushHost({ generation: 1 }))
    expect(api.navigatorViewReady).toHaveBeenCalledWith(1, false)
    expect(api.navigatorSetPoppedOut).not.toHaveBeenCalled()
  })

  it('asks main on start whether it hosts, and opens if so', async () => {
    api.navigatorHostGet.mockResolvedValue({ generation: 1 })
    const open = vi.spyOn(window, 'open').mockReturnValue(fakeWindow)
    act(() => root.render(<NavigatorHost />))
    await settle()
    expect(open).toHaveBeenCalledTimes(1)
  })
})
