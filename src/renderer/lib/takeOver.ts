import { useCallback, useRef } from 'react'
import { useAppStore } from '../stores/appStore'
import { t } from '../../shared/i18n'

const pendingTakeOvers = new Map<string, Promise<void>>()

/** Human writes await one shared in-flight ownership transfer per panel. */
export function takeOverPanel(workspaceId: string, panelId: string): Promise<void> {
  const key = JSON.stringify([workspaceId, panelId])
  const pending = pendingTakeOvers.get(key)
  if (pending) return pending
  const transfer = (async () => {
    const result = await window.electronAPI.panelTakeOver({ workspaceId, panelId })
    if (!result.ok) throw new Error(t('canvas:takeOver.failed'))
  })().finally(() => { if (pendingTakeOvers.get(key) === transfer) pendingTakeOvers.delete(key) })
  pendingTakeOvers.set(key, transfer)
  return transfer
}

/** Each ownership epoch admits one human interaction, regardless of event kind. */
export function useTakeOver(workspaceId: string, panelId: string, acknowledgeHumanOwner = false): () => void {
  const owner = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.panels[panelId]?.owner ?? null)
  const epoch = useRef<{ owner: string | null; sent: boolean }>({ owner, sent: false })
  if (epoch.current.owner !== owner) epoch.current = { owner, sent: false }
  return useCallback(() => {
    if (!owner || (owner.startsWith('human:') && !acknowledgeHumanOwner) || epoch.current.sent) return
    epoch.current.sent = true
    void takeOverPanel(workspaceId, panelId).catch(() => { epoch.current.sent = false })
  }, [owner, workspaceId, panelId, acknowledgeHumanOwner])
}
