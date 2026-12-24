// @vitest-environment jsdom
// =============================================================================
// T-I-23.3.29 (part) — this window tells main which editors hold unsaved edits
// here (Always-On Server Fixes REQ-017, GAP-039): sent whole whenever it
// changes; a save or a revert (clean again) and a close take an editor out;
// each folder is sent once when first seen, even with none (a reloaded window
// replaces its old list); a change of control (a join
// or a rejoin) sends them again; a workspace closed here sends none.
// =============================================================================
// Test Plan: always-on-server-fixes §4.6.7

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import { useAppStore } from '../../stores/appStore'
import type { PanelState } from '../../../shared/types'
import { installUnsavedReports, unsavedEditorIds } from './unsavedReports'
import { resetWorkspaceControlForTests, useControlStore } from './workspaceControl'

const ROOT = 'cooperate-runtime://srv_made_up/tmp/unsaved-reports'
const OTHER = '/tmp/unsaved-reports-other'
const panel = (id: string, type: PanelState['type'], isDirty = false): PanelState => ({ id, type, title: id, isDirty, owner: null, creatorActorId: 'human:process' })

let reports: Array<[string, string[]]>
let stop: () => void = () => {}

beforeEach(() => {
  stop()
  resetWorkspaceControlForTests()
  reports = []
  useAppStore.setState({
    workspaces: [
      { id: 'ws-a', name: 'A', color: '', rootPath: ROOT, panels: { ed: panel('ed', 'editor'), ed2: panel('ed2', 'editor'), term: panel('term', 'terminal') } },
      { id: 'ws-b', name: 'B', color: '', rootPath: OTHER, panels: { other: panel('other', 'editor') } },
    ],
    selectedWorkspaceId: 'ws-a',
  } as never)
  ;(globalThis as unknown as { window: { electronAPI?: unknown } }).window.electronAPI = {
    controlUnsavedReport: vi.fn(async (rootPath: string, ids: string[]) => { reports.push([rootPath, ids]) }),
  }
  stop = installUnsavedReports()
  // Each folder once at the start, with none unsaved (what a reload replaces).
  expect(reports).toEqual([[ROOT, []], [OTHER, []]])
  reports = []
})

const dirty = (workspaceId: string, panelId: string, value: boolean) => useAppStore.getState().setPanelDirty(workspaceId, panelId, value)

describe('T-I-23.3.29 this window\'s unsaved editors, told to main', () => {
  it('no change: nothing more is sent; an edit sends the editor, a second adds to it; a terminal never counts', () => {
    expect(reports).toEqual([])
    dirty('ws-a', 'ed', true)
    expect(reports).toEqual([[ROOT, ['ed']]])
    dirty('ws-a', 'ed2', true)
    dirty('ws-a', 'term', true)
    expect(reports).toEqual([[ROOT, ['ed']], [ROOT, ['ed', 'ed2']]])
  })

  it('saved or reverted (clean again), and closed: each takes the editor out, down to an empty list', () => {
    dirty('ws-a', 'ed', true)
    dirty('ws-a', 'ed2', true)
    dirty('ws-a', 'ed', false)
    expect(reports.at(-1)).toEqual([ROOT, ['ed2']])
    useAppStore.getState().removePanelRecord('ws-a', 'ed2')
    expect(reports.at(-1)).toEqual([ROOT, []])
  })

  it('each folder on its own: another workspace\'s edits are sent for its folder', () => {
    dirty('ws-b', 'other', true)
    dirty('ws-a', 'ed', true)
    expect(reports).toEqual([[OTHER, ['other']], [ROOT, ['ed']]])
  })

  it('a change of control (a join or a rejoin) sends them again; a folder with none sends nothing', () => {
    dirty('ws-a', 'ed', true)
    reports = []
    useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
    useControlStore.getState().set(OTHER, { inControl: true, holderName: null, lost: false })
    expect(reports).toEqual([[ROOT, ['ed']]])
  })

  it('a workspace closed here: its folder is sent an empty list, once', () => {
    dirty('ws-b', 'other', true)
    useAppStore.setState(state => ({ workspaces: state.workspaces.filter(w => w.id !== 'ws-b') }))
    expect(reports.at(-1)).toEqual([OTHER, []])
    const count = reports.length
    dirty('ws-a', 'term', true)
    expect(reports, 'nothing more for the closed folder').toHaveLength(count)
  })

  it('a window whose main has no report (an older build) does nothing', () => {
    stop()
    ;(globalThis as unknown as { window: { electronAPI?: unknown } }).window.electronAPI = {}
    stop = installUnsavedReports()
    reports = []
    dirty('ws-a', 'ed', true)
    expect(reports).toEqual([])
    expect(unsavedEditorIds(useAppStore.getState().getWorkspace('ws-a')!)).toEqual(['ed'])
  })
})
