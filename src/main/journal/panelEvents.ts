import { randomUUID } from 'node:crypto'
import type { WindowPanelInfo } from '../../shared/types'
import type { JournalInput } from './envelope'
import { journalBrowserHost } from './browserHost'
import type { PanelCloser } from './panelClosers'

interface PanelSnapshot {
  span?: string
  panel: WindowPanelInfo
  server?: string
  title: { written: string }
}

export class PanelJournal {
  private previous = new Map<string, PanelSnapshot>()
  private pendingFocus = new Map<string, ReturnType<typeof setTimeout>>()
  private pendingEditorTitle = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly serverFor: (workspaceId: string) => string | undefined = () => undefined,
    private readonly closerFor: (panel: WindowPanelInfo) => PanelCloser = () => ({ by: 'unknown' }),
  ) {}

  update(panels: WindowPanelInfo[], write: (input: JournalInput) => unknown) {
    const next = new Map<string, PanelSnapshot>()
    for (const panel of panels) {
      const key = panel.workspaceId + '\0' + panel.panelId
      const prev = this.previous.get(key)
      const span = prev ? prev.span : 'spn_' + randomUUID()
      const server = this.serverFor(panel.workspaceId) ?? prev?.server
      const context = { ws: panel.workspaceId, panel: panel.panelId, srcTs: panel.reportedAt, data: { type: panel.type, ...(server && { server }) } }
      const title = panel.type === 'browser' ? journalBrowserHost(panel.url) : panel.title
      const trackedTitle = prev?.title ?? { written: title }
      if (!prev) write({ ...context, kind: 'panel.open', span, data: { ...context.data, title } })
      else {
        const from = trackedTitle.written
        const goal = panel.type === 'cateAgent' ? (panel.goal ?? '') : undefined
        const goalFrom = panel.type === 'cateAgent' ? (prev.panel.goal ?? '') : undefined
        if (from !== title || goal !== goalFrom) {
          const rename = () => {
            trackedTitle.written = title
            write({
              ...context, kind: 'panel.rename', parent: span,
              data: { ...context.data, from, title, ...(goal !== goalFrom && { goal, goalFrom }) }
            })
          }
          const dirtyMarker = /\s•\s*$/
          if (panel.type === 'editor' && from.replace(dirtyMarker, '') === title.replace(dirtyMarker, '')) {
            if (title !== prev.panel.title) {
              this.cancelEditorTitle(key)
              this.pendingEditorTitle.set(key, setTimeout(() => {
                this.pendingEditorTitle.delete(key)
                rename()
              }, 500))
            }
          } else {
            this.cancelEditorTitle(key)
            rename()
          }
        } else this.cancelEditorTitle(key)
        const movedWindow = prev.panel.ownerWindowId !== panel.ownerWindowId
        const movedZone = prev.panel.dockZone !== panel.dockZone || prev.panel.parentCanvasId !== panel.parentCanvasId
        if (movedWindow || movedZone) write({
          ...context, kind: 'panel.move', parent: span,
          data: { ...context.data, to: movedWindow ? String(panel.ownerWindowId) : panel.dockZone ?? panel.parentCanvasId ?? 'workspace' }
        })
      }
      if (panel.focused && !prev?.panel.focused) {
        const srcTs = panel.reportedAt ?? new Date().toISOString()
        this.pendingFocus.set(key, setTimeout(() => {
          this.pendingFocus.delete(key)
          write({ ...context, kind: 'panel.focus', parent: span, srcTs })
        }, 500))
      }
      if (!panel.focused) this.cancelFocus(key)
      next.set(key, { span, panel, server, title: trackedTitle })
    }
    for (const [key, { span, panel, server }] of this.previous) {
      if (!next.has(key)) {
        this.cancelFocus(key)
        this.cancelEditorTitle(key)
        const closer = this.closerFor(panel)
        write({ kind: 'panel.close', parent: span, ws: panel.workspaceId, panel: panel.panelId, ...(closer.actor && { actor: closer.actor }),
          data: { type: panel.type, closedBy: closer.by, ...(server && { server }) } })
      }
    }
    this.previous = next
  }

  spanFor(workspaceId: string, panelId: string): string | undefined {
    return this.previous.get(workspaceId + '\0' + panelId)?.span
  }

  seed(panels: WindowPanelInfo[]) {
    this.reset()
    this.previous = new Map(panels.map(panel => [panel.workspaceId + '\0' + panel.panelId, {
      panel, server: this.serverFor(panel.workspaceId),
      title: { written: panel.type === 'browser' ? journalBrowserHost(panel.url) : panel.title }
    }]))
  }

  reset() {
    for (const key of this.pendingFocus.keys()) this.cancelFocus(key)
    for (const key of this.pendingEditorTitle.keys()) this.cancelEditorTitle(key)
    this.previous.clear()
  }

  private cancelEditorTitle(key: string) {
    clearTimeout(this.pendingEditorTitle.get(key))
    this.pendingEditorTitle.delete(key)
  }

  private cancelFocus(key: string) {
    clearTimeout(this.pendingFocus.get(key))
    this.pendingFocus.delete(key)
  }
}
