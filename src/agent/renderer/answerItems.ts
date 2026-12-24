import { activityPath } from '../../shared/activityPath'
import { activityResult, describeToolActivity } from '../../shared/agentActivity'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { EDIT_NAMES } from '../../shared/fileEditTools'
import { ARTIFACT_CARD_TOOLS, artifactCardRef, cardless, repeatedArtifactCards } from './ArtifactLinkCard'
import { EXTENSION_ITEM_CARD_TOOLS, itemCardRef, opensIntoReadyCard } from './ExtensionItemLinkCard'
import { buildCanvasIndex, canvasResource, isCanvasTool, resourceKey } from './canvasActivity'
import { installCardResult } from './extensionInstallCardState'
import type { CodingMessage, ToolMessage } from './codingStore'

type Item =
  | { kind: 'document'; path: string; name: string; msg: ToolMessage }
  | { kind: 'board' | 'map'; id?: string; name: string; msg: ToolMessage }
  | { kind: 'artifact'; msg: ToolMessage }
  | { kind: 'extension'; msg: ToolMessage }
  | { kind: 'install'; msg: ToolMessage }

const itemChanges = new Set(['data_set', 'data_add', 'data_edit', 'data_remove', 'data_attach', 'data_detach',
  'data_apply', 'data_archive', 'data_restore', 'data_revert', 'data_switch'])
const canvasReads = new Set(['map_list', 'map_join', 'map_read', 'map_search', 'map_changes',
  'board_list', 'board_show', 'board_read', 'board_changes', 'board_history', 'board_next', 'board_join'])

export function madeItems(messages: CodingMessage[], root = '', index = buildCanvasIndex(messages)) {
  const items = new Map<string, Item>()
  const repeated = repeatedArtifactCards(messages)
  for (const msg of messages) {
    if (msg.type !== 'tool' || msg.status === 'error' || msg.status === 'denied') continue
    if (ARTIFACT_CARD_TOOLS.has(msg.name)) {
      if (!cardless(msg) && !repeated.has(msg.id)) items.set(msg.id, { kind: 'artifact', msg })
      continue
    }
    if (msg.status !== 'success' || activityResult(msg.result).ok === false) continue
    if (msg.name === 'artifact_create') {
      const { id } = artifactCardRef(msg)
      if (id && !messages.some(other => other.type === 'tool' && ARTIFACT_CARD_TOOLS.has(other.name) &&
        !cardless(other) && artifactCardRef(other).id === id)) items.set(id, { kind: 'artifact', msg })
    } else if (EDIT_NAMES.has(msg.name)) {
      const { path } = describeToolActivity(msg.name, activityResult(msg.args), msg.result)
      if (!path) continue
      const { filename, fullPath } = activityPath(path, root)
      if (fullPath.includes('/' + PROJECT_DIR + '/')) continue
      items.set(fullPath, { kind: 'document', path: fullPath, name: filename, msg })
    } else if (isCanvasTool(msg.name) && !canvasReads.has(msg.name)) {
      const resource = canvasResource(msg, index)
      if (resource) items.set(resourceKey(resource)!, { ...resource, msg })
    } else if (msg.name === 'extension_add') {
      const result = installCardResult(msg)
      if (result) items.set(result.extension.id, { kind: 'install', msg })
    } else if (EXTENSION_ITEM_CARD_TOOLS.has(msg.name) || msg.name === 'show_target' || itemChanges.has(msg.name)) {
      const item = itemCardRef(msg)
      if (item && !opensIntoReadyCard(msg))
        items.set(item.itemId, { kind: 'extension', msg })
    }
  }
  return [...items.values()]
}

// Only entire prose paragraphs are candidates. Never rewrite examples in fenced code.
export function dropPaths(text: string, items: Item[], root: string) {
  const paths = new Set<string>()
  for (const item of items) {
    if (item.kind !== 'document' || item.msg.status !== 'success') continue
    paths.add(item.name)
    paths.add(activityPath(item.path, root).fullPath)
  }
  if (!paths.size) return text
  const kept: string[] = []
  let fence = ''
  let changed = false
  for (const block of text.split(/\r?\n(?:[ \t]*\r?\n)+/)) {
    const inside = !!fence
    for (const line of block.split('\n')) {
      const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
      if (mark) fence = fence && mark.startsWith(fence) ? '' : fence || mark
    }
    const path = block.trim().replace(/^(`|\*{1,2}|_{1,2})(.+)\1$/, '$2')
    if (inside || fence || /\n|^ {4}/.test(block) || !(paths.has(path) || paths.has(activityPath(path, root).fullPath))) {
      kept.push(block)
      continue
    }
    changed = true
    const label = kept.at(-1)?.trimEnd()
    if (label?.endsWith(':')) {
      kept.pop()
      if (label.trim().split(/\s+/).length > 3) kept.push(label.slice(0,-1) + '.')
    }
  }
  return changed ? kept.join('\n\n') : text
}
