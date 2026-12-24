import { interruptPresentationPanel } from '../../shared/interruptPresentation'
import { useAppStore } from '../stores/appStore'
import { presentationPanels } from './interruptSurface'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { create } from 'zustand'
import type { Interrupt } from '../../shared/types'
import type { ElectronAPI } from '../../shared/electron-api'
import log from '../lib/logger'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { useStatusStore } from '../stores/statusStore'
import { requiresAttention } from '../../shared/attention'
import { t } from '../../shared/i18n'
import { countStoreUpdates } from '../lib/perf/workCounts'

type InterruptSnapshot = { pending: Interrupt[]; resolvedIds: string[]; resolved?: Interrupt[]; drafts?: Record<string, import('../../shared/types').InterruptAnswerDraft> }
export const useInterruptStore = create<InterruptSnapshot>(() => ({ pending: [], resolvedIds: [] }))

let unsubscribe: (() => void) | undefined
/** Projection only. Main owns all transitions, including responses from other windows. */
export function subscribeToInterruptState(): () => void {
  if (unsubscribe) return unsubscribe
  let active = true
  let receivedBroadcast = false
  const stopDismiss = window.electronAPI.onNeedsYouDismissed?.(panelId => { void suppressDetector(panelId) })
  const stop = window.electronAPI.onInterruptState(snapshot => {
    receivedBroadcast = true
    if (active) useInterruptStore.setState(snapshot)
  })
  void window.electronAPI.interruptState().then(snapshot => {
    if (active && !receivedBroadcast) useInterruptStore.setState(snapshot)
  }).catch(error => log.warn('[interruptStore] snapshot failed', error))
  unsubscribe = () => { active = false; stop(); stopDismiss?.(); unsubscribe = undefined }
  return unsubscribe
}

/** Pending records associated with a panel, including passive change arrivals. */
export function panelInterrupts(pending: readonly Interrupt[], workspaceId: string | undefined, panelId: string | undefined): Interrupt[] {
  return panelId ? pending.filter(record => record.state === 'pending' && !record.mergedInto
    && record.workspaceId === workspaceId && interruptPresentationPanel(record, id => !!useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.panels[id] || useWindowPanelStore.getState().panels.some(p => p.workspaceId === workspaceId && p.panelId === id), presentationPanels(record.workspaceId)) === panelId) : []
}

export function panelNeedsInput(pending: readonly Interrupt[], workspaceId: string | undefined, panelId: string | undefined): boolean {
  return panelAlertInterrupts(pending, workspaceId, panelId).length > 0
}

export function panelAlertInterrupts(pending: readonly Interrupt[], workspaceId: string | undefined, panelId: string | undefined): Interrupt[] {
  return panelInterrupts(pending, workspaceId, panelId).filter(record => record.seenAt == null && requiresAttention(record))
}

export async function dismissNeedsYou(target: Parameters<ElectronAPI['needsYouDismiss']>[0]): Promise<void> {
  try {
    const { seen, failed } = await window.electronAPI.needsYouDismiss(target)
    if (failed.length) {
      const text = t('context:interrupts.dismissFailed', { failed: failed.length, total: seen.length + failed.length })
      showTransientNotice({ state: 'warning', lead: text, text })
    } else if (typeof target === 'string') await suppressDetector(target)
  } catch (error) {
    log.warn('[interruptStore] dismiss failed', error)
    const text = t('context:interrupts.dismissFailed', { failed: 1, total: 1 })
    showTransientNotice({ state: 'warning', lead: text, text })
  }
}

async function suppressDetector(panelId: string): Promise<void> {
  useStatusStore.getState().suppressNeedsInput(panelId)
  const { terminalRegistry } = await import('../lib/terminal/terminalRegistry')
  const ptyId = terminalRegistry.ptyIdForPanel(panelId)
  if (ptyId) useStatusStore.getState().suppressNeedsInput(ptyId)
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('interrupts', useInterruptStore)
