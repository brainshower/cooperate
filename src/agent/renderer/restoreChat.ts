import { useChatsStore } from '../../renderer/stores/chatsStore'
import { chatFamily } from '../../shared/nativeActorId'

export async function restoreChat(workspaceId: string, rootPath: string, id: string) {
  const store = useChatsStore.getState()
  const chat = store.getChat(rootPath, id)
  if (!chat) return false
  const family = chatFamily(workspaceId, store.getChats(rootPath)).lineage(chat)
  const root = family.at(-1) ?? chat
  const result = await window.electronAPI.projectChatArchive(rootPath, root.id, 'restore')
  if (result.ok) await useChatsStore.getState().loadChats(rootPath, true)
  return result.ok
}
