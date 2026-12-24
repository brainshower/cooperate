// Delete chat: the only way a chat leaves the list. It stops the chat and its
// workers, and removes their records and transcripts. Worktrees are never
// touched; they have their own discard flow.
import { chatWithWorkers } from '../../shared/chatWithWorkers'
export { chatWithWorkers }
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { disposeDirectChatSession } from './directChatSession'
import { PROJECT_DIR } from '../../shared/brandFolders'

export async function deleteChat(workspaceId: string, rootPath: string, chatId: string): Promise<void> {
  const doomed = chatWithWorkers(workspaceId, useChatsStore.getState().getChats(rootPath), chatId)
  if (doomed.length === 0) return
  // Stopping the chat also stops the coding agents and workers it started.
  disposeDirectChatSession(chatId, workspaceId)
  const ids = new Set(doomed.map(chat => chat.id))
  const store = useChatsStore.getState()
  window.electronAPI.captureChat?.(workspaceId, { kind: 'delete', ids: [...ids] })
  for (const id of ids) store.removeChat(rootPath, id)
  await Promise.all([
    ...doomed.filter(chat => chat.sessionFile).map(chat =>
      window.electronAPI.agentDeleteSession(chat.sessionFile!, workspaceId).catch(error => {
        console.error('Could not delete the chat transcript', error)
      })),
    // PPTX Presentations REQ-008 AC8: slide images the agent rendered for the chat go with it.
    ...[...ids].map(id => Promise.resolve()
      .then(() => window.electronAPI.fsDelete(chatSlidesFolder(rootPath, id), workspaceId))
      .catch(() => undefined)),
    // Video Support REQ-026: frames the agent saved in the chat's own folder go
    // with it. A chat that never captured has no folder, which is fine; frames
    // saved anywhere else (savePath) stay.
    ...[...ids].map(id => Promise.resolve()
      .then(() => window.electronAPI.fsDelete(chatFramesFolder(rootPath, id), workspaceId))
      .catch(() => undefined)),
  ])
}

/** Where a chat's rendered slide images go (PPTX Presentations REQ-008 AC4). */
export function chatSlidesFolder(rootPath: string, chatId: string): string {
  return `${rootPath.replace(/[\\/]+$/, '')}/${PROJECT_DIR}/slides/${chatId}`
}

/** Where a chat's frames go by default (REQ-023 AC2). */
export function chatFramesFolder(rootPath: string, chatId: string): string {
  return `${rootPath.replace(/[\\/]+$/, '')}/${PROJECT_DIR}/frames/${chatId}`
}
