// Test Plan: pi-agent-panel §4.2.5
import React, { act } from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { PiAgentFrame } from '../PiAgentFrame'
import { SLIDEOUT_DEFAULT_WIDTH, reloadSlideOutPrefs, useSlideOutPrefs, useSlideOutOpen } from './slideOutPrefs'
import { WS, click, key, overview, render, seed, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let views: Rendered[] = []
const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!
beforeEach(() => {
  // A 1000px Pi panel, so the slide-out docks at its stored width.
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return (this as HTMLElement).hasAttribute('data-cate-agent-host') ? 1000 : 0 } })
  stubElectron()
  localStorage.clear()
  useSlideOutOpen.setState({ panels: {} })
  useSlideOutPrefs.setState({ width: SLIDEOUT_DEFAULT_WIDTH, collapsed: [] })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
})
afterEach(() => { views.forEach(view => view.unmount()); views = []; vi.useRealTimers(); Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth) })

function openFrame(actorId: string) {
  const view = render(<PiAgentFrame workspaceId={WS} actorId={actorId}><div /></PiAgentFrame>)
  views.push(view)
  click(view.host.querySelector('[data-slideout-button]'))
  act(() => { vi.advanceTimersByTime(20) })
  return view.host
}

test('T-I-016 width and section collapse persist across a remount and apply to another panel; Enter and Space toggle headers and rows', () => {
  seed(
    overview({ subAgents: [subAgent({ id: 'alpha' }), subAgent({ id: 'beta' })], files: [{ path: '/repo/a.md', marker: 'read', writeDeleted: false, lastAt: new Date().toISOString(), history: [] }] }),
    overview({ id: 'other', name: 'Other', subAgents: [subAgent({ id: 'gamma' })], files: [{ path: '/repo/b.md', marker: 'edit', writeDeleted: false, lastAt: new Date().toISOString(), history: [] }] }),
  )
  let host = openFrame('lead')
  // Resize and collapse Files, then "restart": remount from storage only.
  act(() => useSlideOutPrefs.getState().setWidth(410))
  expect(host.querySelector<HTMLElement>('[data-slideout]')!.style.width).toBe('410px')
  const filesHeader = host.querySelector('[data-section="files"] > button')!
  key(filesHeader, 'Enter')
  expect(host.querySelector('[data-section="files"]')!.getAttribute('data-collapsed')).toBe('true')
  key(filesHeader, ' ')
  expect(host.querySelector('[data-section="files"]')!.getAttribute('data-collapsed')).toBeNull()
  key(filesHeader, ' ')
  expect(localStorage.getItem('cate.piAgent.slideOutWidth')).toBe('410')
  views.forEach(view => view.unmount()); views = []
  useSlideOutPrefs.setState({ width: SLIDEOUT_DEFAULT_WIDTH, collapsed: [] })
  reloadSlideOutPrefs()

  host = openFrame('other')
  expect(host.querySelector<HTMLElement>('[data-slideout]')!.getAttribute('data-slideout')).toBe('docked')
  expect(host.querySelector<HTMLElement>('[data-slideout]')!.style.width).toBe('410px')
  expect(host.querySelector('[data-section="files"]')!.getAttribute('data-collapsed')).toBe('true')
  expect(host.querySelector('[data-section="files"] [data-section-body]')).toBeNull()
  expect(host.querySelector('[data-section="sub-agents"]')!.getAttribute('data-collapsed')).toBeNull()

  // Rows are focusable and expand with Enter or Space.
  const row = host.querySelector<HTMLElement>('[data-sub-agent-row="gamma"] [role="button"]')!
  expect(row.tabIndex).toBe(0)
  key(row, 'Enter')
  expect(host.querySelector('[data-sub-agent-row="gamma"]')!.getAttribute('data-expanded')).toBe('true')
  key(row, ' ')
  expect(host.querySelector('[data-sub-agent-row="gamma"]')!.getAttribute('data-expanded')).toBeNull()
})
