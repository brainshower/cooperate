// =============================================================================
// Regression test for useSidebarLayout.
//
// normalizeSidebarLayout builds a fresh {left,right} on every call. Selecting it
// directly inside useSettingsStore(selector) returned a new reference each render
// which, under zustand v5's snapshot-identity check, spun useSyncExternalStore
// into "Maximum update depth exceeded" the moment the sidebar mounted. The hook
// must select the stable raw field and normalize in a memo, so it mounts once and
// keeps a stable reference across unrelated settings changes.
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

import { useSidebarLayout, normalizeSidebarLayout, useUIStore } from './uiStore'
import { useSettingsStore } from './settingsStore'
import { useNavStore } from '../nav/navStore'
import type { SidebarLayout } from '../../shared/types'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

let renderCount = 0
let lastLayout: SidebarLayout | null = null

function Probe(): React.ReactElement {
  renderCount++
  lastLayout = useSidebarLayout()
  return <div />
}

describe(useSidebarLayout, () => {
  it('loads any saved rail arrangement as Voice alone on the right (the left rail is gone)', () => {
    const fixed = { left: [], right: ['cateAgent'] }
    for (const saved of [
      { left: ['workspaces', 'explorer'], right: ['git'] },
      { left: ['cateAgent', 'explorer'], right: ['git', 'search', 'workspaces'] },
      { left: ['workspaces', 'search', 'explorer'], right: ['search', 'git', 'cateAgent'] },
      { left: 'nope', right: [42] },
      undefined,
      null,
    ]) expect(normalizeSidebarLayout(saved as unknown as SidebarLayout)).toStrictEqual(fixed)
  })
  it('mounts without an update loop and keeps a stable reference across unrelated settings changes', () => {
    renderCount = 0
    lastLayout = null

    // A new-reference-per-render selector throws "Maximum update depth exceeded"
    // synchronously here; a couple of renders for mount is fine.
    act(() => {
      root.render(<Probe />)
    })
    const mountRenders = renderCount
    expect(mountRenders).toBeLessThanOrEqual(2)
    const firstRef = lastLayout
    expect(firstRef).not.toBeNull()

    // An unrelated settings change must not produce a new layout reference (and
    // must not re-render the consumer at all, since the selected field is equal).
    act(() => {
      useSettingsStore.setState({ _loaded: true })
    })
    expect(lastLayout).toBe(firstRef)
    expect(renderCount).toBe(mountRenders)
  })
})

describe('left sidebar visibility', () => {
  beforeEach(() => useNavStore.setState({ searchFocusRequest: 0 }))

  it('setLeftSidebarHidden and toggleLeftSidebar flip the hidden flag', () => {
    useUIStore.getState().setLeftSidebarHidden(true)
    expect(useUIStore.getState().leftSidebarHidden).toBe(true)
    useUIStore.getState().toggleLeftSidebar()
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
  })

  it('⌘B shows the sidebar with Search focused, and hides it again', () => {
    useUIStore.setState({ leftSidebarHidden: true })
    useUIStore.getState().toggleSidebar()
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
    expect(useNavStore.getState().searchFocusRequest).toBe(1)
    useUIStore.getState().toggleSidebar()
    expect(useUIStore.getState().leftSidebarHidden).toBe(true)
    // Hiding asks for no focus.
    expect(useNavStore.getState().searchFocusRequest).toBe(1)
  })

  it('reveal in file tree shows a hidden sidebar and records what to reveal', () => {
    useUIStore.setState({ leftSidebarHidden: true, fileTreeReveal: null })
    useUIStore.getState().revealInFileTree('/repo/a.ts')
    expect(useUIStore.getState()).toMatchObject({ leftSidebarHidden: false, fileTreeReveal: { path: '/repo/a.ts' } })
    useUIStore.getState().revealInFileTree(null)
    expect(useUIStore.getState().fileTreeReveal).toBeNull()
  })
})

test('phase17 T-U-009 stores the typed target including an explicit sign-in request and clears it on close', () => {
  const target = { screen: 'global' as const, section: 'connections' as const, anchor: 'anthropic', startSignIn: true }
  useUIStore.getState().openSettings(target)
  expect(useUIStore.getState()).toMatchObject({ showSettings: true, settingsTarget: target })
  useUIStore.getState().closeSettings()
  expect(useUIStore.getState()).toMatchObject({ showSettings: false, settingsTarget: null })
})
