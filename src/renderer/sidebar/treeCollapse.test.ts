// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { canvasKey, agentsKey, agentHistoryOpenKey, toggleCollapsed, useTreeCollapseStore } from './treeCollapse'

const STORAGE_KEY = 'cate.sidebar.treeCollapsed'

describe('treeCollapse', () => {
  beforeEach(() => {
    localStorage.clear()
    useTreeCollapseStore.setState({ collapsed: new Set() })
  })

  it('keys are workspace-scoped', () => {
    expect(canvasKey('w1', 'c1')).not.toBe(canvasKey('w2', 'c1'))
    expect(agentsKey('w1')).not.toBe(agentsKey('w2'))
    expect(agentHistoryOpenKey('w1')).toBe('w1:agents:history-open')
  })

  it('defaults to expanded and toggles both ways', () => {
    const key = agentsKey('w1')
    expect(useTreeCollapseStore.getState().collapsed.has(key)).toBe(false)
    toggleCollapsed(key)
    expect(useTreeCollapseStore.getState().collapsed.has(key)).toBe(true)
    toggleCollapsed(key)
    expect(useTreeCollapseStore.getState().collapsed.has(key)).toBe(false)
  })

  it('writes collapsed keys to localStorage so they survive a restart', () => {
    toggleCollapsed(agentHistoryOpenKey('w1'))
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toStrictEqual(['w1:agents:history-open'])
    toggleCollapsed(agentHistoryOpenKey('w1'))
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')).toStrictEqual([])
  })
})
