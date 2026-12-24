// jsdom: the pinned readout across remounts (REQ-028 AC3/AC6/AC8).
// What a panel shows, and since when, is keyed by panel id in the
// capture store, so a remount — workspace switch, dock move — shows a capture
// taken while the panel was unmounted, while a restored panel still starts in
// the no-capture-yet state.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CaptureRecord } from '../../shared/contextCapture'
import type { PanelState, WorkspaceState } from '../../shared/types'
import { adoptPinnedRecord, forgetPinnedPanel, pinnedRecordFor, resetPinnedReadouts, shownPinnedRecord, useCaptureStore } from '../context/captureStore'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import ContextReadoutPanel from './ContextReadoutPanel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialAppState = useAppStore.getState()
let host: HTMLDivElement
let root: Root

function record(seq: number, label: string): CaptureRecord {
  return {
    envelope: {
      capturedAt: '2026-09-22T10:00:00.000Z',
      path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'terminal', id: `t-${seq}`, label, detail: { truncated: false } }],
      rendering: { windowId: 3, panel: { id: `t-${seq}`, type: 'terminal' }, location: null },
    },
    seq, source: 'readout', assemblyMs: 1, windowId: 3, readoutFocused: false,
  }
}

function workspaceWith(panels: Record<string, PanelState>): WorkspaceState {
  return { id: 'ws', name: 'Cate', color: '#000', rootPath: '/ws', panels } as WorkspaceState
}

const pinnedPanel: PanelState = { id: 'cr-1', type: 'contextReadout', title: 'Context Capture', isDirty: false, owner: null, creatorActorId: 'human:me' }

function mount(): void { act(() => { root.render(<ContextReadoutPanel panelId="cr-1" workspaceId="ws" />) }) }
function unmount(): void { act(() => { root.unmount() }); root = createRoot(host) }
function shownSeq(): number | null {
  const json = host.querySelector('[data-testid="context-readout-json"]')?.textContent
  if (!json) return null
  return (JSON.parse(json) as CaptureRecord['envelope']).rendering.panel?.id === undefined ? null : Number(String((JSON.parse(json) as CaptureRecord['envelope']).rendering.panel!.id).replace('t-', ''))
}
function statement(): string | null { return host.querySelector('[data-testid="context-statement"]')?.getAttribute('data-statement') ?? null }

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  useSettingsStore.setState({ customShortcuts: {} })
  useCaptureStore.setState({ lastRecord: null, floating: null, generation: 0 })
  resetPinnedReadouts()
  useAppStore.setState({ workspaces: [workspaceWith({ 'cr-1': pinnedPanel })], selectedWorkspaceId: 'ws' })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {}
})
afterEach(() => { act(() => root.unmount()); host.remove(); useAppStore.setState(initialAppState, true) })

describe('ContextReadoutPanel across remounts', () => {
  it('a pinned panel remounted after a capture taken while it was unmounted shows that capture', () => {
    const first = record(1, 'first')
    useCaptureStore.getState().seen(first)
    adoptPinnedRecord('cr-1', first)
    mount()
    expect(shownSeq()).toBe(1)

    // Unmounted (workspace switch); a second capture lands; remounted.
    unmount()
    useCaptureStore.getState().seen(record(2, 'second'))
    mount()
    expect(shownSeq()).toBe(2)
    expect(statement()).not.toBe('no-capture')
    // A further capture while mounted shows too (AC6).
    act(() => { useCaptureStore.getState().seen(record(3, 'third')) })
    expect(shownSeq()).toBe(3)
  })

  it('a restored panel (no adoption) shows no capture yet although the window has a last capture, then a capture taken while it is unmounted', () => {
    useCaptureStore.getState().seen(record(1, 'older'))
    mount()
    expect(statement()).toBe('no-capture')
    unmount()
    useCaptureStore.getState().seen(record(2, 'while away'))
    mount()
    expect(shownSeq()).toBe(2)
  })

  it('closing the panel forgets it: the same id restored later starts in the no-capture state, not with the window\'s last capture (AC8)', () => {
    const first = record(1, 'first')
    useCaptureStore.getState().seen(first)
    adoptPinnedRecord('cr-1', first)
    mount()
    expect(shownSeq()).toBe(1)
    // The panel is removed from the workspace, then the component unmounts.
    act(() => { useAppStore.setState({ workspaces: [workspaceWith({})] }) })
    unmount()
    expect(shownPinnedRecord('cr-1')).toBeNull()
    // Restored by a layout load with the same id.
    act(() => { useAppStore.setState({ workspaces: [workspaceWith({ 'cr-1': pinnedPanel })] }) })
    mount()
    expect(statement()).toBe('no-capture')
    act(() => { useCaptureStore.getState().seen(record(2, 'next')) })
    expect(shownSeq()).toBe(2)
  })

  it('pinnedRecordFor marks a panel\'s appearance once and keeps it across calls; forget clears it', () => {
    useCaptureStore.getState().seen(record(1, 'older'))
    expect(pinnedRecordFor('cr-9')).toBeNull()
    expect(pinnedRecordFor('cr-9')).toBeNull()
    useCaptureStore.getState().seen(record(2, 'newer'))
    expect(pinnedRecordFor('cr-9')?.seq).toBe(2)
    expect(shownPinnedRecord('cr-9')?.seq).toBe(2)
    forgetPinnedPanel('cr-9')
    expect(shownPinnedRecord('cr-9')).toBeNull()
    // Appears again at generation 2: the seq-2 record is not "next".
    expect(pinnedRecordFor('cr-9')).toBeNull()
    // Adoption (a detach landing in another window) seeds the shown record.
    adoptPinnedRecord('cr-9', record(2, 'newer'))
    expect(pinnedRecordFor('cr-9')?.seq).toBe(2)
  })
})
