import { useCallback, useEffect, useState } from 'react'
import { CloudWarning, CloudArrowDown, CircleNotch, PlugsConnected } from '@phosphor-icons/react'
import { useAppStore, useSelectedWorkspace } from '../stores/appStore'
import { workspaceRuntime, type WorkspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { networkBlockSuffix, openLocalNetworkSettings } from '../lib/workspace/networkBlockText'
import { useChooserStore } from '../chooser/chooserStore'
import { BACKDROP, CARD_SURFACE, btn } from './Modal'
import { useT } from '../i18n'
import type { ServerWorkItem } from '../../shared/types'
import type { SignInNeeded } from '../../shared/serverSignIn'
import { chooseServerUpdate, endServerUpdate, useServerUpdateStore } from '../stores/serverUpdateStore'
import { ServerUpdateChoice } from './ServerUpdateChoice'
import {
  isRemoteRuntimeConnection,
  runtimeConnectionLabel,
  runtimeServerName,
} from '../../shared/runtimeConnection'

// The connection card over the main canvas while the selected remote
// workspace's server isn't usable (phase 23 Frontend Build Spec C-1; the joined
// server's states: Always-On Server Build Spec C-1). One card,
// every state: icon → title → server label → explanation or reason → buttons.
// It blocks the dead panels beneath; scoped to the canvas host (z-10, under the
// z-20 sidebars), so the sidebar stays live. For a LOCAL workspace it shows a
// spinner-only blocker while the built-in server program comes up; for a
// connected workspace it renders nothing. Reads workspaceRuntime(workspace)
// plus the global LOCAL phase.

/** Epoch ms, refreshed twice a second while `active` (the reconnect countdown). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/** Seconds until the next reconnect attempt, or null while one is running (or due). */
export function secondsUntilNextTry(runtime: Pick<WorkspaceRuntime, 'attempting' | 'nextAttemptAt'>, now: number): number | null {
  if (runtime.attempting || runtime.nextAttemptAt === undefined) return null
  const seconds = Math.ceil((runtime.nextAttemptAt - now) / 1000)
  return seconds > 0 ? seconds : null
}

type Icon = 'spin' | 'setUp' | 'failed' | 'mismatch'

interface CardView {
  icon: Icon
  title: string
  explanation?: string
  /** Can't reach only: the underlying message (REQ-004 AC4). */
  reason?: string
  primary?: { label: string; onClick: () => void; icon: 'setUp' | 'plug' | null; disabled?: boolean; testId?: string }
  /** The update choice's "Update now and stop this work" (`btn.dangerOutline`). */
  danger?: { label: string; onClick: () => void }
  /** The server's running work (Always-On Server C-2), under the explanation. */
  work?: readonly ServerWorkItem[]
  /** May be asleep: the server's sleep setting, on its own line. */
  sleepSetting?: string
  /** May be asleep, Local Network blocked, or quit there: the retry or look
   *  countdown, on its own line. */
  countdown?: string
  retry?: boolean
  /** A second, secondary action after Retry (identity changed: Clear the saved identity). */
  secondary?: { label: string; onClick: () => void; testId?: string }
  /** The card's `data-runtime-card`, when it isn't the runtime's status. */
  card?: string
}

export function RuntimeLockOverlay(): JSX.Element | null {
  const t = useT()
  const workspace = useSelectedWorkspace()
  const retryRuntime = useAppStore((s) => s.retryRuntime)
  const installRuntime = useAppStore((s) => s.installRuntime)
  const localRuntimePhase = useAppStore((s) => s.localRuntimePhase)

  const wsId = workspace?.id
  const runtime = workspaceRuntime(workspace)
  const now = useNow(runtime.status === 'reconnecting' || runtime.asleep === true || !!runtime.networkBlock || (runtime.status === 'notRunning' && runtime.quit === true))
  // A joined server's update, chosen on this computer (Always-On Server REQ-005).
  const updateStage = useServerUpdateStore((s) => (wsId ? s.stages[wsId] : undefined))
  const keptWork = useServerUpdateStore((s) => (wsId ? s.work[wsId] : undefined))
  const updateBlock = useServerUpdateStore((s) => (wsId ? s.blocked[wsId] : undefined))
  useEffect(() => {
    if (wsId && updateStage && runtime.editable) endServerUpdate(wsId)
  }, [wsId, updateStage, runtime.editable])

  const onRetry = useCallback(() => {
    if (!wsId) return
    endServerUpdate(wsId)
    void retryRuntime(wsId)
  }, [wsId, retryRuntime])
  const onUpdate = useCallback((stopWork: boolean) => { if (wsId) void chooseServerUpdate(wsId, stopWork) }, [wsId])
  const onInstall = useCallback(() => { if (wsId) void installRuntime(wsId) }, [wsId, installRuntime])
  // Sign in again is focused when the card shows it (C-46), unless a dialog or the
  // chooser's card over the window has the focus.
  const focusOnShow = useCallback((button: HTMLButtonElement | null) => {
    if (button && !document.activeElement?.closest('[role="dialog"], [role="alertdialog"], [data-chooser]')) button.focus({ preventScroll: true })
  }, [])

  // Local workspace: a minimal loading blocker — just the blurred block + a
  // spinner, no recovery actions (the local server program self-heals) — while
  // the built-in one is still coming up. `null` = not seeded yet, still loading.
  if (workspace && runtime.status === 'local') {
    const loading =
      localRuntimePhase === null ||
      localRuntimePhase === 'connecting' ||
      localRuntimePhase === 'installing'
    if (!loading) return null
    return (
      <div data-testid="local-runtime-loading" className={`modal-backdrop-in absolute inset-0 z-10 flex items-center justify-center select-none ${BACKDROP}`}>
        <CircleNotch size={24} className="text-muted animate-spin" />
      </div>
    )
  }

  // Editable (connected) → no lock at all.
  if (!workspace || runtime.editable) return null

  const connection = workspace.connection
  const label = isRemoteRuntimeConnection(connection) ? runtimeConnectionLabel(connection) : null
  // Sign in again (or the saved identity cleared) runs in the chooser's card over this
  // window (C-43's S2, then A5 to A8); signed in, the workspace reconnects (REQ-030 AC2).
  const signInAgain = (need: SignInNeeded) => {
    if (connection?.kind !== 'server' || !label) return
    const id = workspace.id
    useChooserStore.getState().requestSignIn({
      start: { user: connection.user ?? '', host: connection.host, ...(connection.port != null ? { port: connection.port } : {}) },
      server: label,
      need,
      asked: need === 'identity-changed',
      then: () => { useChooserStore.getState().hide(); void retryRuntime(id) },
      cancelled: () => useChooserStore.getState().hide(),
    })
  }
  // The card names the server by its computer's name once it has said it, else the address
  // (DGAP-032); the bodies that ask for a set-up keep the address (`label`).
  const serverLabel = isRemoteRuntimeConnection(connection) ? runtimeServerName(connection) : null
  // Spinners never come with buttons, except Reconnecting (Build Spec §B.4.4).
  const isBusy = updateStage === 'updating' || (!updateStage && (runtime.status === 'installing' || runtime.status === 'connecting'))
  const retryButton = { label: t('common:runtimeLock.retry'), onClick: onRetry, icon: 'plug' as const }

  const updateNowStop = { label: t('common:runtimeLock.updateNowStop'), onClick: () => onUpdate(true) }
  const serverWork = runtime.updateNeeded?.work ?? keptWork ?? []

  const view = ((): CardView => {
    // The person chose to update the joined server (Build Spec C-1): the card
    // follows that choice, whatever the retries in between show.
    switch (updateStage) {
      case 'waiting':
        return { icon: 'spin', title: t('common:runtimeLock.waiting'), explanation: t('common:runtimeLock.waitingBody'), work: serverWork, danger: updateNowStop }
      case 'updating':
        return { icon: 'spin', title: t('common:runtimeLock.updating'), explanation: t('common:runtimeLock.updatingBody') }
      case 'blocked': {
        // The server's own quit gate stopped its restart (REQ-005 AC7).
        const body = updateBlock === 'chat' ? 'updateBlockedChat' : updateBlock === 'extension' ? 'updateBlockedExtension' : 'updateBlockedOther'
        return { icon: 'mismatch', title: t('common:runtimeLock.updateBlocked'), explanation: t(`common:runtimeLock.${body}`), primary: retryButton }
      }
      case 'unavailable': {
        // It had no update ready after all: the no-update-ready card (REQ-005 AC6).
        const info = runtime.updateNeeded
        return {
          icon: 'mismatch',
          title: t('common:runtimeLock.updateChoice'),
          explanation: info ? t('common:runtimeLock.updateInstallBody', { server: info.serverRelease ?? '', local: info.localRelease }) : undefined,
          primary: retryButton,
        }
      }
      case 'unreachable':
        return { icon: 'failed', title: t('common:runtimeLock.updateChoice'), explanation: t('common:runtimeLock.updateUnreachableBody'), primary: retryButton }
      default:
        break
    }
    switch (runtime.status) {
      case 'installing':
        return { icon: 'spin', title: t('common:runtimeLock.installing'), explanation: t('common:runtimeLock.installingBody') }
      case 'connecting':
        return { icon: 'spin', title: t('common:runtimeLock.connecting') }
      case 'reconnecting': {
        const seconds = secondsUntilNextTry(runtime, now)
        const time = runtime.droppedAt !== undefined
          ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(runtime.droppedAt)
          : null
        const explanation = time
          ? (seconds === null
              ? t('common:runtimeLock.reconnectingTrying', { time })
              : t('common:runtimeLock.reconnectingBody', { time, count: seconds }))
          : (seconds === null ? t('common:runtimeLock.tryingNow') : t('common:runtimeLock.nextTry', { count: seconds }))
        return {
          icon: 'spin',
          title: t('common:runtimeLock.reconnecting'),
          explanation,
          // Disabled while an attempt runs (or is due). A status with no
          // schedule at all keeps it usable, so it can never be stuck.
          primary: { label: t('common:runtimeLock.reconnectNow'), onClick: onRetry, icon: 'plug', disabled: runtime.attempting === true || (runtime.nextAttemptAt !== undefined && seconds === null) },
        }
      }
      case 'missing':
        return {
          icon: 'setUp',
          title: t('common:runtimeLock.missing'),
          explanation: t('common:runtimeLock.missingBody'),
          primary: { label: t('common:runtimeLock.setUp'), onClick: onInstall, icon: 'setUp' },
        }
      case 'incompatible': {
        const info = runtime.incompatible
        const explanation = info
          ? t(info.newer === 'server' ? 'common:runtimeLock.incompatibleBodyServerNewer' : 'common:runtimeLock.incompatibleBodyServerOlder', { server: info.serverRelease, local: info.localRelease })
          : undefined
        return {
          icon: 'mismatch',
          title: t('common:runtimeLock.incompatible'),
          explanation,
          primary: { label: t('common:runtimeLock.setUp'), onClick: onInstall, icon: 'setUp' },
          retry: true,
        }
      }
      case 'updateNeeded': {
        const info = runtime.updateNeeded
        const onComputer = info?.side === 'computer'
        // A joined server older than the contract that said what runs there:
        // the update choice, or the offer when nothing runs (Build Spec C-1, C-2).
        if (info?.joined && !onComputer && info.work) {
          const releases = { server: info.serverRelease ?? '', local: info.localRelease }
          // No update downloaded there (every build today): it must be installed
          // there; nothing here would stop it, so no list (REQ-005 AC6).
          if (!info.updateReady) {
            return { icon: 'mismatch', title: t('common:runtimeLock.updateChoice'), explanation: t('common:runtimeLock.updateInstallBody', releases), primary: retryButton }
          }
          if (info.work.length > 0) {
            return {
              icon: 'mismatch',
              title: t('common:runtimeLock.updateChoice'),
              explanation: t('common:runtimeLock.updateChoiceBody', releases),
              work: info.work,
              primary: { label: t('common:runtimeLock.waitUntilIdle'), onClick: () => onUpdate(false), icon: null },
              danger: updateNowStop,
            }
          }
          return {
            icon: 'mismatch',
            title: t('common:runtimeLock.updateChoice'),
            explanation: t('common:runtimeLock.updateOfferBody', releases),
            primary: { label: t('common:runtimeLock.updateNow'), onClick: () => onUpdate(true), icon: null },
          }
        }
        // A joined server that couldn't say what runs there: its body about
        // copying doesn't apply; Retry only.
        const explanation = !info || (info.joined && !onComputer)
          ? undefined
          : info.serverRelease === undefined
            ? t('common:runtimeLock.updateNoCopyBody', { label: label ?? '' })
            : t(onComputer ? 'common:runtimeLock.updateOnComputerBody' : 'common:runtimeLock.updateOnServerBody', { server: info.serverRelease, local: info.localRelease })
        return {
          icon: 'mismatch',
          title: t(onComputer ? 'common:runtimeLock.updateOnComputer' : 'common:runtimeLock.updateOnServer'),
          explanation,
          primary: retryButton,
        }
      }
      // A joined server (Always-On Server REQ-003; Build Spec C-1).
      case 'notRunning': {
        // After a quit there, main looks every 10 s for it serving again and
        // rejoins by itself; the line under the text says so (Always-On Server
        // Fixes REQ-022, Build Spec C-1; Matt, 2026-12-12). It never starts it.
        const looking = runtime.quit === true && (runtime.attempting === true || runtime.nextAttemptAt !== undefined)
        const seconds = secondsUntilNextTry(runtime, now)
        return {
          icon: 'mismatch',
          title: t('common:runtimeLock.notRunning'),
          explanation: t(runtime.quit ? 'common:runtimeLock.notRunningQuitBody' : 'common:runtimeLock.notRunningBody'),
          countdown: !looking ? undefined : seconds === null ? t('common:runtimeLock.lookingAgainNow') : t('common:runtimeLock.lookingAgainIn', { seconds }),
          // After a quit there only this starts it again (run log Parked 4 A);
          // otherwise Retry runs the start command again.
          primary: runtime.quit ? { label: t('common:runtimeLock.startThere'), onClick: onRetry, icon: 'plug' } : retryButton,
        }
      }
      case 'cantStart':
        return { icon: 'failed', title: t('common:runtimeLock.cantStart'), explanation: t('common:runtimeLock.cantStartBody'), primary: retryButton }
      case 'notInstalled':
        return { icon: 'mismatch', title: t('common:runtimeLock.notInstalled'), explanation: t('common:runtimeLock.notInstalledBody'), primary: retryButton }
      case 'folderLocked':
        return { icon: 'mismatch', title: t('common:runtimeLock.folderLocked'), explanation: t('common:runtimeLock.folderLockedBody'), primary: retryButton }
      // The server's switch is off (REQ-003 AC7, REQ-029): where to turn it on
      // there, Retry only, no countdown; nothing there is changed from here.
      case 'servingOff':
        return { icon: 'mismatch', title: t('common:runtimeLock.servingOff'), explanation: t('common:runtimeLock.servingOffBody'), primary: retryButton }
      // A Linux server with no display and no xvfb (REQ-003 AC8): no reason row,
      // the start command's own text isn't shown (distributions differ).
      case 'noXvfb':
        return { icon: 'mismatch', title: t('common:runtimeLock.noXvfb'), explanation: t('common:runtimeLock.noXvfbBody'), primary: retryButton }
      case 'unreachable': {
        // This computer's operating system clearly blocked it from the home
        // network (REQ-008 AC1, AC2; Build Spec C-1): what to turn on, the
        // setting's button first, Retry secondary, no reason row and no sleep
        // line. Any other failure keeps today's card below.
        // This computer's key refused there (S2's runtime card), or the server's identity
        // changed (A3's texts): no password is asked here (REQ-030 AC2 to AC4).
        if (runtime.signIn === 'refused' && connection?.kind === 'server') {
          return {
            card: 'signInRefused',
            icon: 'failed',
            title: t('common:runtimeLock.unreachable'),
            explanation: t('common:runtimeLock.signInRefusedBody', { label: label ?? '' }),
            primary: { label: t('common:runtimeLock.signInAgain'), onClick: () => signInAgain('refused'), icon: null, testId: 'sign-in-again' },
            retry: runtime.hasConnection,
          }
        }
        if (runtime.signIn === 'identity-changed' && connection?.kind === 'server') {
          return {
            card: 'identityChanged',
            icon: 'failed',
            title: t('common:runtimeLock.unreachable'),
            explanation: `${t('workspace:chooser.identityChanged.note', { server: label ?? '' })}\n${t('workspace:chooser.identityChanged.body')}`,
            primary: runtime.hasConnection ? retryButton : undefined,
            secondary: { label: t('workspace:chooser.identityChanged.clear'), onClick: () => signInAgain('identity-changed'), testId: 'clear-identity' },
          }
        }
        const suffix = networkBlockSuffix(runtime.networkBlock)
        if (suffix) {
          const scheduled = runtime.attempting === true || runtime.nextAttemptAt !== undefined
          const seconds = secondsUntilNextTry(runtime, now)
          return {
            card: 'localNetworkBlocked',
            icon: 'failed',
            title: t('common:runtimeLock.unreachable'),
            explanation: t(`common:runtimeLock.localNetworkBlocked${suffix}`),
            countdown: !scheduled ? undefined : seconds === null ? t('common:runtimeLock.tryingNow') : t('common:runtimeLock.nextTry', { count: seconds }),
            primary: { label: t(`common:runtimeLock.openLocalNetworkSettings${suffix}`), onClick: openLocalNetworkSettings, icon: null, testId: 'open-local-network-settings' },
            retry: runtime.hasConnection,
          }
        }
        if (runtime.asleep) {
          // No answer at all: it may be asleep or off. While retries go on, the
          // shipped countdown follows on the next line.
          const scheduled = runtime.attempting === true || runtime.nextAttemptAt !== undefined
          const seconds = secondsUntilNextTry(runtime, now)
          const countdown = !scheduled ? null : seconds === null ? t('common:runtimeLock.tryingNow') : t('common:runtimeLock.nextTry', { count: seconds })
          // The server's own sleep setting, by the platform its last hello
          // reported: words only, nothing here changes it (REQ-003 AC2).
          const platform = connection?.kind === 'server' ? connection.serverPlatform : undefined
          const setting = platform === 'darwin' ? 'asleepSettingDarwin' : platform === 'linux' ? 'asleepSettingLinux' : 'asleepSettingUnknown'
          return {
            icon: 'failed',
            title: t('common:runtimeLock.unreachable'),
            explanation: t('common:runtimeLock.asleepBody'),
            sleepSetting: t(`common:runtimeLock.${setting}`),
            countdown: countdown ?? undefined,
            reason: runtime.error,
            primary: runtime.hasConnection ? retryButton : undefined,
          }
        }
        return {
          icon: 'failed',
          title: t('common:runtimeLock.unreachable'),
          reason: runtime.error,
          primary: runtime.hasConnection ? retryButton : undefined,
        }
      }
      case 'disconnected':
      default:
        // `disconnected` is legacy (main sends `reconnecting` now): treat it as
        // can't reach, with no Delete. (`local` and `connected` returned above.)
        return {
          icon: 'failed',
          title: t('common:runtimeLock.unreachable'),
          reason: runtime.error,
          primary: runtime.hasConnection ? retryButton : undefined,
        }
    }
  })()

  return (
    <>
      <div className={`modal-backdrop-in absolute inset-0 z-10 flex items-center justify-center select-none ${BACKDROP}`}>
        <div data-runtime-card={view.card ?? runtime.status} data-update-stage={updateStage} className={`modal-card-in w-[300px] max-w-[90%] flex flex-col items-center gap-3 px-6 py-7 ${CARD_SURFACE}`}>
          {view.icon === 'spin' ? (
            <CircleNotch data-card-icon size={24} className="text-muted animate-spin" />
          ) : view.icon === 'setUp' ? (
            <CloudArrowDown data-card-icon size={24} weight="fill" className="text-focus-blue animate-pulse" />
          ) : view.icon === 'mismatch' ? (
            <CloudWarning data-card-icon size={24} weight="fill" className="text-status-waiting" />
          ) : (
            <CloudWarning data-card-icon size={24} weight="fill" className="text-status-failed" />
          )}

          <div data-card-title className="text-[13px] font-medium text-primary text-center">{view.title}</div>
          {serverLabel && <div data-card-label className="-mt-2 text-[11px] text-muted">{serverLabel}</div>}

          {view.explanation && (
            <div data-card-explanation className="w-full text-center text-[11px] leading-[16.5px] text-muted whitespace-pre-line">
              {view.explanation}
              {view.sleepSetting && <span data-card-sleep-setting className="block mt-1.5">{view.sleepSetting}</span>}
              {view.countdown && <span data-card-countdown className="block mt-1.5">{view.countdown}</span>}
            </div>
          )}

          {view.work && <ServerUpdateChoice work={view.work} />}

          {view.reason && (
            <div data-card-reason className="w-full text-center text-[11px] text-muted whitespace-pre-wrap break-words max-h-20 overflow-auto">
              {view.reason}
            </div>
          )}

          {!isBusy && (view.primary || view.danger || view.retry || view.secondary) && (
            <div data-card-buttons className="flex flex-wrap items-center justify-center gap-2 mt-1">
              {view.primary && (
                <button ref={view.card === 'signInRefused' ? focusOnShow : undefined} className={btn.primary} onClick={view.primary.onClick} disabled={view.primary.disabled} data-btn={view.primary.testId}>
                  {view.primary.icon === 'setUp' ? (
                    <CloudArrowDown size={14} />
                  ) : view.primary.icon === 'plug' ? (
                    <PlugsConnected size={14} />
                  ) : null}
                  {view.primary.label}
                </button>
              )}
              {view.danger && (
                <button className={btn.dangerOutline} onClick={view.danger.onClick}>
                  {view.danger.label}
                </button>
              )}
              {view.retry && (
                <button className={btn.secondary} onClick={onRetry}>
                  {t('common:runtimeLock.retry')}
                </button>
              )}
              {view.secondary && (
                <button className={btn.secondary} onClick={view.secondary.onClick} data-btn={view.secondary.testId}>
                  {view.secondary.label}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

    </>
  )
}
