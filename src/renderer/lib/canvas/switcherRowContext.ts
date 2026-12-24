// =============================================================================
// switcherRowContext — the real-store RowContext for switcherRows (Phase 13
// REQ-017.3). Kept apart from the pure derivation so the locator table is
// tested without the terminal, agent and tool stores.
// =============================================================================

import type { PanelState } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import { useStatusStore } from '../../stores/statusStore'
import { useChatsStore } from '../../stores/chatsStore'
import { useCateAgentStore } from '../../../agent/renderer/agentChatStore'
import { useBoardStore } from '../../kanban/boardStore'
import { useMapStore } from '../../map/mapStore'
import { ptyIdForPanel, workspaceIdForPty } from '../terminal/registryState'
import type { RowContext } from './switcherRows'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'

export function rowContextFor(workspaceId: string): RowContext {
  const workspace = useAppStore.getState().workspaces.find((ws) => ws.id === workspaceId)
  const rootPath = workspace?.rootPath
  return {
    rootPath,
    remote: isRemoteRuntimeConnection(workspace?.connection),
    terminalCwd: (panelId) => {
      // useStatusStore.terminals is keyed by pty id, not panel id.
      const ptyId = ptyIdForPanel(panelId)
      if (!ptyId) return null
      const wsId = workspaceIdForPty(ptyId) ?? workspaceId
      return useStatusStore.getState().workspaces[wsId]?.terminals[ptyId]?.cwd || null
    },
    agentTitle: (panelId) => {
      // [ASSUMPTION-04] confirmed: the active chat id is in cateAgentStore and
      // its record (with title) in chatsStore, with no session started.
      const chatId = useCateAgentStore.getState().activeChatByPanel[panelId]
      if (!chatId) return null
      for (const chats of Object.values(useChatsStore.getState().chatsByRoot)) {
        const chat = chats.find((candidate) => candidate.id === chatId)
        if (chat) return chat.title || null
      }
      return null
    },
    toolPath: (panel: PanelState) => {
      if (panel.type === 'kanban' && panel.boardId) {
        return useBoardStore.getState().workspaces[workspaceId]?.boards.find((entry) => entry.board.id === panel.boardId)?.board.path ?? null
      }
      if (panel.type === 'map' && panel.mapId) {
        return useMapStore.getState().workspaces[workspaceId]?.maps[panel.mapId]?.map.path ?? null
      }
      return null
    },
  }
}
