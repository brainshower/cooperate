// @vitest-environment jsdom
// Which panels can reload, and what Reload from outside the panel does.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const reveal = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true))
vi.mock(import('../lib/workspace/panelReveal'), () => ({ revealPanel: reveal }))

import { canReloadPanel, reloadPanel, usePanelReload, usePanelReloads, type PanelReload } from './panelReload'
import { useAppStore } from '../stores/appStore'
import { BROWSER_NEW_TAB_URL, type PanelState } from '../../shared/types'

const panel = (extra: Partial<PanelState>) => ({ id: 'p', title: 'P', isDirty: false, ...extra }) as PanelState
const put = (...panels: PanelState[]) => useAppStore.setState({
  workspaces: [{ id: 'ws', name: 'ws', color: '', rootPath: '/r', panels: Object.fromEntries(panels.map(p => [p.id, p])) }],
} as never)
const live = (reload: PanelReload | null) => usePanelReloads.setState({ reloads: { p: reload } })
const initial = useAppStore.getState()

beforeEach(() => { reveal.mockReset().mockResolvedValue(true); usePanelReloads.setState({ reloads: {} }) })
afterEach(() => { useAppStore.setState(initial, true); vi.useRealTimers() })

describe(canReloadPanel, () => {
  const browser = (url: string) => ({ type: 'browser' as const, tabs: [{ id: 't', url, title: '' }], activeTabId: 't' })
  it.each<[string, Partial<PanelState>, boolean]>([
    ['extension', { type: 'extension', extensionId: 'x' }, true],
    ['artifact', { type: 'artifact', artifactId: 'a' }, true],
    ['browser on a page', browser('https://a.example'), true],
    ['browser on the start page', browser(BROWSER_NEW_TAB_URL), false],
    ['editor with a file', { type: 'editor', filePath: '/a.md' }, true],
    ['unsaved new editor', { type: 'editor' }, false],
    ['diff editor', { type: 'editor', filePath: '/a.md', diffMode: 'working' }, false],
    ['PDF', { type: 'document', filePath: '/a.pdf', documentType: 'pdf' }, true],
    ['video', { type: 'document', filePath: '/a.mp4', documentType: 'video' }, false],
    ['terminal', { type: 'terminal' }, false],
  ])('%s, not loaded: by its record', (_name, record, can) => {
    expect(canReloadPanel(panel(record))).toBe(can)
  })

  it('a loaded panel decides for itself; no panel cannot', () => {
    live(null)
    expect(canReloadPanel(panel({ type: 'extension', extensionId: 'x' }))).toBe(false)
    live(() => {})
    expect(canReloadPanel(panel({ type: 'extension', extensionId: 'x' }))).toBe(true)
    expect(canReloadPanel(undefined)).toBe(false)
  })
})

describe(reloadPanel, () => {
  it('runs a loaded panel’s own reload once, without moving the view', async () => {
    put(panel({ type: 'extension', extensionId: 'x' }))
    const run = vi.fn()
    live(run)
    await reloadPanel('ws', 'p')
    expect(run).toHaveBeenCalledExactlyOnceWith()
    expect(reveal).not.toHaveBeenCalled()
  })

  it('brings a panel that isn’t loaded into view, which loads it, and reloads nothing twice', async () => {
    put(panel({ type: 'document', filePath: '/a.pdf', documentType: 'pdf' }))
    const run = vi.fn()
    reveal.mockImplementation(async () => { live(run); return true })
    await reloadPanel('ws', 'p')
    expect(reveal).toHaveBeenCalledWith('ws', 'p', { retry: true })
    expect(run).not.toHaveBeenCalled()
  })

  it('shows an editor with unsaved edits before it asks; a clean one stays where it is', async () => {
    const order: string[] = []
    reveal.mockImplementation(async () => { order.push('reveal'); return true })
    live(() => { order.push('reload') })
    put(panel({ type: 'editor', filePath: '/a.md', isDirty: true }))
    await reloadPanel('ws', 'p')
    expect(order).toStrictEqual(['reveal', 'reload'])
    order.length = 0
    put(panel({ type: 'editor', filePath: '/a.md' }))
    await reloadPanel('ws', 'p')
    expect(order).toStrictEqual(['reload'])
  })

  it('waits for an editor that isn’t loaded to have its text, then reloads it', async () => {
    vi.useFakeTimers()
    put(panel({ type: 'editor', filePath: '/a.md' }))
    const run = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true)
    const done = reloadPanel('ws', 'p')
    await vi.advanceTimersByTimeAsync(60)
    live(run)
    await vi.advanceTimersByTimeAsync(200)
    await done
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('gives up on an editor that never loads or is closed meanwhile', async () => {
    vi.useFakeTimers()
    put(panel({ type: 'editor', filePath: '/a.md' }))
    const never = reloadPanel('ws', 'p')
    await vi.advanceTimersByTimeAsync(3000)
    await never
    const closed = reloadPanel('ws', 'p')
    await vi.advanceTimersByTimeAsync(60)
    const run = vi.fn()
    put(); live(run)
    await vi.advanceTimersByTimeAsync(200)
    await closed
    expect(run).not.toHaveBeenCalled()
  })

  it('does nothing for a closed panel, one that can’t reload, or one that can’t be shown', async () => {
    put()
    await reloadPanel('ws', 'p')
    put(panel({ type: 'terminal' }))
    await reloadPanel('ws', 'p')
    expect(reveal).not.toHaveBeenCalled()
    const run = vi.fn()
    put(panel({ type: 'editor', filePath: '/a.md', isDirty: true })); live(run)
    reveal.mockResolvedValue(false)
    await reloadPanel('ws', 'p')
    expect(run).not.toHaveBeenCalled()
  })
})

describe(usePanelReload, () => {
  let root: Root
  const Offer = ({ reload }: { reload: PanelReload | null }) => { usePanelReload('p', reload); return null }
  const entry = () => usePanelReloads.getState().reloads.p
  beforeEach(() => { root = createRoot(document.createElement('div')) })

  it('offers the latest reload, null while it can’t, and nothing once unmounted', () => {
    const first = vi.fn(), second = vi.fn()
    act(() => root.render(<Offer reload={first} />))
    act(() => root.render(<Offer reload={second} />))
    void entry()!()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledExactlyOnceWith()
    act(() => root.render(<Offer reload={null} />))
    expect(entry()).toBeNull()
    act(() => root.unmount())
    expect(entry()).toBeUndefined()
  })

  it('an unmounting panel leaves a newer offer alone', () => {
    act(() => root.render(<Offer reload={() => {}} />))
    const newer = vi.fn()
    live(newer)
    act(() => root.unmount())
    expect(entry()).toBe(newer)
  })
})
