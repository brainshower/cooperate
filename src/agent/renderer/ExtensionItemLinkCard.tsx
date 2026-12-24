import { useEffect, useState } from 'react'
import { MadeCard } from './MadeCard'
import { ITEM_ID_PATTERN } from '../../shared/extensionData'
import { activityResult } from '../../shared/agentActivity'
import { ExtensionIcon } from '../../renderer/extensions/extensionIcon'
import { openExtensionItemAsUser } from '../../renderer/extensions/openExtensionItem'
import { useExtensionItem } from '../../renderer/extensions/useExtensionItem'
import { ensureExtensionsStarted, useExtensionView } from '../../renderer/stores/extensionsStore'
import { useT } from '../../renderer/i18n'
import type { CodingMessage, ToolMessage } from './codingStore'
import { ToolCard } from './ChatToolCard'
import { useActivityContext } from './activityNavigation'

/** The tools that leave an item link card. */
export const EXTENSION_ITEM_CARD_TOOLS = new Set(['data_new', 'extension_open'])

const text = (value: unknown): string => typeof value === 'string' ? value : ''

/** The item a finished call names, or null when its result names none. */
export function itemCardRef(msg: ToolMessage): { itemId: string; name: string; extensionId?: string; recordId?: string } | null {
  if (msg.status !== 'success') return null
  if (msg.name === 'show_target' && activityResult(msg.result).targetShown !== true) return null
  const item = activityResult(activityResult(msg.result).item)
  const itemId = text(item.id)
  if (!ITEM_ID_PATTERN.test(itemId)) return null
  const extensionId = text(activityResult(item.extension).id) || text(item.extension)
  const result = activityResult(msg.result)
  const recordId = text(result.record)
  return { itemId, name: text(item.name), ...(extensionId ? { extensionId } : {}), ...(recordId ? { recordId } : {}) }
}

/** The `extension_open` that made its extension ready adds no card: the install
 *  card turned to Ready in place (REQ-011.10). */
export function opensIntoReadyCard(message: CodingMessage): boolean {
  return message.type === 'tool' && message.name === 'extension_open' && message.status === 'success'
    && activityResult(message.result).madeReady === true
}

export function ExtensionItemLinkCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const context = useActivityContext()
  const [failed, setFailed] = useState(false)
  const workspaceId = context?.workspaceId ?? ''
  const ref = itemCardRef(msg)
  // The live item: its current name after a rename, gone once it is deleted.
  const live = useExtensionItem(workspaceId, ref?.itemId)
  const item = live.status === 'ok' ? live.item : undefined
  const extension = useExtensionView(item?.extension ?? ref?.extensionId, workspaceId)
  useEffect(() => { ensureExtensionsStarted() }, [])
  if (opensIntoReadyCard(msg)) return null
  // Refused, still running or malformed: the tool row says what happened.
  if (!ref) return <ToolCard msg={msg} shimmer={shimmer} />
  const missing = live.status === 'gone' || item?.missing === true
  const name = item?.name || ref.name
  const open = () => {
    if (missing || !workspaceId) return
    if (!ref.recordId) { void openExtensionItemAsUser(workspaceId, ref.itemId, { originPanelId: context?.sourcePanelId }); return }
    setFailed(false)
    void window.electronAPI.extensionItemAction({ action: 'showRecord', workspaceId, itemId: ref.itemId, recordId: ref.recordId,
      ...(context?.sourcePanelId ? { originPanelId: context.sourcePanelId } : {}) })
      .then(result => { if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) setFailed(true) }).catch(() => setFailed(true))
  }
  return <MadeCard kind="extension" itemId={ref.itemId} open={open} missing={missing}
    icon={<ExtensionIcon name={extension?.icon} size={18} muted={missing || extension?.removed === true} />}
    name={failed ? t('extensions:itemLink.recordUnavailable') : ref.recordId ? t('extensions:itemLink.showRecord', { name }) : name}
    sub={msg.name === 'data_new' ? t('agent:answer.created') : msg.name.startsWith('data_') ? t('agent:answer.updated') : t('agent:answer.opened')} />
}
