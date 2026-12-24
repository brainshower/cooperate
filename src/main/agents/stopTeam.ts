import type { Actor } from '../../shared/types'
import { t } from '../../shared/i18n'

/** Stop is a human action. Its default leaves independent workers running. */
export async function stopWithTeamChoice(deps: {
  waiting(): boolean
  choose(): Promise<'leave' | 'end'>
  end(): Promise<void>
  releaseWait(): void
  stop(): Promise<unknown>
}) {
  if (deps.waiting() && await deps.choose() === 'end') await deps.end()
  deps.releaseWait()
  return deps.stop()
}

export async function stopPanelWithTeamChoice(event: Electron.IpcMainInvokeEvent, panelId: string, manager: import('../../agent/main/codingManager').CodingManager, cause?: 'close') {
  const info = manager.callerForPanel(panelId)
  const stop = () => cause ? manager.stop(panelId, cause) : manager.stop(panelId)
  if (!info) return stop()
  const [{ dialog, BrowserWindow }, { actorStore }, { HUMAN_PROCESS_SESSION_KEY }, { humanWindowSessionKey }, { getWorkerResults }, { terminateTeamActor }] = await Promise.all([
    import('electron'), import('../actorStore'), import('../../shared/actorIds'), import('../interrupts/ipcInterrupts'), import('./workerResults'), import('./termination'),
  ])
  const sessionKey = humanWindowSessionKey(event)
  const results = await getWorkerResults()
  return stopWithTeamChoice({ waiting: () => results.isWaiting(info.actorId),
    choose: async () => {
      const options = { type: 'question' as const, title: t('main:stopTeam.title'), message: t('main:stopTeam.message'), detail: t('main:stopTeam.detail'), buttons: [t('main:stopTeam.buttons.leave'), t('main:stopTeam.buttons.end')], defaultId: 0, cancelId: 0, noLink: true }
      const window = BrowserWindow.fromWebContents(event.sender)
      const answer = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
      return answer.response === 1 ? 'end' : 'leave'
    },
    end: async () => { const actor = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY) as Actor; await terminateTeamActor({ actor, sessionKey, workspaceId: info.workspaceId }, info.actorId, true) },
    releaseWait: () => results.yieldToHuman(info.actorId),
    stop: () => { manager.recordPersonAbort(panelId); return stop() },
  })
}
