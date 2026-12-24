import { Tooltip } from '../ui/Tooltip'
// The status dot beside a remote workspace that isn't connected (phase 23
// Frontend Build Spec C-12). Amber pulsing means working; amber follows a card
// with the amber icon (something to do); red means it can't reach or set up. Reconnecting stays clickable (Reconnect now); not set up sets up; every
// other stopped state retries and never sets up (a copy needs the card's
// explanation, REQ-009 AC6). A local or healthy workspace shows nothing.
import React from 'react'
import type { WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { endServerUpdate, useServerUpdateStore } from '../stores/serverUpdateStore'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { networkBlockSuffix } from '../lib/workspace/networkBlockText'
import { useT } from '../i18n'

/** The can't-reach reason as the tooltip may show it: never one in main's own
 *  internal words (REQ-005 AC12, INV-01; the card's reason row is the only place
 *  those show), and without its closing full stop, which the sentence adds. */
function plainReason(error: string | undefined): string | null {
  const reason = error?.trim().replace(/[.\s]+$/, '')
  if (!reason || /\b(runtime|daemon)\b/i.test(reason)) return null
  return reason
}

export function RuntimeDot({ workspace }: { workspace: WorkspaceState }): JSX.Element | null {
  const t = useT()
  const runtime = workspaceRuntime(workspace)
  const { status, error } = runtime
  const updateStage = useServerUpdateStore((s) => s.stages[workspace.id])
  // Only remote, non-connected states get a dot.
  if (status === 'local' || status === 'connected') return null

  // A joined server's states (Always-On Server Build Spec C-3): the colour
  // follows the card's icon, amber for something to do at the server, red for
  // can't reach and couldn't start. The update choice, the wait and a blocked
  // update show the card on click; updating is busy, as setting up.
  const info = runtime.updateNeeded
  const joinedUpdate = !updateStage && status === 'updateNeeded' && !!info?.joined && info.side !== 'computer' && !!info.work
  const noUpdateReady = updateStage === 'unavailable' || (joinedUpdate && !info?.updateReady)
  const choosing = joinedUpdate && !noUpdateReady
  const showsCard = choosing || updateStage === 'waiting' || updateStage === 'blocked'
  const updating = updateStage === 'updating'
  const busy = updating || (!updateStage && (status === 'installing' || status === 'connecting'))
  const working = busy || status === 'reconnecting'
  // Every update-needed and doesn't-work card has the amber icon (joined or
  // not, this computer's update and WSL's too), so its dot is amber (§B.4.8;
  // Matt, 2026-12-08).
  const amber = showsCard || noUpdateReady
    || status === 'updateNeeded' || status === 'incompatible'
    || status === 'notRunning' || status === 'notInstalled' || status === 'folderLocked'
    || status === 'servingOff' || status === 'noXvfb'
  const color = working ? 'bg-amber-400 animate-pulse'
    : amber ? 'bg-amber-400 hover:ring-2 hover:ring-amber-400/40'
    : 'bg-red-500 hover:ring-2 hover:ring-red-500/40'
  // Only the can't-reach tooltip carries main's reason: the others would leak
  // its internal wording (INV-01).
  const title = (() => {
    if (updating) return t('common:runtimeLock.updating')
    if (updateStage === 'waiting') return t('workspace:runtimeDot.updateWaiting')
    if (updateStage === 'blocked') return t('workspace:runtimeDot.updateBlocked')
    if (noUpdateReady) return t('workspace:runtimeDot.updateInstall')
    if (choosing) return t('workspace:runtimeDot.updateChoice')
    switch (status) {
      case 'installing': return t('workspace:runtimeDot.installing')
      case 'connecting': return t('workspace:runtimeDot.connecting')
      case 'reconnecting': return t('workspace:runtimeDot.reconnecting')
      case 'missing': return t('workspace:runtimeDot.missing')
      case 'incompatible': return t('workspace:runtimeDot.incompatible')
      case 'updateNeeded': return t('workspace:runtimeDot.updateNeeded')
      case 'notRunning': return t(runtime.quit ? 'workspace:runtimeDot.notRunningQuit' : 'workspace:runtimeDot.notRunning')
      case 'cantStart': return t('workspace:runtimeDot.cantStart')
      case 'notInstalled': return t('workspace:runtimeDot.notInstalled')
      case 'folderLocked': return t('workspace:runtimeDot.folderLocked')
      case 'servingOff': return t('workspace:runtimeDot.servingOff')
      case 'noXvfb': return t('workspace:runtimeDot.noXvfb')
      case 'unreachable':
      case 'disconnected': {
        // A clear Local Network block says so, as the card does (REQ-008 AC7; Build Spec C-3).
        const suffix = status === 'unreachable' ? networkBlockSuffix(runtime.networkBlock) : null
        if (suffix) return t(`workspace:runtimeDot.localNetworkBlocked${suffix}`)
        const reason = plainReason(error)
        return reason ? t('workspace:runtimeDot.unreachableWithError', { error: reason }) : t('workspace:runtimeDot.unreachable')
      }
    }
  })()

  const onClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (busy) return
    const app = useAppStore.getState()
    // The choice is the card's: show it, never retry over it.
    if (showsCard) { void app.selectWorkspace(workspace.id); return }
    // A no-update-ready card's Retry also forgets an earlier choice.
    if (updateStage) endServerUpdate(workspace.id)
    if (status === 'missing') void app.installRuntime(workspace.id)
    else void app.retryRuntime(workspace.id)
  }

  return (
    <Tooltip label={title}><button
      data-runtime-dot={status}
      data-testid="runtime-dot"
      aria-label={title}
      className={`flex-shrink-0 w-2 h-2 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${color}`}
      disabled={busy}

      onClick={onClick}
    /></Tooltip>
  )
}
