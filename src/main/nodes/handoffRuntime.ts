import { actorStore } from '../actorStore'
import type { ReleaseDependencies } from './release'
import { afterCursor } from './cursor'
import { handoffState } from './changes'
import { BoardError } from './errors'
import { t, englishT } from '../../shared/i18n'

/** Adapt the shared handoff to the existing actor/session and interrupt authorities. */
export function releaseDependencies(workspaceId: string): ReleaseDependencies {
  return {
    async spawn(role, model, kind) {
      const { actorStore } = await import('../actorStore')
      const actor = actorStore.actorForSession('human:process')
      if (!actor) throw new BoardError('no-actor', englishT('main:workItemHandoff.humanUnknown'))
      const { createHandoffOwner } = await import('../agents/spawnRuntime')
      return createHandoffOwner({ actor, workspaceId, sessionKey: 'human:process' }, role, model, kind)
    },
    async actor(id) {
      const actor = actorStore.getActor(id)
      if (!actor || actor.endedAt) return actor
      const { codingManager } = await import('../../agent/main/codingManager')
      return codingManager.hasActorSession(id) ? actor : { ...actor, endedAt: new Date().toISOString() }
    },
    async wakeActor(actorId, text) {
      const { codingManager } = await import('../../agent/main/codingManager')
      await codingManager.wakeActor(actorId, text)
    },
  }
}

const informed = new Map<string, string>()
export async function informArrival(workspaceId: string, kind: 'board' | 'map', folder: string, config: { id: string; name: string; owner: string }, actorId: string): Promise<void> {
  const [{ actorStore }, { getWindowPanels }, { getInterruptStore }] = await Promise.all([import('../actorStore'), import('../windowPanels'), import('../interrupts/ipcInterrupts')])
  const human = actorStore.actorForSession('human:process'); const actor = actorStore.getActor(actorId)
  if (!human || !actor || actor.kind === 'human') return
  const batch = (await handoffState(folder, config.owner, human.id, [])).incoming
  if (!batch) return
  const key = `${workspaceId}:${config.id}`
  if (informed.get(key) === batch.cursor) return
  informed.set(key, batch.cursor)
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId && (kind === 'map' ? panel.mapId : panel.boardId) === config.id)
  if (panels.some(panel => panel.focused)) return
  const message = t('boards:handoff.arrival', { name: config.name, count: batch.count })
  getInterruptStore().create({ actor, workspaceId, surfaceId: panels[0]?.panelId, source: 'ask_user', reason: 'inform', narrative: message,
    payload: { message, handoffCursor: batch.cursor, ...(kind === 'board' ? { boardId: config.id } : { mapId: config.id }) }, affordances: {} })
}

export async function clearHandoffArrival(workspaceId: string, kind: 'board' | 'map', storeId: string, cursor: string): Promise<void> {
  const { getInterruptStore } = await import('../interrupts/ipcInterrupts')
  const authority = getInterruptStore()
  for (const record of authority.listPending()) {
    const payload = record.payload
    if (record.workspaceId !== workspaceId || record.reason !== 'inform' || !('message' in payload) || !payload.handoffCursor) continue
    if ((kind === 'map' ? payload.mapId : payload.boardId) === storeId && !afterCursor(payload.handoffCursor, cursor)) authority.resolve(record.id, 'accept')
  }
}
