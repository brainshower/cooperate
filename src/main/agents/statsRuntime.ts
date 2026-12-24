import { englishT } from '../../shared/i18n'
import { statsFromEntries, readStatsEntries } from './sessionStats'
import { estimateContextMessage } from './contextEstimate'
import { ipcMain } from 'electron'
import { actorStore } from '../actorStore'
import { codingManager, type CodingManager } from '../../agent/main/codingManager'
import { authManager } from '../../agent/main/authManager'
import { readChatEvents, updateChatEvent } from '../../agent/main/chatEvents'
import { parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { broadcastToAll } from '../windowRegistry'
import { CODING_EVENT } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import type { CodingSessionStats } from '../../shared/types'
import type { AgentEnding, ChatEventEntry, EventMessage } from '../../shared/chatEvents'
import type { ClosedOutcome } from '../../shared/agentOverview'
import { costs, statsTree } from './costs'
import { costRule } from './costRule'
import { createStatsSnapshots } from './statsSnapshot'
import { closedOutcome } from './chatEventRecording'

export async function refreshActorStats(actorId: string, supplied?: CodingSessionStats | null, manager: CodingManager = codingManager) {
  const actor = actorStore.getActor(actorId)
  if (!actor || actor.host === 'terminal') return actor ? costs.stats(actor) : undefined
  const panelId = actorId.split(':').slice(2).join(':')
  const file = actor.chatSessionFile
  if (!file) return costs.stats(actor)
  const locator = parseLocator(file)
  const entries = await readStatsEntries(() => runtimes.resolve(locator.runtimeId).file.readFile(locator.path, { scopeId: actor.workspaceId ?? actor.id.split(':')[1] }))
  const live = supplied ?? await manager.getSessionStats(panelId)
  const raw = live ?? statsFromEntries(entries, costs.full(actorId))
  if (live && raw.contextUsage?.contextWindow && raw.contextUsage.tokens == null) {
    // Pi deliberately clears usage after compaction until the next response.
    // Estimate the actual compacted context with Pi's own message estimator.
    const response = await manager.getMessages(panelId)
    const messages = Array.isArray(response) ? response : (response as { messages?: unknown[] } | null)?.messages ?? []
    raw.contextUsage = { ...raw.contextUsage, tokens: messages.reduce((sum: number, message: unknown) => sum + estimateContextMessage(message), 0) }
  }
  if (raw) costs.record(actorId, raw)
  const messages = entries.flatMap(entry => entry.type === 'message' && entry.message?.role === 'assistant' ? [entry.message] : [])
  const providers = [...new Set(messages.map(message => message.provider).filter((id): id is string => !!id))]
  const connections = Object.fromEntries(await Promise.all(providers.map(async id => [id, await authManager.connectionType?.(id)])))
  const names = Object.fromEntries((await authManager.listProviders?.() ?? []).map(provider => [provider.id, provider.name]))
  const models = [...new Set([...entries.flatMap(entry => entry.type === 'model_change' && entry.provider && entry.modelId ? [`${entry.provider}/${entry.modelId}`] : entry.message?.provider && entry.message.model ? [`${entry.message.provider}/${entry.message.model}`] : []), ...(actor.model ? [actor.model] : [])])]
  const stats = { tokens: raw.tokens, ...(raw.contextUsage?.contextWindow && raw.contextUsage.tokens != null ? { context: { used: raw.contextUsage.tokens, window: raw.contextUsage.contextWindow } } : {}), ...costRule(messages, connections, names), models, messages: { user: raw.userMessages, agent: raw.assistantMessages }, toolCalls: raw.toolCalls, startedAt: actor.createdAt }
  costs.project(actorId, stats)
  return costs.stats(actor)
}
async function events(actorId: string): Promise<EventMessage[]> {
  const actor = actorStore.getActor(actorId)
  const file = actor?.chatSessionFile
  if (!actor || !file) return []
  return (await readChatEvents(file, { scopeId: actor.workspaceId ?? actorId.split(':')[1] })).split('\n').filter(Boolean).map(line => { const row = JSON.parse(line) as ChatEventEntry; return { type: 'event', id: row.id, event: row.data } })
}
const services = new WeakMap<CodingManager, ReturnType<typeof createStatsSnapshots>>()
export function snapshotsFor(manager: CodingManager = codingManager) {
  const existing = services.get(manager)
  if (existing) return existing
  const service = createStatsSnapshots({
  now: () => new Date().toISOString(), read: events,
  collect: async actorId => {
    const actor = actorStore.getActor(actorId)
    if (!actor || actor.host === 'terminal') throw new Error(englishT('agent:workerStats.noStats'))
    const stats = await refreshActorStats(actorId, undefined, manager) ?? costs.stats(actor)
    return { stats, tree: statsTree(actorId, actorStore.listActors(), costs.stats) }
  },
  append: (id, event) => manager.appendActorChatEvent(id, event),
  update: async (actorId, message) => {
    const actor = actorStore.getActor(actorId)
    const file = actor?.chatSessionFile
    if (!actor || !file) throw new Error(englishT('agent:workerStats.noSavedConversation'))
    const locator = parseLocator(file)
    const native = await readStatsEntries(() => runtimes.resolve(locator.runtimeId).file.readFile(locator.path, { scopeId: actor.workspaceId ?? actor.id.split(':')[1] }))
    const anchor = message.event.kind === 'snapshot' && message.event.trigger === 'before-compaction' ? native.filter(row => row.type === 'compaction').at(-1)?.id : undefined
    await updateChatEvent(file, message, { scopeId: actor.workspaceId ?? actorId.split(':')[1] }, anchor)
    broadcastToAll(CODING_EVENT, { panelId: actorId.split(':').slice(2).join(':'), event: { type: 'cate_chat_event', message } })
  },
  })
  services.set(manager, service)
  return service
}
/** Save totals independently of whether there is a user-visible ending. */
export async function persistActorStats(actorId: string, manager: CodingManager = codingManager) {
  const actor = actorStore.getActor(actorId)
  if (!actor?.chatSessionFile || actor.host === 'terminal') return
  await refreshActorStats(actorId, undefined, manager)
  actorStore.updateMetadata(actorId, {
    finalStats: costs.stats(actorStore.getActor(actorId) ?? actor, false),
    ...(costs.sessionUsage(actorId) ? { usage: costs.sessionUsage(actorId) } : {}),
  })
}

export async function finalStats(actorId: string, ending: AgentEnding, outcome?: ClosedOutcome, manager: CodingManager = codingManager): Promise<EventMessage | undefined> {
  const actor = actorStore.getActor(actorId)
  if (!actor?.chatSessionFile || actor.host === 'terminal') return
  const locator = parseLocator(actor.chatSessionFile)
  const native = await readStatsEntries(() => runtimes.resolve(locator.runtimeId).file.readFile(locator.path, { scopeId: actor.workspaceId ?? actor.id.split(':')[1] }))
  const prompt = native.filter(row => row.type === 'message' && row.message?.role === 'user').at(-1)
  // A launch failure with no prompt already has its own error notice.
  if (!prompt?.id) { await persistActorStats(actorId, manager); return }
  const workKey = `${actor.chatSessionFile}:${prompt.id}`
  const row = await snapshotsFor(manager).take(actorId, 'final', outcome ?? closedOutcome(actor.outcome), undefined, { ...ending, workKey })
  await persistActorStats(actorId, manager)
  actorStore.updateMetadata(actorId, { finalStatsEvent: { entryId: row.id } })
  return row
}
export function registerStatsHandlers() {
  ipcMain.handle('agent:snapshotStats', async (event, actorId: string) => {
    humanWindowSessionKey(event)
    const actor = actorStore.getActor(actorId)
    if (!actor || actor.host === 'terminal') throw new Error(englishT('agent:workerStats.unknownActor'))
    if (actor.endedAt) return { entryId: actor.finalStatsEvent?.entryId }
    return { entryId: (await snapshotsFor().take(actorId, 'click')).id }
  })
  // Process bindings ending do not imply that the conversation's work ended.
  return () => ipcMain.removeHandler('agent:snapshotStats')
}
