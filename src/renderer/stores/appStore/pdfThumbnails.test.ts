// @vitest-environment jsdom
// PDF Thumbnails Test Plan §4.1.7 — the panel-slice setter (Spec §6.1.7, REQ-007 AC2, AC5).
import { describe, expect, it } from 'vitest'
import type { PanelState } from '../../../shared/types'
import { useAppStore } from './index'

function pdfPanel(id: string, extra: Partial<PanelState> = {}): PanelState {
  return { id, type: 'document', title: 'deck.pdf', isDirty: false, owner: null, creatorActorId: 'human:test', filePath: `/tmp/${id}.pdf`, documentType: 'pdf', ...extra }
}

describe('setPanelPdfThumbnails (REQ-007)', () => {
  it('T-U-011 writes only its own panel; other fields and other panels are untouched', () => {
    const ws = `pdf-ws-${Math.random()}`
    useAppStore.setState({ selectedWorkspaceId: ws, workspaces: [{ id: ws, name: 'W', color: '', rootPath: '/tmp', worktrees: [], panels: { a: pdfPanel('a', { initialPage: 3 }), b: pdfPanel('b', { pdfThumbnails: 'hidden', pdfThumbnailsWidth: 120 }) } }] } as never)
    useAppStore.getState().setPanelPdfThumbnails(ws, 'a', { pdfThumbnails: 'docked', pdfThumbnailsWidth: 240 })
    const panels = useAppStore.getState().workspaces.find(w => w.id === ws)!.panels
    expect(panels.a).toMatchObject({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 240, initialPage: 3 })
    expect(panels.b).toMatchObject({ pdfThumbnails: 'hidden', pdfThumbnailsWidth: 120 })
    useAppStore.getState().setPanelPdfThumbnails(ws, 'a', { pdfThumbnailsWidth: 200 })
    expect(useAppStore.getState().workspaces.find(w => w.id === ws)!.panels.a).toMatchObject({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 200 })
    // An unknown panel is a no-op, not a crash.
    expect(() => useAppStore.getState().setPanelPdfThumbnails(ws, 'missing', { pdfThumbnails: 'hidden' })).not.toThrow()
    expect(useAppStore.getState().workspaces.find(w => w.id === ws)!.panels.missing).toBeUndefined()
  })
})
