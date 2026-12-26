// =============================================================================
// The Workspace Chooser's list, worked out from what main sent (Remote Works
// Like Local REQ-021 to REQ-026; Build Spec C-31): its groups and rows, which
// rows start ticked, the cap, what opening sends. Pure, so it is tested alone.
// =============================================================================

import type { ChooserData, HistoryCanvas, OpenEntry, SavedSession } from '../../shared/workspaceChooser'
import { MAX_OPEN_WORKSPACES } from '../../shared/workspaceChooser'
import { parseLocator } from '../../shared/runtimeLocator'

export type ChooserMode = 'launch' | 'mid-session'

export interface ChooserRowModel {
  /** Stable across refreshes: the workspace's root, or its server and folder. */
  key: string
  kind: 'local' | 'server'
  name: string
  /** A server workspace's server, named as typed. */
  server?: string
  canvases: HistoryCanvas[]
  /** The canvas it opens on unless another is picked: the one last showing. */
  canvas?: string
  /** Open now in a window (mid-session, the "Open now" group; at launch, another
   *  window's): not tickable; choosing it goes to that window (REQ-026 AC5). */
  open: boolean
  /** Open in this window (mid-session): choosing it shows it here. */
  viewCount?: number
  openHere?: boolean
  /** What opening it sends (its canvas added at the time). */
  entry: OpenEntry
  /** What Remove from list takes away. */
  remove: { kind: 'history'; rootPath: string } | { kind: 'server'; serverId: string; folder: string }
  /** The workspace's root when known here. */
  rootPath?: string
}

export type ChooserGroupId = 'previous' | 'open-now' | 'earlier' | `server:${string}`

export interface ChooserGroupModel {
  id: ChooserGroupId
  /** A server group's server, named as typed (other groups are named by id). */
  server?: string
  /** A server group's record. */
  serverId?: string
  rows: ChooserRowModel[]
}

function folderName(rootPath: string): string {
  const folder = parseLocator(rootPath).path.replace(/[\\/]+$/, '')
  return folder.split(/[\\/]/).pop() || folder
}

/** Every root a session holds, its windows in order. */
export function sessionRoots(session: SavedSession | undefined): string[] {
  return session ? [...new Set(session.windows.flatMap(window => window.workspaces))] : []
}

/** The groups the list shows (REQ-022 AC1; REQ-026 AC1): at launch the previous
 *  session's workspaces, then Earlier; mid-session what's open now, then Earlier;
 *  then each server's own workspaces not already shown, under its heading even when it
 *  has none (its … menu holds Forget; a server just added shows there, A9). At launch a
 *  workspace another window has open is marked open where it is listed (REQ-026 AC5). */
export function chooserGroups(data: ChooserData, mode: ChooserMode): ChooserGroupModel[] {
  const openRoots = [...new Set(data.open.map(item => item.rootPath))]
  const openElsewhere = new Set(openRoots)
  const historyRow = (rootPath: string, open: boolean): ChooserRowModel => {
    const known = data.history.find(entry => entry.rootPath === rootPath)
    // An open server workspace not yet in the history is still the server's (C-31).
    const server = known?.server ?? data.open.find(item => item.rootPath === rootPath)?.server
    const canvases = known?.canvases ?? []
    const canvas = known?.lastCanvas && canvases.some(item => item.id === known.lastCanvas || item.name === known.lastCanvas)
      ? known.lastCanvas
      : canvases[0]?.id ?? canvases[0]?.name
    return {
      key: rootPath,
      kind: known?.connection || server ? 'server' : 'local',
      name: known?.name || folderName(rootPath),
      ...(server ? { server } : {}),
      canvases,
      ...(canvas ? { canvas } : {}),
      open,
      ...(open ? { viewCount: data.open.find(item => item.rootPath === rootPath)?.viewCount } : {}),
      ...(open && data.open.some(item => item.rootPath === rootPath && item.thisWindow) ? { openHere: true } : {}),
      entry: { kind: 'history', rootPath },
      remove: { kind: 'history', rootPath },
      rootPath,
    }
  }
  const groups: ChooserGroupModel[] = []
  const shown = new Set<string>()
  if (mode === 'mid-session') {
    if (openRoots.length) groups.push({ id: 'open-now', rows: openRoots.map(root => historyRow(root, true)) })
    openRoots.forEach(root => shown.add(root))
  } else {
    const previous = sessionRoots(data.sessions[0])
    if (previous.length) groups.push({ id: 'previous', rows: previous.map(root => historyRow(root, openElsewhere.has(root))) })
    previous.forEach(root => shown.add(root))
    const remaining = openRoots.filter(root => !shown.has(root) && !data.history.some(entry => entry.rootPath === root))
    if (remaining.length) groups.push({ id: 'open-now', rows: remaining.map(root => historyRow(root, true)) })
    remaining.forEach(root => shown.add(root))
  }
  const earlier = data.history.filter(entry => !shown.has(entry.rootPath))
  if (earlier.length) groups.push({ id: 'earlier', rows: earlier.map(entry => historyRow(entry.rootPath, mode === 'launch' && openElsewhere.has(entry.rootPath))) })
  earlier.forEach(entry => shown.add(entry.rootPath))
  for (const server of data.servers) {
    // The same workspace open now (by its server and folder): listed once (REQ-022 AC1).
    const openAs = (folder: string) => data.open.find(item => item.serverId === server.id && item.folder === folder)
    const rows = server.workspaces
      .filter(item => !(item.known && shown.has(item.known)) && !shown.has(openAs(item.folder)?.rootPath ?? ''))
      .sort((a, b) => b.lastOpened - a.lastOpened)
      .map((item): ChooserRowModel => {
        // At launch, one another window has open is marked open here, and choosing it goes there (REQ-026 AC5).
        const elsewhere = openAs(item.folder)
        return {
          key: `server:${server.id}:${item.folder}`,
          kind: 'server',
          name: item.name || folderName(item.folder),
          server: server.label,
          canvases: item.canvases.map(name => ({ name })),
          ...(item.canvases[0] ? { canvas: item.canvases[0] } : {}),
          open: !!elsewhere,
          entry: elsewhere ? { kind: 'history', rootPath: elsewhere.rootPath } : { kind: 'server', serverId: server.id, folder: item.folder, name: item.name },
          remove: { kind: 'server', serverId: server.id, folder: item.folder },
          ...(elsewhere ? { rootPath: elsewhere.rootPath } : {}),
        }
      })
    groups.push({ id: `server:${server.id}`, server: server.label, serverId: server.id, rows })
  }
  return groups
}

/** The rows ticked when the chooser opens: at launch the previous session's (REQ-021 AC1),
 *  except one another window has open. */
export function initialTicks(groups: ChooserGroupModel[]): Set<string> {
  return new Set(groups.find(group => group.id === 'previous')?.rows.filter(row => !row.open).map(row => row.key) ?? [])
}

/** A saved session chosen from the heading's menu ticks exactly its workspaces (REQ-025 AC4). */
export function sessionTicks(groups: ChooserGroupModel[], session: SavedSession): Set<string> {
  const roots = new Set(sessionRoots(session))
  return new Set(groups.flatMap(group => group.rows).filter(row => !row.open && row.rootPath && roots.has(row.rootPath)).map(row => row.key))
}

/** At the cap (REQ-022 AC6): ticked plus open reach 10. */
export function atCap(ticked: number, openCount: number): boolean {
  return ticked + openCount >= MAX_OPEN_WORKSPACES
}

/** What opening sends: the ticked rows in list order, each with its canvas. */
export function openEntries(groups: ChooserGroupModel[], ticks: ReadonlySet<string>, canvases: ReadonlyMap<string, string>): OpenEntry[] {
  return groups.flatMap(group => group.rows)
    .filter(row => !row.open && ticks.has(row.key))
    .map(row => {
      const canvas = canvases.get(row.key) ?? row.canvas
      return row.canvases.length > 1 && canvas ? { ...row.entry, canvas } : row.entry
    })
}

/** The canvas a row shows by name (an id or a name). */
export function canvasName(row: ChooserRowModel, canvas: string | undefined): string | undefined {
  if (!canvas) return undefined
  return row.canvases.find(item => item.id === canvas || item.name === canvas)?.name
}

/** When a session was saved, as its menu names it (Build Spec C-34). */
export function sessionWhen(savedAt: number, now: number): { day: 'today' | 'yesterday' | 'date'; time: string; date: string } {
  const at = new Date(savedAt)
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const day = savedAt >= startOfToday ? 'today' : savedAt >= startOfToday - 86_400_000 ? 'yesterday' : 'date'
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(at)
  return { day, time, date }
}
