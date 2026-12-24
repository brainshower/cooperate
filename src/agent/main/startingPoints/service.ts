import { loadChats } from '../../../main/projectChatsStore'
import { resolveLocator } from '../../../main/runtime/runtimeManager'
import { boardMapSearchScope } from '../../../main/search/boardMapSearchScope'
import { artifactSearchScope } from '../../../main/search/artifactSearchScope'
import { extensionSearchScope } from '../../../main/search/extensionSearchScope'
import { parseLocator } from '../../../shared/runtimeLocator'
import type { RendererMessage } from '../sessionFiles'
import { latest, rank } from './rank'

import { touches } from './touches'

export async function startingPoints(workspaceId: string, root: string, ownerWindowId: number | undefined,
  nearby: string[], current: string | undefined, read: (file: string) => Promise<RendererMessage[]>) {
  const { runtime, path } = resolveLocator(root)
  const [boards, extensions, artifacts, chats] = await Promise.all([
    boardMapSearchScope(workspaceId, { kind: 'human' }),
    extensionSearchScope(workspaceId, { kind: 'human' }, { includeArchived: true }),
    artifactSearchScope(workspaceId), loadChats(root, false),
  ])
  const chat = latest(chats, current)
  const [result, messages] = await Promise.all([
    runtime.file.workspaceSearch?.(path, {
      query: '', startingPoints: true, itemFolders: [...boards, ...extensions], artifacts,
    }, { scopeId: workspaceId, ownerWindowId }).catch(() => undefined),
    chat?.sessionFile ? read(chat.sessionFile).catch(() => []) : [],
  ])
  const items = result?.startingPoints ?? []
  for (const { id, label } of artifacts) items.push({ kind: 'artifact', id, name: label })
  return rank({ chat, items, near: nearby.map(id => parseLocator(id).path), touched: touches(messages) })
}
