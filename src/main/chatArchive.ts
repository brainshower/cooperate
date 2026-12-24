import { optimizationCaptureActive, recordJournalEvent } from './journal/captureRuntime'
import { chatWithWorkers } from '../shared/chatWithWorkers'
import { loadChats, updateProjectChats } from './projectChatsStore'

interface ChatDriver {
  isAttachedChatBusy(key: string): boolean
  dispose(key: string, options: { stopCodingAgents: boolean; workspaceId: string }): Promise<void>
}

export async function changeChatArchive(manager: ChatDriver, workspaceId: string, root: string,
  id: string, mode: 'archive' | 'restore', stop = false) {
  const family = chatWithWorkers(workspaceId, await loadChats(root), id)
  if (!family.length) return { ok: false, code: 'not-found' }
  if (mode === 'restore' && family[0].quick) return { ok: false, code: 'quick-chat' }
  const keys = family.map(chat => 'cate-direct:' + chat.id)
  if (mode === 'archive') {
    const busy = keys.filter(key => manager.isAttachedChatBusy(key))
    if (busy.length && !stop) return { ok: false, code: 'working', workers: busy.filter(key => key !== keys[0]).length }
    if (busy.length) await Promise.all(keys.map(key => manager.dispose(key, { workspaceId, stopCodingAgents: true })))
  }
  const ids = new Set(family.map(chat => chat.id))
  const archivedAt = mode === 'archive' ? Date.now() : undefined
  await updateProjectChats(root, chats => chats.map(chat => ids.has(chat.id) ? { ...chat, archivedAt } : chat))
  const workers = family.length - 1
  if (optimizationCaptureActive()) recordJournalEvent(mode === 'archive'
    ? { kind: 'chat.archive', ws: workspaceId, data: { reason: 'person', workers } }
    : { kind: 'chat.restore', ws: workspaceId, data: { workers } })
  return { ok: true, workers }
}
