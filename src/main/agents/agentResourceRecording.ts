import type { Actor, WindowPanelInfo } from '../../shared/types'
import type { ResourceEntry } from '../../shared/agentOverview'
import { parseLocator, formatLocator, isRuntimeLocator } from '../../shared/runtimeLocator'
import { getWorkspaceInfo } from '../workspaceManager'
import { getWindowPanels } from '../windowPanels'
import { agentHistory } from './agentHistoryRuntime'
import log from '../logger'
import { resourceAccess } from './agentResourceAccess'

const AUTH_CODES = new Set([
  'paused', 'disabled', 'scope-denied', 'not-enabled', 'first-party-only',
  'no-such-panel', 'no-claim', 'panel-not-owned', 'panel-shared', 'claim-held-by-human',
  'owner-only', 'not-participant', 'not-card-holder', 'human-only',
  'no-such-board', 'no-such-map', 'consent-denied', 'close-cancelled',
])

/** Authorization failures are excluded from access history. */
export function isAuthorizationRefusal(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const record = result as { code?: unknown; error?: unknown }
  const code = typeof record.code === 'string' ? record.code : typeof record.error === 'string' ? record.error : ''
  return AUTH_CODES.has(code) || code.startsWith('cli-disabled:') || code.startsWith('panel-') && code.includes('denied')
}

/** The surfaces a chat works with that outlive their panels. An artifact is
 *  recorded when the chat creates, opens or shows it (Artifacts REQ-017). */
export type ResourceSurface = 'board' | 'map' | 'artifact' | 'instance'

/** The dispatcher calls start only after the relevant host authorization gate. */
function createRecording(actor: Actor | undefined, workspaceId: string, method: string, raw: unknown) {
  const enabled = !!actor && (actor.host === 'pi' || typeof actor.id === 'string' && actor.id.startsWith('cate-agent:'))
  const access = resourceAccess(method, raw)
  const args = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  function via(name?: string) {
    let detail = name
    if (method.startsWith('cate.terminal.')) detail = typeof args.text === 'string' ? args.text : typeof args.key === 'string' ? args.key : undefined
    else if (method.startsWith('cate.browser.') && typeof args.url === 'string') {
      try { detail = new URL(args.url).host } catch { detail = undefined }
    }
    return { tool: method, ...(detail ? { detail: [...detail].slice(0, 60).join('') } : {}) }
  }
  const finishes: Array<ReturnType<typeof agentHistory.resource>> = []
  const started = new Map<string, string | undefined>()
  const resourceFilePath = (value: string) => isRuntimeLocator(value) ? value
    : formatLocator({ runtimeId: parseLocator(getWorkspaceInfo(workspaceId)?.rootPath ?? '').runtimeId, path: value })
  const panelTarget = (panel: WindowPanelInfo): Pick<ResourceEntry, 'key' | 'panelId' | 'filePath' | 'type' | 'name' | 'open'> =>
    ({ key: panel.type === 'kanban' && panel.boardId ? `board:${panel.boardId}` : panel.type === 'map' && panel.mapId ? `map:${panel.mapId}` : panel.type === 'artifact' && panel.artifactId ? `artifact:${panel.artifactId}` : panel.type === 'extension' && panel.extensionItemId ? `instance:${panel.extensionItemId}` : `panel:${panel.panelId}`, panelId: panel.panelId, type: panel.type, name: panel.title, open: true, ...((panel.type === 'editor' || panel.type === 'document') && panel.filePath ? { filePath: resourceFilePath(panel.filePath) } : {}) })
  function start(target: Pick<ResourceEntry, 'key' | 'panelId' | 'filePath' | 'type' | 'name' | 'open'>, kind = access) {
    if (!enabled || started.has(target.key)) return
    started.set(target.key, target.panelId)
    finishes.push(agentHistory.resource(actor!.id, target, kind, via(target.type === 'kanban' || target.type === 'map' || target.type === 'artifact' || target.type === 'extension' ? target.name : undefined)))
  }
  return {
    enabled,
    startPanel(panelId: string) {
      const panel = getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
      if (panel) start(panelTarget(panel))
    },
    startSurface(kind: ResourceSurface, value: { id: string; name: string }) {
      const panel = getWindowPanels().find(panel => panel.workspaceId === workspaceId && (kind === 'board' ? panel.boardId : kind === 'map' ? panel.mapId : kind === 'artifact' ? panel.artifactId : panel.extensionItemId) === value.id)
      start({ key: `${kind}:${value.id}`, panelId: panel?.panelId, type: kind === 'board' ? 'kanban' : kind === 'instance' ? 'extension' : kind, name: value.name, open: !!panel })
    },
    finish(result: unknown) {
      if (!enabled) return
      const denied = isAuthorizationRefusal(result) || (!!result && typeof result === 'object' && ((result as { ok?: boolean }).ok === false || typeof (result as { error?: unknown }).error === 'string'))
      // Each live marker clears independently: one faulty finisher must not strand the rest.
      for (const finish of finishes) {
        try { if (denied) finish.cancel(); else finish() } catch (error) { log.warn('Agent resource finish failed for %s: %O', method, error) }
      }
      if (denied) return
      const response = result as { panelId?: string; board?: { id: string; name: string }; map?: { id: string; name: string }; panels?: WindowPanelInfo[]; sourcePath?: string; format?: string; metadata?: { sourcePath?: unknown } } | undefined
      if (method === 'cate.panel.close' && started.size) {
        for (const panelId of started.values()) {
          if (panelId && !getWindowPanels().some(panel => panel.panelId === panelId)) agentHistory.closePanel(panelId, via())
        }
      }
      if (response?.panelId && !started.size) {
        const panel = getWindowPanels().find(panel => panel.panelId === response.panelId)
        if (panel) agentHistory.resource(actor!.id, panelTarget(panel), access, via())()
      }
      for (const kind of ['board', 'map'] as const) if (response?.[kind]?.id && !started.size) {
        const value = response[kind]!
        agentHistory.resource(actor!.id, { key: `${kind}:${value.id}`, type: kind === 'board' ? 'kanban' : 'map', name: value.name, open: false }, access, via(value.name))()
      }
      // Phase 12.1 W4: a read and an outline both put the document's content
      // into context, so both record it. A search never does: a file it finds
      // appears only once the agent reads or outlines it.
      const documentPath = method === 'cate.workspace.read' ? response?.sourcePath
        : method === 'cate.workspace.outline' ? response?.metadata?.sourcePath : undefined
      // A chat read (format `chat`) is not a file: it never joins the files list.
      if (typeof documentPath === 'string' && response?.format !== 'chat') {
        agentHistory.file(actor!.id, parseLocator(documentPath).path, 'read', true, via())()
      }
    },
  }
}

/** A recording fault must never replace a host result or prevent dispatch. */
export function createResourceRecording(actor: Actor | undefined, workspaceId: string, method: string, raw: unknown) {
  const safe = (action: () => void) => {
    try { action() } catch (error) { log.warn('Agent resource recording failed for %s: %O', method, error) }
  }
  let recording: ReturnType<typeof createRecording> | undefined
  safe(() => { recording = createRecording(actor, workspaceId, method, raw) })
  return {
    enabled: recording?.enabled ?? false,
    startPanel: (id: string) => safe(() => recording?.startPanel(id)),
    startSurface: (kind: ResourceSurface, value: { id: string; name: string }) => safe(() => recording?.startSurface(kind, value)),
    finish: (result: unknown) => safe(() => recording?.finish(result)),
  }
}
