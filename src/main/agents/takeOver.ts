import { englishT } from '../../shared/i18n'
import type { Actor } from '../../shared/types'
import type { SpawnCaller } from '../../shared/teams'
import type { InterruptStore } from '../interrupts/interruptStore'
import type { createLockStore } from '../locks/lockStore'
import log from '../logger'
import { teamError } from './spawn'
import { BRAND } from '../../shared/brand'

const terminalNotices = new Map<string, string>()
const noticeKey = (workspaceId: string, panelId: string, actorId: string) => `${workspaceId}\0${panelId}\0${actorId}`
export function consumePanelNotice(workspaceId: string, panelId: string, actorId: string): string | undefined {
  const key = noticeKey(workspaceId, panelId, actorId)
  const text = terminalNotices.get(key); terminalNotices.delete(key); return text
}

export function takeoverNarrative(name: string): string { return `The human took over panel ${name}. Your model of it is stale; if you get it back, re-read its state before acting.` }
export function createTakeOver(deps: {
  locks(workspaceId: string): ReturnType<typeof createLockStore>
  actor(id: string): Actor | undefined
  human(): Actor | undefined
  panel(workspaceId: string, panelId: string): { name?: string; title?: string; type?: string } | undefined
  interrupts: InterruptStore
  transfer(workspaceId: string, panelId: string, expected: { actorId: string; sessionKey: string }, next: { actorId: string; sessionKey: string }): void
  deliver(actorId: string, text: string): Promise<void>
  wake(actorId: string, text: string): Promise<void>
  warn(message: string): void
  claimUnclaimed?(workspaceId: string, panelId: string): { ok: boolean; owner?: string; changed?: boolean }
  claimApprovedTerminal?(workspaceId: string, panelId: string, actorId: string, sessionKey: string): Promise<{ ok: boolean; message?: string }>
  humanInteraction?(workspaceId: string, panelId: string): void
}) {
  const watched = new Map<string, () => void>()
  function deliver(workspaceId: string, panelId: string, actorId: string, text: string, wake = false) {
    if (actorId.startsWith('agent:')) terminalNotices.set(noticeKey(workspaceId, panelId, actorId), text)
    void (wake ? deps.wake(actorId, text) : deps.deliver(actorId, text)).catch(error => {
      deps.warn(`Panel ${panelId} notification to ${actorId} failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const requestSessions = new Map<string, string>()
  const lockFor = (workspaceId: string, panelId: string) => deps.locks(workspaceId).list({ resource: `panel:${panelId}` })[0]
  const nameFor = (workspaceId: string, panelId: string) => { const panel = deps.panel(workspaceId, panelId); return panel?.name ?? panel?.title ?? panelId }
  const pending = (workspaceId: string, panelId: string) => deps.interrupts.listAllPending().filter(record => record.workspaceId === workspaceId && record.reason === 'claim-return-request' && 'panelId' in record.payload && record.payload.panelId === panelId)
  function watch(workspaceId: string) {
    if (watched.has(workspaceId)) return
    watched.set(workspaceId, deps.locks(workspaceId).subscribe(() => {
      for (const record of deps.interrupts.listAllPending()) {
        if (record.workspaceId !== workspaceId || record.reason !== 'claim-return-request' || !('panelId' in record.payload)) continue
        const lock = lockFor(workspaceId, record.payload.panelId)
        const awaitingUnclaimedTerminal = deps.panel(workspaceId, record.payload.panelId)?.type === 'terminal' && !lock
        if (!awaitingUnclaimedTerminal && (!lock || deps.actor(lock.holderActorId)?.kind !== 'human')) deps.interrupts.resolve(record.id, 'cancel', { cancelledBy: 'human' })
      }
    }))
  }
  const unsubscribe = deps.interrupts.subscribe((record, event) => {
    if (event !== 'resolved' || record.reason !== 'claim-return-request' || !('panelId' in record.payload)) return
    const sessionKey = requestSessions.get(record.id)
    requestSessions.delete(record.id)
    const { panelId } = record.payload
    const panelLabel = `${nameFor(record.workspaceId, panelId)} (${panelId})`
    const panelType = deps.panel(record.workspaceId, panelId)?.type
    const readHint = panelType === 'cateAgent'
      ? `If the task needs conversation content, read it with read_panel_messages or ${BRAND.pinned.cliCommand} panel messages ${panelId}.`
      : panelType === 'terminal' ? 'Re-read its screen before input; no keystrokes were queued.' : 'Check its current state if the task needs it.'
    if (record.resolution === 'accept') {
      const lock = lockFor(record.workspaceId, panelId)
      const actor = deps.actor(record.actor.id)
      if (!lock && deps.panel(record.workspaceId, panelId)?.type === 'terminal' && actor && !actor.endedAt && sessionKey && deps.claimApprovedTerminal) {
        void deps.claimApprovedTerminal(record.workspaceId, panelId, actor.id, sessionKey).then(result => {
          deliver(record.workspaceId, panelId, actor.id, result.ok
            ? `Ownership approved: panel ${panelLabel} is yours. Re-read its screen before input; no keystrokes were queued.`
            : `Panel ${panelLabel} could not be claimed: ${result.message ?? 'ownership changed'}. Check ownership before acting.`, true)
        }).catch(error => deliver(record.workspaceId, panelId, actor.id, `Panel ${panelLabel} could not be claimed: ${String(error)}.`, true))
        return
      }
      if (!lock || deps.actor(lock.holderActorId)?.kind !== 'human' || !actor || actor.endedAt || !sessionKey) {
        const notice = englishT('agent:panelTakeover.giveBackFailed', { panel: String(panelLabel), readHint: String(readHint) })
        deps.warn(notice)
        if (actor && !actor.endedAt) deliver(record.workspaceId, panelId, actor.id, notice, true)
        return
      }
      try {
        deps.transfer(record.workspaceId, panelId, { actorId: lock.holderActorId, sessionKey: lock.sessionKey }, { actorId: actor.id, sessionKey })
      } catch (error) {
        const notice = englishT('agent:panelTakeover.transferFailed', { panel: String(panelLabel), detail: String(error instanceof Error ? error.message : String(error)), nextStep: String(readHint) })
        deps.warn(notice)
        deliver(record.workspaceId, panelId, actor.id, notice, true)
        return
      }
      deliver(record.workspaceId, panelId, actor.id, `Ownership approved: the human gave panel ${panelLabel} back to you. Ownership has returned. Continue the original task; the transfer itself is not a request to close the panel. No further human message is needed; this notification resumes your work. ${readHint}`, true)
    } else if (record.resolution === 'decline' && deps.actor(record.actor.id) && !deps.actor(record.actor.id)?.endedAt) {
      deliver(record.workspaceId, panelId, record.actor.id, `Ownership declined: the human kept panel ${panelLabel}. You may still read its visible conversation if the task needs its content. Do not close it.`, true)
    }
  })
  return {
    takeOver(workspaceId: string, panelId: string, humanSessionKey: string) {
      const lock = lockFor(workspaceId, panelId)
      const previous = lock && deps.actor(lock.holderActorId)
      const human = deps.human()
      if (!lock && human && deps.claimUnclaimed) return deps.claimUnclaimed(workspaceId, panelId)
      if (human && previous?.id === human.id) deps.humanInteraction?.(workspaceId, panelId)
      if (!lock || previous?.kind !== 'agent' || !human || !deps.panel(workspaceId, panelId)) return { ok: true, changed: false }
      deps.transfer(workspaceId, panelId, { actorId: previous.id, sessionKey: lock.sessionKey }, { actorId: human.id, sessionKey: humanSessionKey })
      const narrative = takeoverNarrative(nameFor(workspaceId, panelId))
      deps.interrupts.create({ actor: human, workspaceId, source: 'system', reason: 'human-took-over', recipientActorId: previous.id,
        payload: { panelId }, narrative, affordances: {} })
      deliver(workspaceId, panelId, previous.id, narrative)
      return { ok: true, changed: true, owner: human.id }
    },
    requestClaim(caller: SpawnCaller, panelId: string, narrative: string) {
      if (!deps.actor(caller.actor.id) || deps.actor(caller.actor.id)?.endedAt) throw teamError('no-such-actor', englishT('agent:panelTakeover.actorEnded'))
      if (caller.actor.kind !== 'agent') throw teamError('bad-args', englishT('agent:panelTakeover.agentRequired'))
      if (typeof narrative !== 'string' || !narrative.trim()) throw teamError('bad-args', englishT('agent:panelTakeover.narrativeRequired'))
      const lock = lockFor(caller.workspaceId, panelId)
      const unclaimedTerminal = !lock && deps.panel(caller.workspaceId, panelId)?.type === 'terminal'
      if (!unclaimedTerminal && (!lock || deps.actor(lock.holderActorId)?.kind !== 'human')) throw teamError('bad-args', englishT('agent:panelTakeover.panelNotHeld', { panel: String(panelId) }))
      const existing = pending(caller.workspaceId, panelId).find(record => record.actor.id === caller.actor.id)
      if (existing) return { interruptId: existing.id }
      watch(caller.workspaceId)
      const record = deps.interrupts.create({ actor: caller.actor, workspaceId: caller.workspaceId, askerPanelId: caller.panelId,
        source: 'cate-ask', reason: 'claim-return-request', surfaceId: panelId, payload: { panelId, ...(unclaimedTerminal ? { initialClaim: true } : {}) }, narrative, affordances: { accept: true, decline: true, cancel: true } })
      requestSessions.set(record.id, caller.sessionKey)
      return { interruptId: record.id }
    },
    dispose() { unsubscribe(); for (const off of watched.values()) off() },
  }
}

let service: ReturnType<typeof createTakeOver> | undefined
export async function getTakeOver() {
  if (service) return service
  const [{ actorStore }, { getWorkspaceLockStore }, { getWindowPanels }, { getInterruptStore }, { transferPanelClaim, markWorkerHostHumanInteraction, claimUnclaimedWorkerHostAsHuman, claimApprovedTerminalForActor }, { codingManager }, { HUMAN_PROCESS_SESSION_KEY }] = await Promise.all([
    import('../actorStore'), import('../locks/lockStore'), import('../windowPanels'), import('../interrupts/ipcInterrupts'), import('../extensions/extensionHostReverse'), import('../../agent/main/codingManager'), import('../../shared/actorIds'),
  ])
  return service ??= createTakeOver({ locks: getWorkspaceLockStore, actor: id => actorStore.getActor(id), human: () => actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY),
    panel: (workspaceId, panelId) => getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === panelId),
    interrupts: getInterruptStore(), humanInteraction: markWorkerHostHumanInteraction, claimUnclaimed: claimUnclaimedWorkerHostAsHuman, claimApprovedTerminal: claimApprovedTerminalForActor, warn: message => log.warn(message), transfer: transferPanelClaim, deliver: (actorId, text) => codingManager.deliverActorMessage(actorId, text), wake: (actorId, text) => codingManager.wakeActor(actorId, text) })
}
