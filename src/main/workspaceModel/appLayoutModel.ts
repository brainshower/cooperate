// =============================================================================
// The app's layout model (model.ts) and how windows reach it (Always-On Server
// REQ-019; Spec §7.3):
//   - a window of this app showing a local folder a screen joined sends its
//     changes here (`layoutApply`) and gets every change (`LIVE_LAYOUT_CHANGED`);
//   - a window of a joining app showing a joined workspace sends its changes to
//     the joined server app's `layout` service, and gets the server's changes
//     through joinedServer.ts;
//   - `layoutSnapshot` gives either one the layout as the model holds it now.
// =============================================================================

import { ipcMain } from 'electron'
import { LIVE_LAYOUT_APPLY, LIVE_LAYOUT_CHANGED, LIVE_LAYOUT_SNAPSHOT } from '../../shared/ipc-channels'
import { isLayoutIntent, type LayoutChangeEvent, type LayoutIntent, type LayoutSnapshotAnswer } from '../../shared/layoutIntents'
import { isLocalLocator, parseLocator } from '../../shared/runtimeLocator'
import { updateWorkspaceFromModel } from '../projectWorkspaceStore'
import { broadcastToAll, getWindowType, windowFromEvent } from '../windowRegistry'
import { getWindowPanels } from '../windowPanels'
import { mainWindowOwnsRoot, workspaceUsingRoot } from '../workspaceManager'
import log from '../logger'
import { createLayoutModel, type LayoutSnapshot } from './model'
import { isLayoutLive, markLayoutLive } from './liveFolders'
import { windowChangeOrigin } from './agentDrawing'
import { workspaceControl } from './appControl'
import { SERVER_SCREEN } from './control'

export const layoutModel = createLayoutModel({ update: updateWorkspaceFromModel }, log)

/** The folder is shown on a joined screen: from now on the model holds its layout
 *  live, and this app's windows are told to show it as a view (they ask for it). */
export function holdLayoutLive(folder: string): Promise<LayoutSnapshot> | undefined {
  if (!markLayoutLive(folder)) return undefined
  // The first hold takes the layout once (which repairs it if it must); the caller
  // that caused the hold gets that answer, so it knows of a repair it made (REQ-016).
  const first = layoutModel.snapshot(folder)
  void first.then(({ seq }) => {
    broadcastToAll(LIVE_LAYOUT_CHANGED, { rootPath: folder, seq, intents: [], origin: 'server', resync: true } satisfies LayoutChangeEvent)
  }).catch(error => log.warn('[layout] could not tell the windows of a live layout: %O', error))
  return first
}

/** A window of this app shows `folder` now: its workspace has panels in a main
 *  window (a workspace only listed in a window's sidebar has none yet). With none,
 *  a joined screen gives the model its layout when nothing is saved (REQ-019). */
export function windowShowsFolder(folder: string): boolean {
  const workspace = workspaceUsingRoot(folder)
  if (!workspace) return false
  return getWindowPanels().some(panel => panel.ownerWindowType === 'main' && panel.workspaceId === workspace.id)
}

/** Only well-formed intents travel on. */
export function checkedIntents(value: unknown): LayoutIntent[] | null {
  if (!Array.isArray(value) || !value.every(isLayoutIntent)) return null
  return value
}

let installed = false

export function registerLiveLayoutHandlers(): void {
  if (installed) return
  installed = true
  // This app's windows see every change of a folder held live.
  layoutModel.subscribe(change => {
    if (!isLayoutLive(change.folder)) return
    broadcastToAll(LIVE_LAYOUT_CHANGED, { rootPath: change.folder, seq: change.seq, intents: change.intents, origin: change.origin } satisfies LayoutChangeEvent)
  })

  ipcMain.handle(LIVE_LAYOUT_SNAPSHOT, async (_event, rootPath: unknown): Promise<LayoutSnapshotAnswer> => {
    if (typeof rootPath !== 'string' || !rootPath) return { live: false }
    if (isLocalLocator(rootPath)) {
      if (!isLayoutLive(rootPath)) return { live: false }
      return { live: true, ...await layoutModel.snapshot(rootPath) }
    }
    const joined = await joinedLayout(rootPath)
    if (!joined) return { live: false }
    const snap = await joined.call('snapshot', []) as { layout: unknown; seq: unknown; seedHere?: unknown; repaired?: unknown } | null
    if (!snap || typeof snap.seq !== 'number') return { live: false }
    return { live: true, layout: (snap.layout ?? null) as never, seq: snap.seq, ...(snap.seedHere === true && !snap.layout ? { seedHere: true as const } : {}), ...(snap.repaired === true ? { repaired: true as const } : {}) }
  })

  ipcMain.handle(LIVE_LAYOUT_APPLY, async (event, rootPath: unknown, given: unknown, viewId: unknown, onlyIfEmpty: unknown, by: unknown, baseSeq: unknown): Promise<number | null> => {
    if (baseSeq !== undefined && (typeof baseSeq !== 'number' || !Number.isSafeInteger(baseSeq))) return null
    const intents = checkedIntents(given)
    if (typeof rootPath !== 'string' || !intents || typeof viewId !== 'string') return null
    const win = windowFromEvent(event)
    if (win && getWindowType(win.id) === 'main' && !mainWindowOwnsRoot(win.id, rootPath)) return null
    if (isLocalLocator(rootPath)) {
      if (!isLayoutLive(rootPath)) return null
      const allowed = workspaceControl.allows(rootPath, SERVER_SCREEN) || (by === 'handover' && workspaceControl.handOver(rootPath, SERVER_SCREEN))
      const origin = windowChangeOrigin(viewId, by, event.sender.id, allowed, Date.now(), rootPath)
      if (!origin) return null
      return layoutModel.apply(rootPath, intents, origin, { onlyIfEmpty: onlyIfEmpty === true, baseSeq })
    }
    const joined = await joinedLayout(rootPath)
    if (!joined) return null
    if (!joined.sections && intents.some(i => i.op === 'sections.set')) return null
    const seq = await joined.call('apply', [intents, viewId, onlyIfEmpty === true, by, baseSeq])
    return typeof seq === 'number' ? seq : null
  })
}

/** The joined server app holding `rootPath`'s layout, when it does (feature `serve.layout`). */
async function joinedLayout(rootPath: string): Promise<{ sections: boolean; call(method: string, args: unknown[]): Promise<unknown> } | null> {
  const { joinedServeFor, callServer, servesLayout, servesSections } = await import('../serve/joinedServer')
  const workspace = workspaceUsingRoot(rootPath)
  if (!workspace || !servesLayout(parseLocator(rootPath).runtimeId)) return null
  const joined = joinedServeFor(workspace.id)
  if (!joined) return null
  return { sections: servesSections(parseLocator(rootPath).runtimeId), call: (method, args) => callServer(joined, 'layout', method, args) }
}
