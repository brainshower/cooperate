// =============================================================================
// E2E rendering tests for terminal panel agent state indicators.
//
// These test what the user actually SEES: the shimmer CSS class
// (cate-notif-pulse) and the await indicator element (cate-await-indicator).
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

// Mock modules that explode under jsdom
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null },
}))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { TerminalPanelRow, type PanelRenameProps } from './WorkspacePanelRow'
import type { AgentState } from '../../shared/types'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

function renderRow(agentState: AgentState | undefined, hasPorts = false) {
  act(() => {
    root.render(
      <TerminalPanelRow
        panel={{ id: 'p1', type: 'terminal', title: 'Terminal 1' }}
        indent={false}
        agentState={agentState}
        hasPorts={hasPorts}
        onClick={() => {}}
      />,
    )
  })
  return host
}

function hasShimmer(el: HTMLElement): boolean {
  return el.querySelector('.cate-notif-pulse') !== null
}

function hasAwaitIndicator(el: HTMLElement): boolean {
  return el.querySelector('[data-agent-status="needs-input"]') !== null
}

describe('TerminalPanelRow rendered indicators', () => {
  it('keeps idle rows readable and marks the focused panel independently of activity', async () => {
    const { useActivePanelStore } = await import('../lib/activePanel')
    useActivePanelStore.setState({ activePanelId: 'p1' })
    const el = renderRow('notRunning')
    const button = el.querySelector('[role="button"]')!
    expect(button.getAttribute('aria-current')).toBe('true')
    expect(button.classList.contains('text-primary')).toBe(true)
    expect(button.classList.contains('bg-surface-selected')).toBe(true)
    act(() => useActivePanelStore.setState({ activePanelId: null }))
    expect(button.getAttribute('aria-current')).toBeNull()
    expect(button.classList.contains('text-primary')).toBe(true)
  })
  it.each([['failed', 'failed'], ['waitingOnSubAgents', 'waiting-on-sub-agents']] as const)('T-U-059 %s shows its canonical dot', (state, status) => {
    const el = renderRow(state)
    expect(el.querySelector(`[data-agent-status="${status}"]`)).not.toBeNull()
    expect(hasShimmer(el)).toBe(false)
  })
  it('no agent state → no shimmer, no await', () => {
    const el = renderRow(undefined)
    expect(hasShimmer(el)).toBe(false)
    expect(hasAwaitIndicator(el)).toBe(false)
  })

  it('notRunning → no shimmer, no await', () => {
    const el = renderRow('notRunning')
    expect(hasShimmer(el)).toBe(false)
    expect(hasAwaitIndicator(el)).toBe(false)
  })

  it('T-U-059 running → green dot, no shimmer', () => {
    const el = renderRow('running')
    expect(hasShimmer(el)).toBe(false)
    expect(el.querySelector('[data-agent-status="working"]')).not.toBeNull()
    expect(hasAwaitIndicator(el)).toBe(false)
  })

  it('waitingForInput → await visible, no shimmer', () => {
    const el = renderRow('waitingForInput')
    expect(hasShimmer(el)).toBe(false)
    expect(hasAwaitIndicator(el)).toBe(true)
  })

  it('finished → no shimmer, no await', () => {
    const el = renderRow('finished')
    expect(hasShimmer(el)).toBe(false)
    expect(hasAwaitIndicator(el)).toBe(false)
  })
})

// =============================================================================
// Per-panel rename: a panel row renames the SPECIFIC tab (renamePanelByUser),
// not the whole workspace. These tests exercise the TerminalPanelRow rename
// wiring — double-click begins rename, right-click opens a panel context menu
// (without bubbling to the workspace handler), and the inline input commits.
// =============================================================================

function makeRename(overrides: Partial<PanelRenameProps> = {}): PanelRenameProps {
  return {
    renameValue: null,
    onRenameChange: vi.fn(),
    onRenameSubmit: vi.fn(),
    onRenameCancel: vi.fn(),
    onBeginRename: vi.fn(),
    onContextMenu: vi.fn(),
    ...overrides,
  }
}

function renderRenameRow(rename: PanelRenameProps) {
  act(() => {
    root.render(
      <TerminalPanelRow
        panel={{ id: 'p1', type: 'terminal', title: 'Terminal 1' }}
        indent={false}
        agentState={undefined}
        hasPorts={false}
        onClick={() => {}}
        rename={rename}
      />,
    )
  })
  return host
}

describe('panel-row rename wiring', () => {
  it('double-click on the label begins a panel rename', () => {
    const rename = makeRename()
    const el = renderRenameRow(rename)
    const label = el.querySelector('span.flex-1') as HTMLElement
    expect(label.textContent).toBe('Terminal 1')
    act(() => {
      label.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(rename.onBeginRename).toHaveBeenCalledTimes(1)
  })

  it('right-click routes to the panel context menu handler', () => {
    const rename = makeRename()
    const el = renderRenameRow(rename)
    const button = el.querySelector('[role="button"]') as HTMLElement
    act(() => {
      button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    })
    expect(rename.onContextMenu).toHaveBeenCalledTimes(1)
  })

  it('renders the inline input when renaming and commits on Enter', () => {
    const rename = makeRename({ renameValue: 'Terminal 1' })
    const el = renderRenameRow(rename)
    const input = el.querySelector('input') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(input.value).toBe('Terminal 1')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(rename.onRenameSubmit).toHaveBeenCalledTimes(1)
    expect(rename.onRenameCancel).not.toHaveBeenCalled()
  })

  it('the inline input is named for screen readers, and still names itself when the rename fails', () => {
    const el = renderRenameRow(makeRename({ renameValue: 'Terminal 1' }))
    const input = el.querySelector('input') as HTMLInputElement
    expect(input.getAttribute('aria-label')).toBe('Window name')
    const failed = renderRenameRow(makeRename({ renameValue: 'Terminal 1', error: 'Name taken' }))
    const failedInput = failed.querySelector('input') as HTMLInputElement
    expect(failedInput.getAttribute('aria-label')).toBe('Window name')
    expect(failedInput.getAttribute('aria-invalid')).toBe('true')
  })

  it('Escape cancels the inline rename', () => {
    const rename = makeRename({ renameValue: 'Terminal 1' })
    const el = renderRenameRow(rename)
    const input = el.querySelector('input') as HTMLInputElement
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(rename.onRenameCancel).toHaveBeenCalledTimes(1)
    expect(rename.onRenameSubmit).not.toHaveBeenCalled()
  })
})

// Middle-click closes the specific panel (mirrors the dock tab behavior),
// while other buttons must NOT close it (right-click opens the context menu).
describe('panel-row middle-click close', () => {
  function renderCloseRow(onClose: () => void) {
    act(() => {
      root.render(
        <TerminalPanelRow
          panel={{ id: 'p1', type: 'terminal', title: 'Terminal 1' }}
          indent={false}
          agentState={undefined}
          hasPorts={false}
          onClick={() => {}}
          onClose={onClose}
          rename={makeRename()}
        />,
      )
    })
    return host
  }

  it('middle-click (auxclick button 1) closes the row', () => {
    const onClose = vi.fn()
    const button = renderCloseRow(onClose).querySelector('[role="button"]') as HTMLElement
    act(() => {
      button.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('right-click (auxclick button 2) does NOT close the row', () => {
    const onClose = vi.fn()
    const button = renderCloseRow(onClose).querySelector('[role="button"]') as HTMLElement
    act(() => {
      button.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 2 }))
    })
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('state transitions render correctly', () => {
  it('full lifecycle: each re-render shows the right indicator', () => {
    const sequence: Array<{ state: AgentState | undefined; expectShimmer: boolean; expectAwait: boolean }> = [
      { state: undefined, expectShimmer: false, expectAwait: false },
      { state: 'waitingForInput', expectShimmer: false, expectAwait: true },
      { state: 'running', expectShimmer: false, expectAwait: false },
      { state: 'waitingForInput', expectShimmer: false, expectAwait: true },
      { state: 'running', expectShimmer: false, expectAwait: false },
      { state: 'finished', expectShimmer: false, expectAwait: false },
    ]

    for (const { state, expectShimmer, expectAwait } of sequence) {
      const el = renderRow(state)
      expect(hasShimmer(el)).toBe(expectShimmer)
      expect(hasAwaitIndicator(el)).toBe(expectAwait)
    }
  })
})

test('T-U-101 T-U-119 status takes the ports slot and settled/aborted rows have no dot', () => {
  for (const state of ['running', 'waitingForInput', 'failed', 'waitingOnSubAgents'] as const) {
    const el = renderRow(state, true)
    expect(el.querySelectorAll('[data-agent-status]')).toHaveLength(1)
    expect(el.querySelector('.bg-muted.opacity-50')).toBeNull()
    expect(hasShimmer(el)).toBe(false)
  }
  for (const state of ['finished', 'notRunning'] as const) expect(renderRow(state).querySelector('[data-agent-status]')).toBeNull()
  expect(renderRow('notRunning', true).querySelector('.bg-muted.opacity-50')).not.toBeNull()
})
test('T-I-031 hovering an awaiting window replaces its dot with a dismiss click; idle rows have none', async () => {
  const { useInterruptStore } = await import('../interrupts/interruptStore')
  const needsYouDismiss = vi.fn().mockResolvedValue({ seen: [], failed: ['question'] })
  Object.assign(window, { electronAPI: { needsYouDismiss } })
  useInterruptStore.setState({ pending: [] })
  const row = renderRow('waitingForInput').querySelector<HTMLElement>('[role="button"]')!
  expect(row.querySelector('[data-window-needs-dismiss]')).toBeNull()
  act(() => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  const dismiss = row.querySelector<HTMLButtonElement>('[data-window-needs-dismiss]')!
  expect(row.querySelector('[data-agent-status="needs-input"]')).toBeNull()
  await act(async () => dismiss.click())
  expect(needsYouDismiss).toHaveBeenCalledExactlyOnceWith('p1')
  act(() => row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
  renderRow('notRunning')
  act(() => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  expect(row.querySelector('[data-window-needs-dismiss]')).toBeNull()
})

// Video Support Test Plan §4.2.1 (REQ-003, Build Spec C-1): a media file's row
// in the Windows list shows the same glyph as its tab.
describe('media panel row glyph', () => {
  const glyphOf = (panel: { id: string; type: 'document' | 'terminal'; title: string; filePath?: string }) => {
    act(() => {
      root.render(<TerminalPanelRow panel={panel} indent={false} agentState={undefined} hasPorts={false} onClick={() => {}} />)
    })
    return host.querySelector('svg')!.innerHTML
  }
  const plain = (Icon: React.ComponentType) => {
    const box = document.createElement('div')
    const r = createRoot(box)
    act(() => { r.render(<Icon />) })
    const html = box.querySelector('svg')!.innerHTML
    act(() => { r.unmount() })
    return html
  }

  it('T-I-001 a video row shows FileVideo, an audio row FileAudio, and a PDF row the document glyph', async () => {
    const { FileVideo, FileAudio, FileDoc } = await import('@phosphor-icons/react')
    expect(glyphOf({ id: 'v', type: 'document', title: 'colors.mp4', filePath: '/ws/rec/colors.mp4' })).toBe(plain(FileVideo))
    expect(glyphOf({ id: 'a', type: 'document', title: 'tone.m4a', filePath: '/ws/rec/tone.m4a' })).toBe(plain(FileAudio))
    expect(glyphOf({ id: 'd', type: 'document', title: 'a.pdf', filePath: '/ws/a.pdf' })).toBe(plain(FileDoc))
  })
})
