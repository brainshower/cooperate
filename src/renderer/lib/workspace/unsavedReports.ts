// =============================================================================
// This window's unsaved edits, told to main (Always-On Server Fixes REQ-017,
// GAP-039). For each workspace with a folder, the editor panels with unsaved
// edits here are sent whole when the folder is first seen (a reload replaces
// what the window sent before) and whenever they change: a save, a revert or a
// close takes a panel out, and a window with none left sends an empty list. Main keeps
// them per screen (this app's own folder) or tells the joined server, so the
// screen in control can ask before it closes a panel another screen has edits
// in. They are this screen's own and never part of the shared layout (GAP-037).
//
// A change of control (a join or a rejoin among them, Spec §7.4 rule 1) sends
// them again: a server that saw this screen go forgot what it had.
// =============================================================================

import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import type { PanelState } from '../../../shared/types'
import { useControlStore } from './workspaceControl'

/** The editor panels of `ws` with unsaved edits in this window, in a stable order. */
export function unsavedEditorIds(ws: { panels?: Record<string, PanelState | undefined> }): string[] {
  return Object.values(ws.panels ?? {})
    .filter((panel): panel is PanelState => panel?.type === 'editor' && !!panel.isDirty)
    .map(panel => panel.id)
    .sort()
}

/** Once per window: report this window's unsaved editors per workspace folder. */
export function installUnsavedReports(): () => void {
  const report = window.electronAPI?.controlUnsavedReport
  if (!report) return () => {}
  /** What was last sent, per folder (`rootPath`): the ids joined. Each folder is sent once
   *  when first seen, even with none: a reloaded window replaces what it reported before. */
  const sent = new Map<string, string>()
  const send = (rootPath: string, ids: string[], closed = false) => {
    if (closed) sent.delete(rootPath)
    else sent.set(rootPath, ids.join('\n'))
    report(rootPath, ids).catch((error: unknown) => log.warn('[unsaved] telling main this window\'s unsaved edits failed: %s', error))
  }
  const current = (): Map<string, string[]> => {
    const now = new Map<string, string[]>()
    for (const ws of useAppStore.getState().workspaces ?? []) {
      if (!ws.rootPath) continue
      now.set(ws.rootPath, [...(now.get(ws.rootPath) ?? []), ...unsavedEditorIds(ws)].sort())
    }
    return now
  }
  const look = () => {
    const now = current()
    for (const [rootPath, ids] of now) {
      if (sent.get(rootPath) !== ids.join('\n')) send(rootPath, ids)
    }
    // A workspace closed here: what it had goes.
    for (const [rootPath, ids] of [...sent]) {
      if (now.has(rootPath)) continue
      if (ids) send(rootPath, [], true)
      else sent.delete(rootPath)
    }
  }
  const stopApp = useAppStore.subscribe(look)
  let views = useControlStore.getState().views
  const stopControl = useControlStore.subscribe(state => {
    if (state.views === views) return
    const before = views
    views = state.views
    const now = current()
    for (const [rootPath, view] of Object.entries(state.views)) {
      if (view === before[rootPath]) continue
      const ids = now.get(rootPath)
      if (ids?.length) send(rootPath, ids)
    }
  })
  look()
  return () => { stopApp(); stopControl() }
}
