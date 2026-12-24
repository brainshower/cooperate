// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { __resetLoadQueueForTest, QUIET_MS, trackLoad } from '../lib/loading/loadQueue'
import { useStartedTabs } from './useStartedTabs'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
const Probe = ({ ids, active }: { ids: string[]; active: string }) => { const started = useStartedTabs(ids, active, id => id.startsWith('page')); return <div data-ids={ids.filter(id => id === active || id.startsWith('page') && started(id)).join()} /> }
const render = (ids: string[], active: string) => act(() => root.render(<Probe ids={ids} active={active} />))
const mounted = () => host.firstElementChild!.getAttribute('data-ids')
const pass = (ms = QUIET_MS) => act(() => vi.advanceTimersByTimeAsync(ms))
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); __resetLoadQueueForTest(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); __resetLoadQueueForTest(); vi.useRealTimers() })

test('a hidden tab that stays mounted starts after what is on screen, one at a time, and is never stopped', async () => {
  const ended = trackLoad()
  render(['chat', 'page1', 'page2'], 'chat')
  await pass(5_000); expect(mounted()).toBe('chat')
  ended(); await pass(); expect(mounted()).toBe('chat,page1')
  await pass(); expect(mounted()).toBe('chat,page1,page2')
  trackLoad()
  render(['chat', 'page1', 'page2'], 'page2'); render(['chat', 'page1', 'page2'], 'chat')
  expect(mounted()).toBe('chat,page1,page2')
})

test('one that is shown starts at once and stays; one added later does not wait; one closed is forgotten', async () => {
  trackLoad()
  render(['chat', 'page1', 'page2'], 'chat')
  render(['chat', 'page1', 'page2'], 'page2'); expect(mounted()).toBe('page2')
  render(['chat', 'page1', 'page2'], 'chat'); expect(mounted()).toBe('chat,page2')
  render(['chat', 'page1', 'page2', 'page3'], 'chat'); expect(mounted()).toBe('chat,page2,page3')
  render(['chat', 'page2'], 'chat'); await pass(20_000); expect(mounted()).toBe('chat,page2')
})
