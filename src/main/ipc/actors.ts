import { dialog, ipcMain } from 'electron'
import type { ActorSettingsView } from '../../shared/types'
import { englishText, t, type AppKey, type MessageRef } from '../../shared/i18n'
import { refOf, tagErrors } from '../../shared/i18n/messageError'
import {
  ACTORS_LIST,
  ACTOR_RENAME,
  ACTOR_RENAME_SELF,
  ACTOR_SET_COLOR,
  ACTOR_SELF_ID,
  ACTOR_CONFIRM_PANEL_CLOSE,
  ACTOR_CLAIM_PANEL,
  ACTOR_FORCE_RELEASE_PANEL,
  ACTOR_TERMINATE,
  E2E_ACTOR_ACTIVITY_SET,
  E2E_ACTOR_CAPABILITY_GRANT,
  E2E_ACTOR_CAPABILITY_REVOKE,
  E2E_ACTOR_TARGET_SET,
  E2E_ACTOR_CONFIRM_RESPONSE_SET,
} from '../../shared/ipc-channels'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { actorStore } from '../actorStore'
import { actorCapabilityStore } from '../actorCapabilityStore'
import { actorActivity, type ActorActivitySignal } from '../actorActivity'
import { actorOperations } from '../actorOperations'
import { terminateActorLifecycle } from '../actorLifecycle'
import type { ActorCapability } from '../../shared/types'
import { setActorPanelTargetForE2e } from '../extensions/extensionHostReverse'
import {
  actorPanelTarget,
  claimPanelAsHuman,
  forceReleasePanelAsHuman,
  humanPanelInterruptionConfirmation,
} from '../extensions/extensionHostReverse'

let e2eConfirmationResponse: boolean | undefined

/** `humanPanelInterruptionConfirmation` only ever returns an `active` payload,
 *  because `destructiveConfirmation` returns null for an idle target. Terminate
 *  now confirms on idle too (GAP-064), so widen `activity` for that path. */
type InterruptionConfirmation =
  Omit<NonNullable<ReturnType<typeof humanPanelInterruptionConfirmation>>, 'activity'>
  & { activity: 'active' | 'idle' }

type ConfirmKind = 'interrupt' | 'terminate'

/** A refusal a window shows: `message` stays the fixed English, `messageRef`
 *  is the text on screen. */
function refusal(code: string, key: AppKey) {
  const messageRef: MessageRef = { key }
  return { ok: false as const, code, message: englishText(messageRef), messageRef }
}

/** A thrown refusal as a result. The error's own message is kept; its ref, when
 *  it carries one, rides beside it. */
function thrownRefusal(error: unknown, fallbackCode: string) {
  const coded = error as { code?: unknown; message?: unknown }
  if (typeof coded.message !== 'string') {
    return refusal(typeof coded.code === 'string' ? coded.code : fallbackCode, 'main:actors.errors.refused')
  }
  const messageRef = refOf(error)
  return {
    ok: false as const,
    code: typeof coded.code === 'string' ? coded.code : fallbackCode,
    message: coded.message,
    ...(messageRef ? { messageRef } : {}),
  }
}

export function setActorColor(sessionKey: string, actorId: string | undefined, color: string) {
  try {
    const targetId = actorId ?? actorStore.actorForSession(sessionKey)?.id
    if (!targetId) return refusal('actor-unavailable', 'main:actors.errors.humanUnavailable')
    return { ok: true as const, actor: actorStore.setColorAsHuman(sessionKey, targetId, color) }
  } catch (error) {
    return thrownRefusal(error, 'color-not-settable')
  }
}

const ACTOR_KIND_KEYS = {
  agent: 'main:actors.kind.agent',
  human: 'main:actors.kind.human',
} as const satisfies Record<InterruptionConfirmation['actor']['kind'], AppKey>

const ACTIVITY_KEYS = {
  active: 'main:actors.activity.active',
  idle: 'main:actors.activity.idle',
} as const satisfies Record<InterruptionConfirmation['activity'], AppKey>

function confirmationMessage(payload: InterruptionConfirmation, kind: ConfirmKind): string {
  // `panel` is the panel being acted on (close / force-release); `currentTarget`
  // is where the actor is working. They are usually the same panel, so prefer
  // `panel` and fall back — but never drop both, which is what GAP-065 did.
  const named = payload.panel ?? payload.currentTarget
  const params = {
    name: payload.actor.displayName,
    kind: t(ACTOR_KIND_KEYS[payload.actor.kind]),
    activity: t(ACTIVITY_KEYS[payload.activity]),
  }
  return named
    ? t(`main:actors.confirm.${kind}.messagePanel`, { ...params, panel: named.displayName || named.id })
    : t(`main:actors.confirm.${kind}.message`, params)
}

async function confirmInterruption(
  payload: InterruptionConfirmation | null,
  kind: ConfirmKind = 'interrupt',
): Promise<boolean> {
  if (!payload) return true
  if (process.env.CATE_E2E === '1' && e2eConfirmationResponse !== undefined) {
    const response = e2eConfirmationResponse
    e2eConfirmationResponse = undefined
    return response
  }
  const result = await dialog.showMessageBox({
    type: 'warning',
    title: t(`main:actors.confirm.${kind}.title`),
    message: confirmationMessage(payload, kind),
    // Terminate leaves the panel and its output on the canvas (REQ-056
    // criterion 4), so the detail has to say what does and does not go away —
    // otherwise the human cannot tell a completed terminate from a no-op.
    detail: t(`main:actors.confirm.${kind}.detail`),
    buttons: [t('main:actors.confirm.cancel'), t(`main:actors.confirm.${kind}.confirm`)],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return result.response === 1
}

async function confirmPanelInterruption(workspaceId: string, panelId: string): Promise<boolean> {
  return confirmInterruption(humanPanelInterruptionConfirmation(workspaceId, panelId))
}

export function registerActorHandlers(): void {
  ipcMain.handle(ACTOR_SELF_ID, async (): Promise<string | null> => (
    actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)?.id ?? null
  ))
  ipcMain.handle(ACTOR_CONFIRM_PANEL_CLOSE, async (_event, workspaceId: string, panelId: string) => (
    confirmPanelInterruption(workspaceId, panelId)
  ))
  ipcMain.handle(ACTOR_CLAIM_PANEL, async (_event, workspaceId: string, panelId: string) => (
    claimPanelAsHuman(workspaceId, panelId)
  ))
  ipcMain.handle(ACTOR_FORCE_RELEASE_PANEL, async (_event, workspaceId: string, panelId: string) => {
    try {
      if (!(await confirmPanelInterruption(workspaceId, panelId))) {
        return refusal('cancelled', 'main:actors.errors.cancelled')
      }
      return forceReleasePanelAsHuman(workspaceId, panelId)
    } catch (error) {
      return thrownRefusal(error, 'capability-missing')
    }
  })
  ipcMain.handle(ACTOR_TERMINATE, async (_event, workspaceId: string, actorId: string) => {
    const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
    const target = actorStore.getActor(actorId)
    if (!human) return refusal('actor-unavailable', 'main:actors.errors.humanUnavailable')
    if (!target) return refusal('no-such-actor', 'main:actors.errors.notFound')
    try {
      actorOperations.requireTerminate(human, target)
      // REQ-046 criterion 4 says idle targets proceed silently, and for `close`
      // and `force-release` that is right — both have a visible consequence.
      // Terminate does not: REQ-056 criterion 4 deliberately leaves the panel and
      // its buffer on the canvas, so a silent terminate looks identical to no
      // terminate at all. The workspace owner terminated the wrong agent that way
      // (GAP-064) and reported "I didn't know what happened when I clicked it",
      // then ruled on 2026-09-04 that terminate must always confirm and must name
      // what is being ended. REQ-046 now says so for ending an agent here (2026-12-21).
      // Both paths name the panel the agent works in, found through the reverse
      // API's record (the same lookup the Settings list uses).
      const currentTarget = (() => {
        try {
          const status = actorOperations.status(
            human, target, workspaceId, actorPanelTarget(workspaceId, target.id),
          )
          return 'currentTarget' in status ? { currentTarget: status.currentTarget } : {}
        } catch { return {} }
      })()
      const active = actorOperations.destructiveConfirmation(human, target, workspaceId)
      const confirmation = active ? { ...active, ...currentTarget } : {
        actor: { id: target.id, displayName: target.displayName, kind: target.kind },
        activity: 'idle' as const,
        ...currentTarget,
      }
      if (!(await confirmInterruption(confirmation, 'terminate'))) {
        return refusal('cancelled', 'main:actors.errors.cancelled')
      }
      // The lifecycle result also goes to the CLI unchanged, so the ref for its
      // one fixed sentence is added here, by code.
      const result = await terminateActorLifecycle(human, target.id, workspaceId)
      return !result.ok && result.code === 'no-such-actor'
        ? { ...result, messageRef: { key: 'main:actors.errors.notFound' } satisfies MessageRef }
        : result
    } catch (error) {
      return thrownRefusal(error, 'capability-missing')
    }
  })
  ipcMain.handle(ACTORS_LIST, async (_event, workspaceId?: string, actorId?: string): Promise<ActorSettingsView[]> => {
    const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
    const ownActorId = human?.id
    // A color menu may target an ended actor retained by a terminal or chat.
    const actors = actorId ? [actorStore.getActor(actorId)].filter((actor): actor is NonNullable<typeof actor> => !!actor) : actorStore.listActiveActors()
    return actors.map((actor) => {
      if (actor.id === ownActorId) {
        return { displayName: actor.displayName, kind: actor.kind, color: actor.color, isSelf: true }
      }
      // GAP-064 — the list is where the human picks a terminate target, so it
      // has to carry enough to tell two auto-numbered agents apart. status()
      // is the REQ-036 reader and applies REQ-039's visibility filter to the
      // current target for us; a failure here must not blank the whole list.
      let detail: Pick<ActorSettingsView, 'activity' | 'currentTarget'> = {}
      if (human && workspaceId) {
        try {
          const status = actorOperations.status(
            human, actor, workspaceId, actorPanelTarget(workspaceId, actor.id),
          )
          detail = {
            activity: status.activity,
            ...('currentTarget' in status ? { currentTarget: status.currentTarget } : {}),
          }
        } catch { /* fall back to name-only rather than dropping the row */ }
      }
      return {
        id: actor.id,
        displayName: actor.displayName,
        kind: actor.kind,
        color: actor.color,
        isSelf: false,
        ...detail,
      }
    })
  })
  // Tagged: every window that shows a rename rejection reads it with `shownText`.
  ipcMain.handle(ACTOR_RENAME_SELF, tagErrors(async (_event: unknown, displayName: string): Promise<void> => {
    actorStore.renameSelf(HUMAN_PROCESS_SESSION_KEY, displayName)
  }))
  ipcMain.handle(ACTOR_RENAME, tagErrors(async (_event: unknown, actorId: string, displayName: string): Promise<void> => {
    actorStore.renameAsHuman(HUMAN_PROCESS_SESSION_KEY, actorId, displayName)
  }))
  ipcMain.handle(ACTOR_SET_COLOR, async (_event, actorId: string | undefined, color: string) => (
    setActorColor(HUMAN_PROCESS_SESSION_KEY, actorId, color)
  ))
  if (process.env.CATE_E2E === '1') {
    ipcMain.handle(E2E_ACTOR_CONFIRM_RESPONSE_SET, async (_event, confirmed: boolean): Promise<void> => {
      e2eConfirmationResponse = confirmed
    })
    ipcMain.handle(E2E_ACTOR_CAPABILITY_GRANT, async (
      _event,
      holderActorId: string,
      capability: ActorCapability,
      targetActorId?: string,
    ): Promise<void> => {
      actorCapabilityStore.grantCapability(holderActorId, capability, targetActorId)
    })
    ipcMain.handle(E2E_ACTOR_CAPABILITY_REVOKE, async (
      _event,
      holderActorId: string,
      capability: ActorCapability,
      targetActorId?: string,
    ): Promise<void> => {
      actorCapabilityStore.revokeCapability(holderActorId, capability, targetActorId)
    })
    ipcMain.handle(E2E_ACTOR_ACTIVITY_SET, async (
      _event,
      actorId: string,
      activity: ActorActivitySignal,
    ): Promise<void> => {
      actorActivity.arm(actorId, activity)
    })
    ipcMain.handle(E2E_ACTOR_TARGET_SET, async (
      _event,
      workspaceId: string,
      actorId: string,
      panelId: string,
    ): Promise<void> => {
      setActorPanelTargetForE2e(workspaceId, actorId, panelId)
    })
  }
}
