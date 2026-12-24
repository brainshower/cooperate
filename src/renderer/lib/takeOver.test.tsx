// @vitest-environment jsdom
// Test Plan: phase-5-multi-agent-research §4.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({ owner: null as string | null }))
vi.mock('../stores/appStore', () => ({ useAppStore: (selector: (state: unknown) => unknown) => selector({ workspaces: [{ id: 'ws', panels: { p: { owner: h.owner } } }] }) }))
import { useTakeOver, takeOverPanel } from './takeOver'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
function Panel({ worker = false }: { worker?: boolean }) { const takeOver = useTakeOver('ws', 'p', worker); return <div onPointerDownCapture={takeOver} onKeyDownCapture={takeOver}><input /></div> }
test('T-U-5.2.20 first capture interaction fires once per agent ownership epoch only', async () => {
  const take = vi.fn(async () => ({ ok: true }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { panelTakeOver: take } })
  const div = document.createElement('div'); const root = createRoot(div)
  const render = async (owner: string | null) => { h.owner = owner; await act(async () => root.render(<Panel />)) }
  const fire = async () => act(async () => { div.querySelector('input')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); div.querySelector('input')!.dispatchEvent(new Event('keydown', { bubbles: true })) })
  try {
    await render(null); await fire(); expect(take).not.toHaveBeenCalled()
    await render('agent:one'); await fire(); await fire(); expect(take).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', panelId: 'p' })
    await render('human:matt'); await fire(); expect(take).toHaveBeenCalledTimes(1)
    await render('agent:one'); await fire(); expect(take).toHaveBeenCalledTimes(2)
  } finally { act(() => root.unmount()) }
})

test('shares an in-flight capture transfer with input and retries a rejected transfer', async () => {
  let resolve!: (value: { ok: boolean }) => void
  const take = vi.fn(() => new Promise<{ ok: boolean }>(done => { resolve = done }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { panelTakeOver: take } })
  const first = takeOverPanel('ws', 'p')
  const second = takeOverPanel('ws', 'p')
  expect(second).toBe(first)
  expect(take).toHaveBeenCalledTimes(1)
  resolve({ ok: false })
  await expect(first).rejects.toThrow('Could not take control')
  const retry = takeOverPanel('ws', 'p')
  expect(take).toHaveBeenCalledTimes(2)
  resolve({ ok: true })
  await expect(retry).resolves.toBeUndefined()
})

test('acknowledges explicit human interaction with an inherited worker host once per ownership epoch', async () => {
  h.owner = 'human:matt'
  const take = vi.fn(async () => ({ ok: true }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { panelTakeOver: take } })
  const div = document.createElement('div'); const root = createRoot(div)
  try {
    await act(async () => root.render(<Panel worker />))
    await act(async () => {
      div.querySelector('input')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      div.querySelector('input')!.dispatchEvent(new Event('keydown', { bubbles: true }))
    })
    expect(take).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', panelId: 'p' })
  } finally { act(() => root.unmount()) }
})
