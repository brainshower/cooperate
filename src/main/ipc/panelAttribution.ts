import { terminalActorForPanel } from './terminal'
import { ipcMain } from 'electron'
import { PANEL_ATTRIBUTION_GET } from '../../shared/ipc-channels'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import type { Actor, PanelAttributionResult } from '../../shared/types'
import { actorStore } from '../actorStore'
import { panelWriteHistory } from '../panelWriteHistory'
import { getWorkspaceLockStore } from '../locks/lockStore'
import { resolvePanelAccess } from '../extensions/panelAccess'

export function readPanelAttribution(workspaceId: string, panelId: string): PanelAttributionResult {
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  const access = resolvePanelAccess({ workspaceId, actor: human }, panelId, 'read')
  if (!access.ok) return access.error

  const owner = getWorkspaceLockStore(workspaceId).list({ resource: `panel:${panelId}` })[0]?.holderActorId ?? null
  const history = panelWriteHistory(workspaceId, panelId)
  const actorIds = new Set<string>([
    owner ?? '',
    access.panel.creatorActorId ?? '',
    ...history.flatMap((record) => [record.actorId, record.delegatedFrom ?? '']),
  ].filter(Boolean))
  const actors: Actor[] = []
  for (const actorId of actorIds) {
    const actor = actorStore.getActor(actorId)
    if (actor) actors.push(actor)
  }
  const terminalActorId = access.panel.type === 'terminal' ? terminalActorForPanel(workspaceId, panelId)?.id : undefined
  return { ok: true, actors, history, owner, creatorActorId: access.panel.creatorActorId, ...(terminalActorId ? { terminalActorId } : {}) }
}

export function registerPanelAttributionHandlers(): void {
  ipcMain.handle(PANEL_ATTRIBUTION_GET, async (_event, workspaceId: string, panelId: string) => (
    readPanelAttribution(workspaceId, panelId)
  ))
}
