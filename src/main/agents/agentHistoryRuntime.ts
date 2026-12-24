import path from 'node:path'
import { app } from 'electron'
import { actorStore } from '../actorStore'
import { createJsonStateFile, type JsonStateFile } from '../jsonStateFile'
import { createAgentHistory, type AgentHistory } from './agentHistory'
import { idDigest } from '../idDigest'
const stores = new Map<string, JsonStateFile<AgentHistory>>()
function store(id: string) {
  let state = stores.get(id)
  if (!state) {
    const actor = actorStore.getActor(id)
    const workspace = actor?.workspaceId ?? (id.startsWith('cate-agent:') ? id.split(':')[1] : 'unknown')
    state = createJsonStateFile<AgentHistory>({ dir: path.join(app.getPath('userData'), 'agent-overview', encodeURIComponent(workspace)), filename: `${idDigest(id)}.json`, defaults: { resources: [], files: [] },
      normalize: (raw, defaults) => {
        const value = raw as AgentHistory | null
        return value && Array.isArray(value.resources) && Array.isArray(value.files) ? value : defaults
      } })
    stores.set(id, state)
  }
  return state
}
export const agentHistory = createAgentHistory(id => store(id).load(), (id, value) => {
  // Transient in-flight markers are never written to disk.
  const copy = structuredClone(value)
  for (const entry of [...copy.resources, ...copy.files]) delete entry.live
  // The file is named by the ID's digest, so it holds the ID itself.
  store(id).set({ ...copy, actorId: id })
})
export function flushAgentHistory() { for (const state of stores.values()) state.flushPendingWritesSync() }
