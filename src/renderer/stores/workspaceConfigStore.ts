import { useEffect } from 'react'
import { create } from 'zustand'
import { resolveWorkspaceConfig, type ResolvedWorkspaceConfig, type WorkspaceConfigChange, type WorkspaceConfigSnapshot } from '../../shared/workspaceConfig'
import { t, messageText } from '../../shared/i18n'
import { countStoreUpdates } from '../lib/perf/workCounts'

const defaults = resolveWorkspaceConfig({ version: 1 })
interface WorkspaceConfigState {
  workspaces: Record<string, WorkspaceConfigSnapshot>
  errors: Record<string, string | undefined>
  load: (workspaceId: string) => Promise<void>
  failures: Record<string, { anchor: string; message: string } | undefined>
  change: (workspaceId: string, change: WorkspaceConfigChange) => Promise<void>
}
let subscribed = false
export const useWorkspaceConfigStore = create<WorkspaceConfigState>((set, get) => ({
  workspaces: {}, errors: {}, failures: {},
  async load(workspaceId) {
    if (!workspaceId || typeof window === 'undefined' || !window.electronAPI?.workspaceConfigGet) return
    if (!subscribed) {
      subscribed = true
      window.electronAPI.onWorkspaceConfigChanged(
        ({ workspaceId: id, config, corruptBackup, corruptKeepingValues }) => set(state => ({
          workspaces: {
            ...state.workspaces,
            [id]: {
              ...state.workspaces[id],
              config,
              corruptBackup,
              corruptKeepingValues,
              editable: state.workspaces[id]?.editable ?? true,
            },
          },
        })),
      )
    }
    try {
      const snapshot = await window.electronAPI.workspaceConfigGet(workspaceId)
      set(state => ({ workspaces: { ...state.workspaces, [workspaceId]: snapshot }, errors: { ...state.errors, [workspaceId]: undefined } }))
    } catch { set(state => ({ errors: { ...state.errors, [workspaceId]: t('workspaceConfig:saveFailed') } })) }
  },
  async change(workspaceId, change) {
    const anchors: Record<string, string> = {
      gridStyle: 'grid-style',
      backgroundImage: 'background-image',
      backgroundImageOpacity: 'image-opacity',
      excluded: 'excluded-folders-and-files',
      keepLog: 'keep-a-voice-log',
      agentSearch: 'agents-can-search-past-chats',
      teachCateCommand: 'teach-agents-the-cate-command',
      links: 'linked-paths',
    }
    const field = Object.keys(change.value)[0]
    let anchor = anchors[field] ?? change.section
    if (change.section === 'terminalAgents' && field === 'status') {
      const saved = get().workspaces[workspaceId]?.config.terminalAgents.status as
        Record<string, string> | undefined
      const next = change.value.status as Record<string, string>
      anchor = Object.keys(change.value.status ?? {}).find(id => saved?.[id] !== next[id]) ?? 'show-status'
    }
    try {
      const result = await window.electronAPI.workspaceConfigChange(workspaceId, change)
      set(state => ({ failures: { ...state.failures, [workspaceId]: result.ok ? undefined : { anchor, message: messageText(result.messageRef) } } }))
    } catch { set(state => ({ failures: { ...state.failures, [workspaceId]: { anchor, message: t('workspaceConfig:saveFailed') } } })) }
  },
}))
export function workspaceConfigFor(workspaceId: string): ResolvedWorkspaceConfig {
  return useWorkspaceConfigStore.getState().workspaces[workspaceId]?.config ?? defaults
}
export function useWorkspaceConfig(workspaceId: string): ResolvedWorkspaceConfig {
  const config = useWorkspaceConfigStore(state => state.workspaces[workspaceId]?.config ?? defaults)
  useEffect(() => { void useWorkspaceConfigStore.getState().load(workspaceId) }, [workspaceId])
  return config
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('workspaceConfig', useWorkspaceConfigStore)
