// T-U-23.3.32 — a saved joined workspace's panels name their files on its server after a
// restart, so an editor or viewer never asks this computer's disk for the server's file
// (Always-On Server Fixes REQ-009 AC3, GAP-047).
// Test Plan: always-on-server-fixes §4.6.2
import { describe, expect, it } from 'vitest'
import { remoteSnapshotWithNamedFiles } from './sessionSerialize'
import type { PanelState, SessionSnapshot } from '../../../shared/types'

const ROOT = 'cooperate-runtime://srv_abc/Users/someone/project'

function panel(id: string, filePath?: string): PanelState {
  return { id, type: 'editor', title: id, isDirty: false, ...(filePath ? { filePath } : {}) } as PanelState
}

function snapshot(rootPath: string, panels: Record<string, PanelState>): SessionSnapshot {
  return { rootPath, panels } as unknown as SessionSnapshot
}

describe('T-U-23.3.32 a restored joined workspace names its panels\' files on its server', () => {
  it('T-U-23.3.32 a bare server path under the folder becomes a locator on the server', () => {
    const out = remoteSnapshotWithNamedFiles(snapshot(ROOT, {
      a: panel('a', '/Users/someone/project/notes/note-1.md'),
      b: panel('b', '/Users/someone/project/sample.pdf'),
    }))
    expect(out.panels?.a.filePath).toBe(`${ROOT}/notes/note-1.md`)
    expect(out.panels?.b.filePath).toBe(`${ROOT}/sample.pdf`)
  })

  it('T-U-23.3.32 a locator, a panel with no file and the rest of the panel are kept as they are', () => {
    const named = panel('a', `${ROOT}/notes/note-1.md`)
    const terminal = { ...panel('t'), type: 'terminal' } as PanelState
    const input = snapshot(ROOT, { a: named, t: terminal })
    const out = remoteSnapshotWithNamedFiles(input)
    expect(out).toBe(input)
    expect(out.panels?.t).toBe(terminal)
  })

  it('T-U-23.3.32 a relative path is taken under the server folder', () => {
    const out = remoteSnapshotWithNamedFiles(snapshot(ROOT, { a: panel('a', 'notes/note-2.md') }))
    expect(out.panels?.a.filePath).toBe(`${ROOT}/notes/note-2.md`)
  })

  it('T-U-23.3.32 a local workspace\'s snapshot is never changed', () => {
    const input = snapshot('/Users/someone/project', { a: panel('a', '/Users/someone/project/x.md') })
    expect(remoteSnapshotWithNamedFiles(input)).toBe(input)
  })
})
