import type { ElectronApplication, Page } from 'playwright'
import type { AccessEvent, AgentOverview, FileEntry, ResourceEntry } from '../../src/shared/agentOverview'

export const relationChord = process.platform === 'darwin' ? 'Meta+Control+r' : 'Control+Alt+r'
export const relations = (page: Page) => page.evaluate(() => window.__cateE2E!.relations())
export const openView = (page: Page) => page.keyboard.press(relationChord)
/** Distinct agent colours from the accent palette, so tests can tell pulses apart. */
export const AGENT_COLORS = ['#5b8ad6', '#c86464', '#d48a4c', '#5aa86e', '#a874c8'] as const
export function overview(id: string, panelId: string, workspaceId: string, patch: Partial<AgentOverview> = {}, color: string = AGENT_COLORS[0]): AgentOverview {
  return { actor: { id, name: id, panelId, workspaceId, host: 'pi', color }, status: 'idle', goal: null, activity: null, activityKind: null,
    since: '', stalled: false, stats: { models: [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: '' }, subAgents: [], resources: [], files: [], ...patch }
}
export function resource(panelId: string, patch: Partial<ResourceEntry> = {}): ResourceEntry {
  return { key: `panel:${panelId}`, panelId, type: 'browser', name: panelId, access: 'read', lastAt: '', open: true, history: [], ...patch }
}
export function file(path: string, patch: Partial<FileEntry> = {}): FileEntry {
  return { path, marker: 'read', writeDeleted: false, lastAt: '', history: [], ...patch }
}
const snapshots = new WeakMap<ElectronApplication, AgentOverview[]>()
/** Own synthetic overview broadcasts for this fixture; all other IPC remains real. */
export async function injectOverviews(app: ElectronApplication, workspaceId: string, overviews: AgentOverview[]) {
  snapshots.set(app, structuredClone(overviews))
  await app.evaluate(({ BrowserWindow }, payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const contents = win.webContents as typeof win.webContents & { relationSend?: typeof win.webContents.send }
      if (!contents.relationSend) {
        contents.relationSend = contents.send.bind(contents)
        contents.send = (channel, ...args) => { if (channel !== 'agentOverview:changed') contents.relationSend!(channel, ...args) }
      }
      contents.relationSend('agentOverview:changed', payload)
    }
  }, { workspaceId, overviews })
}
export async function setLive(app: ElectronApplication, workspaceId: string, actorId: string, entryKey: string, kind: ResourceEntry['live'] | FileEntry['live']) {
  const list = snapshots.get(app)
  const actor = list?.find(item => item.actor.id === actorId)
  if (!list || !actor) throw new Error(`Unknown fixture actor ${actorId}`)
  const entry = actor.resources.find(item => item.key === entryKey) ?? actor.files.find(item => item.path === entryKey)
  if (!entry) throw new Error(`Unknown fixture entry ${entryKey}`)
  entry.live = kind as ResourceEntry['live']
  await injectOverviews(app, workspaceId, list)
}
let accessClock = 0
/** Amendment A1: record one new access on a fixture entry (newest first, at most 5,
 *  as main records them) and re-send. A new history event is what sends a pulse. */
export async function addAccess(app: ElectronApplication, workspaceId: string, actorId: string, entryKey: string, kind: AccessEvent['kind']) {
  const list = snapshots.get(app)
  const actor = list?.find(item => item.actor.id === actorId)
  if (!list || !actor) throw new Error(`Unknown fixture actor ${actorId}`)
  const entry = actor.resources.find(item => item.key === entryKey) ?? actor.files.find(item => item.path === entryKey)
  if (!entry) throw new Error(`Unknown fixture entry ${entryKey}`)
  // Recorded now, as main records it: only recent activity pulses. The clock keeps ids distinct.
  entry.history = [{ kind, at: new Date(Date.now() + ++accessClock).toISOString(), via: { tool: 'test' } }, ...entry.history].slice(0, 5)
  await injectOverviews(app, workspaceId, list)
}
export const pulsesOf = async (page: Page) => (await relations(page))?.pulses ?? []
