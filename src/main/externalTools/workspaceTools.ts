import { MessageError } from '../../shared/i18n/messageError'
import { SEARCH_PROVIDER_IDS } from '../../shared/search/providers'
import { loadWorkspaceConfig, saveWorkspaceConfig, serializeWorkspaceConfig, workspaceConfigSnapshot } from '../workspaceConfigStore'
import { getWorkspaceInfo } from '../workspaceManager'
import { historyRoots } from '../workspaceHistoryWiring'
import { externalToolHost } from './toolHost'

/** How many of this computer's workspaces (its history, Remote Works Like Local REQ-024) turn the tool off. */
export async function workspaceOffCount(id: string): Promise<number> {
  const results = await Promise.allSettled([...new Set(historyRoots())].map(root => loadWorkspaceConfig(root)))
  return results.filter(result => result.status === 'fulfilled' && result.value.externalTools.off.includes(id)).length
}

export async function setWorkspaceToolOff(workspaceId: string, id: string, off: boolean): Promise<void> {
  const root = getWorkspaceInfo(workspaceId)?.rootPath
  if (!root) throw new MessageError({ key: 'workspaceConfig:saveFailed' })
  if (typeof off !== 'boolean' || (!SEARCH_PROVIDER_IDS.includes(id) && !externalToolHost.get(id))) {
    throw new MessageError({ key: 'externalTools:errors.missingTool' })
  }
  await serializeWorkspaceConfig(root, async () => {
    const current = await workspaceConfigSnapshot(workspaceId)
    if (!current.editable || getWorkspaceInfo(workspaceId)?.rootPath !== root) {
      throw new MessageError({ key: 'workspaceConfig:saveFailed' })
    }
    const previous = current.config.externalTools.off
    const next = off ? [...new Set([...previous, id])] : previous.filter(tool => tool !== id)
    try {
      await saveWorkspaceConfig(root, { ...current.config, externalTools: { off: next } })
    } catch (error) {
      throw new MessageError({ key: 'workspaceConfig:saveFailed' }, undefined, error)
    }
  })
}
