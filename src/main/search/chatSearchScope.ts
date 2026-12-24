// =============================================================================
// Chats for workspace search.
//
// The search runtime reads chat transcripts, but only the main process knows
// the workspace's chats (`.cooperate/chats.json`), the workspace setting, and who is
// asking. This module hands the runtime one source per chat and marks hidden
// the chats the caller may not see. The person using CoOperate sees every
// chat. An agent sees them only when the workspace allows it, and never a
// private chat (or its workers), nor its own chat (or its workers).
// =============================================================================

import path from 'path'
import log from '../logger'
import { isLocalLocator, parseLocator } from '../../shared/runtimeLocator'
import { chatFamily, nativeActorId } from '../../shared/nativeActorId'
import type { Chat } from '../../shared/types'
import type { WorkspaceSearchChatSource } from '../../shared/workspaceSearch'
import { getWorkspaceInfo } from '../workspaceManager'
import { loadChats } from '../projectChatsStore'
import { getWorkspaceConfig } from '../workspaceConfigStore'
import type { SearchCaller } from './boardMapSearchScope'
import { PROJECT_DIR, regexpLiteral } from '../../shared/brandFolders'

export interface ChatSources {
  workspaceRoot: (workspaceId: string) => string | undefined
  chats: (root: string) => Promise<Chat[]>
  agentSearch: (root: string) => boolean
  warn: (message: string, error: unknown) => void
}

const defaultSources: ChatSources = {
  workspaceRoot: (workspaceId) => getWorkspaceInfo(workspaceId)?.rootPath || undefined,
  chats: loadChats,
  agentSearch: (root) => getWorkspaceConfig(root).chats.agentSearch,
  warn: (message, error) => log.warn(message, error),
}

/** The transcript's path relative to the workspace root, when it is inside it. */
function transcriptIn(root: string, sessionFile: string | null | undefined): string | undefined {
  if (!sessionFile) return undefined
  const rootLocator = parseLocator(root)
  const file = parseLocator(sessionFile)
  if (file.runtimeId !== rootLocator.runtimeId) return undefined
  // A remote host's paths are POSIX; a local one's are this computer's.
  const host = isLocalLocator(root) ? path : path.posix
  const relative = host.relative(rootLocator.path, file.path)
  if (!relative || relative.startsWith('..') || host.isAbsolute(relative)) return undefined
  return relative.split(host.sep).join('/')
}

/** Whether this caller sees every chat: the person, or a voice agent acting for them. */
function seesEverything(caller: SearchCaller): boolean {
  return caller.kind === 'human' || caller.humanAccess === true
}

/** The chats to read for this caller, with the ones it may not see hidden.
 *  Chats that fail to load are logged and leave the list empty, so the rest
 *  of the search still works. */
export async function chatSearchScope(workspaceId: string, caller: SearchCaller, sources: ChatSources = defaultSources, includeArchived = false): Promise<WorkspaceSearchChatSource[]> {
  const root = sources.workspaceRoot(workspaceId)
  if (!root) return []
  let chats: Chat[]
  try { chats = await sources.chats(root) } catch (error) { sources.warn('[workspace-search] chats unavailable for search', error); return [] }
  const { parentOf, lineage } = chatFamily(workspaceId, chats)
  const everything = seesEverything(caller)
  const allowed = everything || sources.agentSearch(root)
  const callerId = caller.kind === 'api' ? caller.actor?.id : undefined
  return chats.map((chat): WorkspaceSearchChatSource => {
    const line = lineage(chat)
    const hidden = (!!chat.archivedAt && !includeArchived) || !everything && (!allowed || line.some(at => at.private === true) || (callerId !== undefined && line.some(at => nativeActorId(workspaceId, at) === callerId)))
    const parent = parentOf(chat)
    const transcript = transcriptIn(root, chat.sessionFile)
    return {
      id: chat.id,
      title: chat.title,
      ...(chat.archivedAt ? { archived: true } : {}),
      ...(transcript ? { transcript } : {}),
      ...(parent ? { parentId: parent.id } : {}),
      ...(chat.workerManaged && chat.workerIdentity?.displayName ? { workerName: chat.workerIdentity.displayName } : {}),
      ...(chat.private ? { private: true } : {}),
      ...(hidden ? { hidden: true } : {}),
    }
  })
}

const CHAT_PATH = new RegExp(String.raw`[\\/]${regexpLiteral(PROJECT_DIR)}[\\/]chats[\\/]([\w.-]{1,128})$`)

/** The chat a search path names (`<root>/<project folder>/chats/<id>`), or undefined. */
export function chatIdOfPath(file: string): string | undefined {
  return CHAT_PATH.exec(file)?.[1]
}
