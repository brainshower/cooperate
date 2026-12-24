// Toolbar and Sidebar REQ-001, REQ-006, REQ-008 (AC1) — Test Plan §4.1.1, §4.1.6.
// NO-TRACE: the canvas tool toggle is specified by the user's toolbar follow-up.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ runAction: vi.fn(async () => {}), ensure: vi.fn(async (id: string) => id), realWorktree: false }))
vi.mock('../../voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
vi.mock('../../lib/runAction', () => ({ runAction: h.runAction, ensureWorkspaceFolder: h.ensure }))
vi.mock('../../panels/registry', () => ({ getPanelDef: () => ({ create: vi.fn(), icon: (props: { size?: number }) => <svg width={props.size} /> }) }))
// Tooltips render their side as an attribute so placement can be read without hovering.
vi.mock('../../ui/Tooltip', () => ({ Tooltip: ({ children, placement }: { children: React.ReactNode; placement?: string }) => <span data-tip-side={placement}>{children}</span> }))
// The worktree fly-out is its own feature; here only its place, size and sides
// matter. T-U-015 renders the real one, to prove it needs no canvas provider.
vi.mock('../WorktreeToolbarMenu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../WorktreeToolbarMenu')>()
  const Real = actual.default
  return {
    default: (props: React.ComponentProps<typeof Real>) => (h.realWorktree ? <Real {...props} /> : (
      <span data-tip-side={props.tooltipPlacement}><button type="button" aria-label="Parallel worktrees" data-menu-side={props.menuSide} data-size={props.size} /></span>
    )),
  }
})
import { extensionView } from '../../extensions/extensionPanelHarness'
import { useExtensionsStore } from '../../stores/extensionsStore'
import { useAppStore } from '../../stores/appStore'
import { useUIStore } from '../../stores/uiStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { WindowTypeContext } from '../../stores/WindowTypeContext'
import { render, stubVoiceElectron, type Rendered } from '../../../agent/renderer/voice/test-support/voiceFixtures'
import { ToolbarItems, type ToolbarItemsProps } from './ToolbarItems'
import type { ToolbarLayout } from './toolbarLayout'

const STICKY = extensionView()
let views: Rendered[] = []
beforeEach(() => {
  stubVoiceElectron({ showContextMenu: vi.fn(async () => null), extensionList: vi.fn(async () => []), extensionInstalled: vi.fn(async () => [STICKY]), extensionApprovals: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}), boardState: vi.fn(async () => null), mapState: vi.fn(async () => null) })
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/proj', panels: {} } as never], selectedWorkspaceId: 'ws' })
  useExtensionsStore.setState({ installed: [STICKY], entries: [{ manifest: { id: STICKY.id, name: STICKY.name, panels: [] }, enabled: true, installed: true, source: 'sideload', rootDir: '/x' } as never], installedLoaded: true })
  h.runAction.mockClear()
})
afterEach(() => { h.realWorktree = false; views.forEach(view => view.unmount()); views = []; releaseCanvasStoreForPanel('c1'); useExtensionsStore.setState({ installed: [], entries: [] }) })

function show(props: Partial<ToolbarItemsProps> & { layout: ToolbarLayout }, windowType: 'main' | 'dock' = 'main') {
  const view = render(
    <WindowTypeContext.Provider value={windowType}>
      <ToolbarItems canvasPanelId="c1" workspaceId="ws" rootPath="/tmp/proj" {...props} />
    </WindowTypeContext.Provider>,
  )
  views.push(view)
  return view.host
}
/** The list as a sequence: each button's label, `|` for a divider. */
const sequence = (host: Element) => [...host.querySelectorAll<HTMLElement>('button, [data-toolbar-divider]')]
  .map(el => (el.hasAttribute('data-toolbar-divider') ? '|' : el.getAttribute('aria-label') ?? '?'))
/** Each label's first word, without punctuation. */
const short = (labels: string[]) => labels.map(label => (label === '|' ? '|' : label.replace(/^New /, '').split(/[ (]/)[0].replace(/\.$/, '')))
const isActivity = (label: string | undefined) => /^show agent activity/i.test(label ?? '')
const LAYOUTS: ToolbarLayout[] = ['horizontal', 'compact', 'rail']

describe(ToolbarItems, () => {
  it('T-U-001 each layout has one Voice button, after the divider that follows the last extension and before Show agent activity', () => {
    for (const layout of LAYOUTS) {
      const host = show({ layout })
      const voices = host.querySelectorAll('[data-toolbar-voice]')
      expect(voices, layout).toHaveLength(1)
      expect(voices[0].getAttribute('aria-label')).toBe('Voice')
      const seq = sequence(host)
      const voice = seq.indexOf('Voice')
      expect(seq[voice - 1], layout).toBe('|')
      expect(seq[voice - 2], layout).toBe(STICKY.name)
      expect(isActivity(seq[voice + 1]), `${layout} ${seq[voice + 1]}`).toBe(true)
      expect(host.querySelector(`[data-toolbar-layout="${layout}"]`), layout).not.toBeNull()
    }
  })

  it('T-U-001 the order starts with the canvas tool toggle followed by worktrees', () => {
    const host = show({ layout: 'horizontal' })
    expect(short(sequence(host))).toStrictEqual(['Hand', 'Parallel', '|', 'Terminal', 'Browser', 'Document', 'Agent', 'Board', 'Map', STICKY.name.split(' ')[0], '|', 'Voice', 'Show', '|', 'Zoom', 'Zoom', 'Zoom'])
  })

  it('uses one button to persistently switch tools and reflects a temporary Space hold', () => {
    useUIStore.getState().setActiveTool('select')
    const host = show({ layout: 'horizontal' })
    const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Hand"]')
    expect(buttons).toHaveLength(1)
    const button = buttons[0]
    expect(button.getAttribute('aria-pressed')).toBe('false')

    act(() => { button.click() })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    act(() => { button.click() })
    expect(button.getAttribute('aria-pressed')).toBe('false')

    act(() => { useUIStore.setState({ spacePanHeld: true }) })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    act(() => { useUIStore.setState({ spacePanHeld: false }) })
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('T-U-002 inside a detached window no Voice button renders', () => {
    for (const layout of ['horizontal', 'compact'] as const) {
      const host = show({ layout }, 'dock')
      expect(host.querySelector('[data-toolbar-voice]'), layout).toBeNull()
      // Activity still has its group.
      const seq = sequence(host)
      expect(seq[seq.findIndex(isActivity) - 1]).toBe('|')
    }
  })

  it('T-U-013 per layout: button and glyph sizes, tooltip side, divider shape, worktree menu side, zoom presence', () => {
    const expected = {
      horizontal: { box: ['w-9', 'h-9'], glyph: '18', side: 'top', divider: ['w-px', 'h-5', 'mx-1'], menu: 'up', zoom: true },
      compact: { box: ['w-9', 'h-9'], glyph: '18', side: 'right', divider: ['h-px', 'w-6', 'my-1'], menu: 'right', zoom: false },
      rail: { box: ['w-8', 'h-8'], glyph: '16', side: 'left', divider: ['h-px', 'w-5', 'my-[5px]'], menu: 'left', zoom: true },
    } as const
    for (const layout of LAYOUTS) {
      const want = expected[layout]
      const host = show({ layout })
      const listButtons = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => !/^(Zoom|Reset)/.test(b.getAttribute('aria-label') ?? '') && b.getAttribute('aria-label') !== 'Parallel worktrees')
      for (const button of listButtons) {
        expect(button.className.split(/\s+/), `${layout} ${button.getAttribute('aria-label')}`).toStrictEqual(expect.arrayContaining([...want.box]))
        expect(button.querySelector('svg')?.getAttribute('width'), `${layout} ${button.getAttribute('aria-label')}`).toBe(want.glyph)
      }
      for (const tip of host.querySelectorAll('[data-tip-side]')) expect(tip.getAttribute('data-tip-side'), layout).toBe(want.side)
      for (const divider of host.querySelectorAll('[data-toolbar-divider]')) expect(divider.className.split(/\s+/), layout).toStrictEqual(expect.arrayContaining([...want.divider]))
      expect(host.querySelector('[data-menu-side]')!.getAttribute('data-menu-side')).toBe(want.menu)
      expect(!!host.querySelector('[data-toolbar-zoom-level]'), layout).toBe(want.zoom)
    }
  })

  it('T-U-013 the rail pins zoom to its foot, outside the scrolling button column', () => {
    const host = show({ layout: 'rail' })
    const column = host.querySelector('[data-onboarding="toolbar"]')!
    expect(column.className).toContain('overflow-y-auto')
    expect(column.querySelector('[data-toolbar-zoom-level]')).toBeNull()
    const footer = host.querySelector('[data-toolbar-zoom]')!
    expect(footer.className).toContain('pb-[10px]')
    const zoom = [...footer.querySelectorAll('button')]
    expect(zoom.map(b => b.className.match(/\bw-7\b|min-w-\[30px\]/)?.[0])).toStrictEqual(['w-7', 'min-w-[30px]', 'w-7'])
  })

  it('T-U-014 with no canvas the list omits the tool toggle, worktrees, activity, zoom and their dividers', () => {
    for (const layout of LAYOUTS) {
      const host = show({ layout, canvasPanelId: null })
      expect(short(sequence(host)), layout).toStrictEqual(['Terminal', 'Browser', 'Document', 'Agent', 'Board', 'Map', STICKY.name.split(' ')[0], '|', 'Voice'])
      expect(host.querySelector('[data-toolbar-zoom-level]'), layout).toBeNull()
    }
  })

  it('T-U-014 with no canvas a creation click does what its shortcut does (a tab), not a canvas placement', () => {
    const host = show({ layout: 'rail', canvasPanelId: null })
    const byLabel = (start: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label')!.startsWith(start))!
    act(() => { byLabel('New Terminal').click() })
    act(() => { byLabel('New Browser').click() })
    expect(h.runAction.mock.calls.map(call => (call as unknown[])[0])).toStrictEqual(['newTerminal', 'newBrowser'])
  })

  it('T-U-037 every toolbar button, in every layout, shows the hover background on keyboard focus', () => {
    h.realWorktree = true
    for (const layout of ['horizontal', 'compact', 'rail'] as const) {
      const host = show({ layout })
      const buttons = [...host.querySelectorAll(`[data-toolbar-layout="${layout}"] button`)]
      expect(buttons.length, layout).toBeGreaterThan(10)
      for (const button of buttons) expect(button.className.split(/\s+/), `${layout} ${button.getAttribute('aria-label')}`).toContain('focus-visible:bg-hover-strong')
    }
  })

  it('T-U-038 dragging Terminal onto a canvas with no folder asks for one first; cancelled, nothing is created', async () => {
    const createTerminal = vi.fn(() => 'term-1')
    const real = useAppStore.getState().createTerminal
    useAppStore.setState({ createTerminal } as never)
    const container = document.createElement('div')
    container.setAttribute('data-canvas-container', '')
    document.body.append(container)
    const elementFromPoint = vi.fn(() => container)
    Object.defineProperty(document, 'elementFromPoint', { value: elementFromPoint, configurable: true })
    try {
      const host = show({ layout: 'horizontal' })
      const terminal = [...host.querySelectorAll('button')].find(button => /^New Terminal$/.test(button.getAttribute('aria-label') ?? ''))!
      const drag = async () => {
        act(() => { terminal.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 100, clientY: 100 })) })
        act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200 })) })
        await act(async () => { window.dispatchEvent(new MouseEvent('mouseup', { clientX: 300, clientY: 200 })); await Promise.resolve() })
      }
      h.ensure.mockResolvedValueOnce(null as never)
      await drag()
      expect(h.ensure).toHaveBeenLastCalledWith('ws')
      expect(createTerminal).not.toHaveBeenCalled()
      // A folder chosen: the terminal is created where it was dropped.
      await drag()
      expect(createTerminal).toHaveBeenCalledTimes(1)
    } finally {
      useAppStore.setState({ createTerminal: real } as never)
      container.remove()
      Reflect.deleteProperty(document, 'elementFromPoint')
    }
  })

  it('T-U-015 the rail renders outside any canvas provider and reads zoom from the store registered for its id', () => {
    h.realWorktree = true
    const store = getOrCreateCanvasStoreForPanel('c1')
    act(() => { store.setState({ zoomLevel: 0.77 }) })
    let host!: HTMLElement
    expect(() => { host = show({ layout: 'rail' }) }).not.toThrow()
    // Every child is real here, the worktree button included.
    const worktree = host.querySelector('button[aria-label="Parallel worktrees"]')!
    expect(worktree).not.toBeNull()
    expect(worktree.hasAttribute('data-size')).toBe(false)
    expect(host.querySelector('[data-toolbar-zoom-level]')!.textContent).toBe('77%')
    act(() => { store.setState({ zoomLevel: 1.5 }) })
    expect(host.querySelector('[data-toolbar-zoom-level]')!.textContent).toBe('150%')
  })
})
