// @vitest-environment jsdom
// NavigatorHost's ready gate: the Navigator opens only after the main window
// has finished starting, and only once.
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
let open: ReturnType<typeof vi.fn>

beforeEach(() => {
  api = {
    navigatorStatusGet: vi.fn(async () => ({ poppedOut: true, follow: true, mainWindows: 1 })),
    navigatorViewReady: vi.fn(),
    navigatorHostGet: vi.fn(async () => null),
    navigatorSetPoppedOut: vi.fn(async () => {}),
    onNavigatorStatus: vi.fn(() => () => {}),
    onNavigatorHost: vi.fn((callback: (message: unknown) => void) => { pushHost = callback; return () => {} }),
  }
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  child = document.implementation.createHTMLDocument('')
  fakeWindow = { document: child, closed: false, close: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() } as never
  open = vi.spyOn(window, 'open').mockReturnValue(fakeWindow) as unknown as ReturnType<typeof vi.fn>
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

describe('NavigatorHost ready gate: normal use', () => {
  it('told to host before it is ready: no window until ready, then exactly one', async () => {
    act(() => root.render(<NavigatorHost ready={false} />))
    await settle()
    act(() => pushHost({ generation: 1 }))
    expect(open).not.toHaveBeenCalled()
    expect(child.querySelector('[data-stub-sidebar]')).toBeNull()
    act(() => root.render(<NavigatorHost ready />))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('', 'cate-navigator-1', '')
    expect(child.querySelector('[data-stub-sidebar="navigator"]')).not.toBeNull()
    act(() => root.render(<NavigatorHost ready />))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('main says it hosts on start, before it is ready: opens once ready', async () => {
    api.navigatorHostGet.mockResolvedValue({ generation: 1 })
    act(() => root.render(<NavigatorHost ready={false} />))
    await settle()
    expect(open).not.toHaveBeenCalled()
    act(() => root.render(<NavigatorHost ready />))
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('NavigatorHost ready gate: exceptions', () => {
  it('ready with no host message opens nothing', async () => {
    act(() => root.render(<NavigatorHost ready={false} />))
    await settle()
    act(() => root.render(<NavigatorHost ready />))
    expect(open).not.toHaveBeenCalled()
  })

  it('told to stop hosting before it is ready: becoming ready opens nothing', async () => {
    act(() => root.render(<NavigatorHost ready={false} />))
    await settle()
    act(() => pushHost({ generation: 1 }))
    act(() => pushHost(null))
    act(() => root.render(<NavigatorHost ready />))
    expect(open).not.toHaveBeenCalled()
  })

  it('going back to not ready closes the window it opened', async () => {
    act(() => root.render(<NavigatorHost ready />))
    await settle()
    act(() => pushHost({ generation: 1 }))
    expect(open).toHaveBeenCalledTimes(1)
    act(() => root.render(<NavigatorHost ready={false} />))
    expect(fakeWindow.close).toHaveBeenCalled()
  })
})
