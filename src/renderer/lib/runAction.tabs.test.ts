// Phase 13 REQ-025 — Next Tab / Previous Tab over the active window’s tab strip.
// Test Plan: canvas-keyboard-navigation §4.8.1
import { describe, expect, it, vi } from 'vitest'

vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import type { DockTabStack } from '../../shared/types'
import { cycleTab, type TabCyclingEnv } from './canvas/tabCycling'

function env(options: { active: string | null; stacks?: Record<string, DockTabStack> }) {
  const calls: string[] = []
  const stacks = options.stacks ?? {}
  const e: TabCyclingEnv = {
    activePanelId: () => options.active,
    stackFor: (panelId) => {
      const stack = Object.values(stacks).find(candidate => candidate.panelIds.includes(panelId))
      return stack ? { stack, append: vi.fn(), select: id => {
        calls.push(`tab:${stack.id}:${stack.panelIds.indexOf(id)}`)
        return true
      } } : null
    },
    setActivePanel: (panelId) => calls.push(`active:${panelId}`),
  }
  return { e, calls }
}

describe(cycleTab, () => {
  it('T-U-077 cycles between browser window tabs using their panel IDs', () => {
    const stack: DockTabStack = { type: 'tabs', id: 'web', panelIds: ['p1', 'p2', 'p3'], activeIndex: 2 }
    const last = env({ active: 'p3', stacks: { web: stack } })
    expect(cycleTab('next', last.e)).toBe('dockTab')
    expect(last.calls).toEqual(['tab:web:0', 'active:p1'])
    const first = env({ active: 'p1', stacks: { web: { ...stack, activeIndex: 0 } } })
    expect(cycleTab('previous', first.e)).toBe('dockTab')
    expect(first.calls).toEqual(['tab:web:2', 'active:p3'])
  })

  it('T-U-078 a dock stack of 3 (a canvas window and a docked zone alike): next and previous wrap, and setActivePanel follows', () => {
    const stack: DockTabStack = { type: 'tabs', id: 's1', panelIds: ['a', 'b', 'c'], activeIndex: 2 }
    const fromLast = env({ active: 'c', stacks: { s1: stack } })
    expect(cycleTab('next', fromLast.e)).toBe('dockTab')
    expect(fromLast.calls).toEqual(['tab:s1:0', 'active:a'])
    const fromFirst = env({ active: 'a', stacks: { s1: { ...stack, activeIndex: 0 } } })
    expect(cycleTab('previous', fromFirst.e)).toBe('dockTab')
    expect(fromFirst.calls).toEqual(['tab:s1:2', 'active:c'])
    const docked = env({ active: 'b', stacks: { zone: { type: 'tabs', id: 'right-zone', panelIds: ['a', 'b', 'c'], activeIndex: 1 } } })
    expect(cycleTab('next', docked.e)).toBe('dockTab')
    expect(docked.calls).toEqual(['tab:right-zone:2', 'active:c'])
    // A single-tab browser inside a 3-tab stack cycles the dock stack, not its own tab.
    const browserInStack = env({ active: 'b', stacks: { s1: { ...stack, activeIndex: 1 } } })
    expect(cycleTab('next', browserInStack.e)).toBe('dockTab')
    expect(browserInStack.calls).toEqual(['tab:s1:2', 'active:c'])
  })

  it('T-U-079 a single tab (not a multi-tab browser) is a no-op; a panel in a split with no sibling tabs does not move to the other pane', () => {
    const alone = env({ active: 'a', stacks: { s1: { type: 'tabs', id: 's1', panelIds: ['a'], activeIndex: 0 } } })
    expect(cycleTab('next', alone.e)).toBe('none')
    expect(alone.calls).toEqual([])
    const split = env({ active: 'l', stacks: {
      left: { type: 'tabs', id: 'left', panelIds: ['l'], activeIndex: 0 },
      right: { type: 'tabs', id: 'right', panelIds: ['r'], activeIndex: 0 },
    } })
    expect(cycleTab('next', split.e)).toBe('none')
    expect(cycleTab('previous', split.e)).toBe('none')
    expect(split.calls).toEqual([])
    const nothing = env({ active: null })
    expect(cycleTab('next', nothing.e)).toBe('none')
    const singleBrowser = env({ active: 'web' })
    expect(cycleTab('next', singleBrowser.e)).toBe('none')
  })
})
