// Test Plan: panel-consistency §4.2.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { OwnerDot } from './OwnerDot'
import { actorColorPresentation, NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { getActiveTheme } from '../lib/themeManager'
import { mergeThemeApp } from '../../shared/themeResolution'
import { actors } from '../kanban/fixtures.test-support'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('T-I-007 / T-I-009: parent dot, role hover label, neutral malformed color and presentation-only click', async () => {
  vi.useFakeTimers()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const child = { ...actors[1], id: 'child', displayName: 'Scout', role: 'researcher', parentActorId: actors[1].id, color: 'invalid' }
  const click = vi.fn(); const mutations = { panelClaim: vi.fn(), panelRelease: vi.fn(), agentTakeOver: vi.fn(), panelForceRelease: vi.fn() }; window.electronAPI = mutations as never
  act(() => root.render(<OwnerDot actor={child} parent={actors[1]} actors={[...actors, child]} open={false} onClick={click} />))
  const mark = host.querySelector<HTMLElement>('[data-owner-mark]')!
  expect(mark.style.width).toBe('15px'); expect(mark.style.height).toBe('15px')
  const parent = host.querySelector<HTMLElement>('[data-owner-parent]')!
  expect(parent.style.width).toBe('8px'); expect(parent.style.height).toBe('8px'); expect(parent.style.top).toBe('-4px'); expect(parent.style.left).toBe('-4px')
  const neutral = document.createElement('span'); neutral.style.background = NEUTRAL_ACTOR_COLOR
  expect(mark.style.background).toBe(neutral.style.background)
  expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Owner: Alice › Scout · Researcher')
  act(() => host.querySelector('button')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(document.querySelector('body > div.pointer-events-none')?.textContent).toBe('Alice › Scout · Researcher')
  act(() => host.querySelector('button')!.click())
  expect(click).toHaveBeenCalledExactlyOnceWith(); Object.values(mutations).forEach(mutation => expect(mutation).not.toHaveBeenCalled())
  const surface = mergeThemeApp(getActiveTheme())['titlebar-bg']
  act(() => root.render(<OwnerDot actor={{ ...child, role: undefined, color: surface }} parent={actors[1]} actors={[...actors, child]} open={false} onClick={click} />))
  expect(mark.style.boxShadow).toContain(actorColorPresentation(surface, surface).outline)
  expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Owner: Alice › Scout')
  act(() => host.querySelector('button')!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
  act(() => host.querySelector('button')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(document.querySelector('body > div.pointer-events-none')?.textContent).toBe('Alice › Scout')
  expect(host.querySelectorAll('button > [data-owner-mark]')).toHaveLength(1)
  expect(mark.children).toHaveLength(1)
  expect(mark.firstElementChild).toBe(parent)
  expect(host.querySelector('svg, [data-scratch], [data-scratch-marker]')).toBeNull()
  expect(host.textContent).toBe('')
  act(() => root.unmount()); host.remove(); vi.useRealTimers()
})

test('T-I-005 converted header and owner-card sources contain no Unclaimed placeholder', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const folder = 'src/renderer/panelHeader/'
  const paths = readdirSync(folder).filter(file => file.endsWith('.tsx') && !file.includes('.test.')).map(file => folder + file)
  paths.push('src/renderer/panels/KanbanPanel.tsx', 'src/renderer/map/MapView.tsx')
  for (const path of paths) expect(readFileSync(path, 'utf8'), path).not.toMatch(/unclaimed/i)
})
