import { toolEvents } from '../externalTools/toolEvents'
import { affectsAgentAttention } from '../../shared/attention'
import { consumePanelClose } from './panelCloseAttribution'
import log from '../logger'
import { closeHowRef, type CloseCause } from '../../shared/chatEvents'
import { englishText } from '../../shared/i18n'
import { watch, type FSWatcher } from 'chokidar'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { nativeActorId } from '../../shared/nativeActorId'
import { LOCAL_RUNTIME_ID, parseLocator, isLocalLocator } from '../../shared/runtimeLocator'
import { resolveLocator } from '../runtime/runtimeManager'
import { isRuntimeDisposed, isRuntimeNotRegistered } from '../runtime/runtimeErrors'
import { ipcMain } from 'electron'
import { actorStore } from '../actorStore'
import { getInterruptStore, humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { broadcastToAll } from '../windowRegistry'
import { getWindowPanels, subscribeWindowPanelRemoved, subscribeWindowPanels } from '../windowPanels'
import { codingManager } from '../../agent/main/codingManager'
import { attachedChatForSession } from '../../agent/main/attachedChats'
import { pauseStore } from './pauseStore'
import { terminalActivity, subscribeTerminalActivity } from './actorWorking'
import { agentActivity } from './agentActivity'
import { createAgentOverviewService } from './agentOverview'
import { agentHistory } from './agentHistoryRuntime'
import { hydrateAgentSkills } from './agentSkillHistoryRuntime'
import { costs } from './costs'
import { loadChats, subscribeChats } from '../projectChatsStore'
import { getWorkspaceInfo } from '../workspaceManager'
import type { Chat } from '../../shared/types'
import { terminalActorForPanel } from '../ipc/terminal'
import { voiceActors } from '../voice/voiceActors'
import { artifactLabels, subscribeArtifactChanges } from '../artifacts/artifactService'
import { PROJECT_DIR } from '../../shared/brandFolders'

agentActivity.setPersistence({ load: id => agentHistory.get(id), save: (id, failure, failed) => agentHistory.setFailure(id, failure, failed) })
const savedChats = new Map<string, Chat[]>()
const remoteSessions = new Map<string, Map<string, boolean>>()
let panelInventoryReady = false

export const agentOverview = createAgentOverviewService({
  actors: () => actorStore.listActors(), activity: agentActivity,
  lifecycle: id => id.startsWith('cate-agent:') ? codingManager.getLifecycle(id.split(':').slice(2).join(':'))?.state : undefined,
  terminal: terminalActivity, paused: (id, ws) => pauseStore.isPaused(id, ws),
  interrupts: () => getInterruptStore().listAllPending().filter(affectsAgentAttention),
  panel: id => {
    const actor = actorStore.getActor(id)
    const workspaceId = actor?.workspaceId ?? (id.startsWith('cate-agent:') ? id.split(':')[1] : undefined)
    const attached = workspaceId ? attachedChatForSession(workspaceId, id.split(':').slice(2).join(':')) : undefined
    const session = workspaceId && !attached ? codingManager.panelCloseSessions(workspaceId).find(session => session.actorId === id) : undefined
    const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId)
    // Actor ownership wins over a session's retained physical hint. That panel
    // may now host another chat, or the session may have no visible host at all.
    const panel = panels.find(panel => panel.workerIdentity?.actorId === id || panel.hostedActorIds?.includes(id)
      || panel.type === 'terminal' && terminalActorForPanel(panel.workspaceId, panel.panelId)?.id === id)
      ?? panels.find(panel => panel.panelId === session?.panelId
        && panel.workerIdentity === undefined && panel.hostedActorIds === undefined
        && (panel.type !== 'terminal' || !terminalActorForPanel(panel.workspaceId, panel.panelId)))
    const canReopen = !!actor?.endedAt && !panel && !!savedChats.get(workspaceId ?? '')?.some(chat =>
      nativeActorId(workspaceId ?? '', chat) === id && !!chat.sessionFile && (parseLocator(chat.sessionFile).runtimeId === LOCAL_RUNTIME_ID
        ? existsSync(parseLocator(chat.sessionFile).path)
        : remoteSessions.get(workspaceId ?? '')?.get(chat.sessionFile) !== false))
    return { panelId: panel?.panelId, open: !!panel, canReopen,
      ...(panel || canReopen ? { cannotReopenReason: undefined } : { cannotReopenReason: englishText({ key: 'main:actors.reopen.noSavedConversation' }), cannotReopenCode: 'noSavedConversation' as const }) }
  },
  history: actor => {
    const history = agentHistory.get(actor.id)
    if (panelInventoryReady) {
      const workspaceId = actor.workspaceId ?? (actor.id.startsWith('cate-agent:') ? actor.id.split(':')[1] : undefined)
      // Asked for only when the chat has artifact rows, so no registry loads for nothing.
      const labels = workspaceId && history.resources.some(entry => entry.key.startsWith('artifact:')) ? artifactLabels(workspaceId) : undefined
      agentHistory.reconcileResources(actor.id, getWindowPanels().filter(panel => panel.workspaceId === workspaceId), labels)
    }
    return history
  },
  stats: actor => costs.stats(actor),
  isVoice: id => voiceActors.has(id),
  activityPanel: (id, workspaceId) => attachedChatForSession(workspaceId, id.split(':').slice(2).join(':'))?.attachedToPanelId,
})
let prepareForQuit: (timeoutMs: number) => Promise<'complete' | 'timeout'> = () => Promise.resolve('complete')

/** One workspace's overview as windows get it (`agentOverview:changed`). */
export interface OverviewSnapshot { workspaceId: string; overviews: ReturnType<typeof agentOverview.workspace>; toolEvents?: ReturnType<typeof agentOverview.tools> }
const snapshotListeners = new Set<(snapshot: OverviewSnapshot) => void>()
let refreshWorkspaceChats: (workspaceId: string) => Promise<void> = () => Promise.resolve()
let hydrateWorkspaceSkills: (workspaceId: string, actorId: string) => Promise<void> = () => Promise.resolve()

/** Reads the skills of `actorId`'s saved conversation in `workspaceId`, here: for this app's own
 *  windows and for a joined screen's `overview` service (Remote Works Like Local REQ-039). */
export function overviewSkills(workspaceId: string, actorId: string): Promise<void> {
  return hydrateWorkspaceSkills(workspaceId, actorId)
}

/** This app's overview of `workspaceId`, for a joined screen's `overview` service (GAP-055). */
export async function overviewSnapshot(workspaceId: string): Promise<OverviewSnapshot> {
  await refreshWorkspaceChats(workspaceId).catch(() => {})
  const toolEvents = agentOverview.tools(workspaceId)
  return { workspaceId, overviews: agentOverview.workspace(workspaceId), ...(toolEvents.length ? { toolEvents } : {}) }
}

/** Each changed workspace overview, as it goes to this app's windows. */
export function subscribeOverviewSnapshots(listener: (snapshot: OverviewSnapshot) => void): () => void {
  snapshotListeners.add(listener)
  return () => { snapshotListeners.delete(listener) }
}

/** Where a workspace joined to a server app takes its overview from: that server (GAP-055). */
export interface JoinedOverviewSource {
  /** True when `workspaceId`'s overview is its server's, not this app's. */
  joined(workspaceId: string): boolean
  snapshot(workspaceId: string): Promise<{ workspaceId: string; overviews: unknown[]; toolEvents?: unknown[] }>
  /** Asks the server to read an agent's skills (REQ-039); absent: the server can't, nothing is read here. */
  skills?(workspaceId: string, actorId: string): Promise<void>
}
let joinedSource: JoinedOverviewSource | null = null
export function setJoinedOverviewSource(source: JoinedOverviewSource | null): void { joinedSource = source }

/** Stop producing shutdown closures, then drain callbacks accepted while live. */
export function prepareOverviewForQuit(timeoutMs: number): Promise<'complete' | 'timeout'> {
  return prepareForQuit(timeoutMs)
}

export function registerOverviewHandlers() {
  let acceptingClosures = true
  let preparation: Promise<'complete' | 'timeout'> | undefined
  const pending = new Set<Promise<void>>()
  const timedOut = new WeakSet<Promise<void>>()
  function recordClosure(kind: 'close' | 'end', record: () => Promise<unknown>): void {
    if (!acceptingClosures) return
    // Register before even the dynamic import starts; shutdown must include
    // callbacks that have not reached the persistence queue yet.
    const operation = Promise.resolve().then(record).then(() => {}, error => {
      const cancelled = isRuntimeDisposed(error) || isRuntimeNotRegistered(error)
      if (!timedOut.has(operation) || !cancelled) log.error(`[chat-event] ${kind}: %O`, error)
    }).finally(() => pending.delete(operation))
    pending.add(operation)
  }

  const unsubscribeRemoved = subscribeWindowPanelRemoved(panel => {
    agentHistory.closePanel(panel.panelId)
    const by = consumePanelClose(panel.panelId)
    const cause: CloseCause = { code: 'window-closed', ...(by === undefined ? {} : { by }) }
    const ids = new Set([panel.workerIdentity?.actorId, ...(panel.hostedActorIds ?? [])].filter(Boolean))
    for (const id of ids) {
      const actor = actorStore.getActor(id!)
      if (actor) recordClosure('close', () => import('./chatEventRecording').then(module => module.recordClose(actor, englishText(closeHowRef(cause)), cause)))
    }
  })
  const unsubscribeEnded = actorStore.onActorEnded?.(actor => {
    recordClosure('end', () => import('./workerResults').then(async results => {
      if (!actorStore.getActor(actor.id)?.returnEvent && !results.hasWorkerRun(actor.id)) await (await import('./chatEventRecording')).recordClose(actor, englishText(closeHowRef({ code: 'ended' })), { code: 'ended' })
    }))
  })
  const unsubscribePanels = subscribeWindowPanels(() => { panelInventoryReady = true; schedule() })
  const loadingChats = new Map<string, Promise<void>>()
  let disposed = false
  const dirtyChats = new Set<string>()
  const chatRoots = new Map<string, string>()
  const watchers = new Map<string, FSWatcher>()
  const watchedSessions = new Map<string, Set<string>>()
  function watchChats(workspaceId: string, root: string) {
    if (disposed) return
    if (chatRoots.get(workspaceId) === root && watchers.has(workspaceId)) return
    void watchers.get(workspaceId)?.close()
    watchers.delete(workspaceId); watchedSessions.delete(workspaceId)
    if (!isLocalLocator(root)) return
    const watcher = watch(path.join(parseLocator(root).path, PROJECT_DIR, 'chats.json'), { ignoreInitial: true })
    watcher.on('all', (event, file) => {
      // Transcript chunks do not change availability; only creation/removal does.
      if (event === 'change' && path.basename(file) !== 'chats.json') return
      void refreshChats(workspaceId, true).catch(() => {})
    })
    watcher.on('error', error => log.warn('[overview] chat watcher: %O', error))
    watchers.set(workspaceId, watcher)
  }
  function refreshChats(workspaceId: string, changed = false): Promise<void> {
    if (disposed) return Promise.resolve()
    if (changed) dirtyChats.add(workspaceId)
    const root = getWorkspaceInfo(workspaceId)?.rootPath
    if (!root) return Promise.resolve()
    const current = loadingChats.get(workspaceId)
    if (current) {
      if (chatRoots.get(workspaceId) !== root) dirtyChats.add(workspaceId)
      return current
    }
    dirtyChats.delete(workspaceId)
    watchChats(workspaceId, root)
    chatRoots.set(workspaceId, root)
    const loading = loadChats(root).then(async chats => {
      const availability = new Map<string, boolean>()
      await Promise.all(chats.map(async chat => {
        if (!chat.sessionFile || parseLocator(chat.sessionFile).runtimeId === LOCAL_RUNTIME_ID) return
        try {
          const { runtime, path } = resolveLocator(chat.sessionFile)
          const stat = await runtime.file.stat(path, { scopeId: workspaceId })
          availability.set(chat.sessionFile, stat.isFile)
        } catch (error) {
          // An unavailable runtime does not prove the saved file is missing.
          const missing = (error as { code?: string })?.code === 'ENOENT'
            || error instanceof Error && /^ENOENT\b/.test(error.message) // RPC preserves the message only.
          availability.set(chat.sessionFile, !missing)
        }
      }))
      if (disposed) return
      if (getWorkspaceInfo(workspaceId)?.rootPath !== root) { dirtyChats.add(workspaceId); return }
      const sessionPaths = new Set(chats.flatMap(chat => chat.sessionFile && isLocalLocator(chat.sessionFile) ? [parseLocator(chat.sessionFile).path] : []))
      const watcher = watchers.get(workspaceId)
      const oldPaths = watchedSessions.get(workspaceId) ?? new Set<string>()
      watcher?.add([...sessionPaths].filter(file => !oldPaths.has(file)))
      void watcher?.unwatch([...oldPaths].filter(file => !sessionPaths.has(file)))
      watchedSessions.set(workspaceId, sessionPaths)
      remoteSessions.set(workspaceId, availability)
      savedChats.set(workspaceId, chats)
      schedule()
    })
      .finally(() => {
        loadingChats.delete(workspaceId)
        if (!disposed && dirtyChats.has(workspaceId)) return refreshChats(workspaceId)
      })
    loadingChats.set(workspaceId, loading)
    return loading
  }
  refreshWorkspaceChats = workspaceId => refreshChats(workspaceId)
  ipcMain.handle('agentOverview:get', async (event, workspaceId: string) => {
    humanWindowSessionKey(event)
    if (joinedSource?.joined(workspaceId)) return (await joinedSource.snapshot(workspaceId)).overviews
    await refreshChats(workspaceId)
    return agentOverview.workspace(workspaceId)
  })
  // A conversation from before its skills were recorded is read for them only here and when it resumes.
  hydrateWorkspaceSkills = async (workspaceId, actorId) => {
    if (!savedChats.has(workspaceId)) await refreshChats(workspaceId)
    const chat = savedChats.get(workspaceId)?.find(candidate => nativeActorId(workspaceId, candidate) === actorId)
    if (chat?.sessionFile && actorStore.getActor(actorId)) await hydrateAgentSkills(actorId, chat.sessionFile, { scopeId: workspaceId })
  }
  ipcMain.handle('agentOverview:skills', async (event, workspaceId: string, actorId: string) => {
    humanWindowSessionKey(event)
    // A joined workspace's agents and their conversations are the server's (REQ-039): it reads
    // them there, and the overview it sends next carries the skills. This computer's are never read.
    if (joinedSource?.joined(workspaceId)) { await joinedSource.skills?.(workspaceId, actorId); return }
    await hydrateWorkspaceSkills(workspaceId, actorId)
  })
  ipcMain.handle('agentOverview:toolsGet', async (event, workspaceId: string) => {
    humanWindowSessionKey(event)
    if (joinedSource?.joined(workspaceId)) return (await joinedSource.snapshot(workspaceId)).toolEvents ?? []
    return agentOverview.tools(workspaceId)
  })
  const previous = new Map<string, string>()
  const active = new Set<string>()
  let coalescing: ReturnType<typeof setTimeout> | undefined
  let clock: ReturnType<typeof setTimeout> | undefined
  function recompute(workspaceId: string) {
    // A joined workspace's overview is its server's (GAP-055): this app's own is empty.
    if (joinedSource?.joined(workspaceId)) return
    const overviews = agentOverview.workspace(workspaceId)
    // since/startedAt remain timestamps; the renderer derives elapsed labels.
    // Only a working Pi without a tool can acquire a clock-only stalled state.
    if (overviews.some(item => item.status === 'working' && item.actor.host === 'pi'
      && !item.stalled && !agentActivity.get(item.actor.id).tools.size)) active.add(workspaceId)
    else active.delete(workspaceId)
    const events = agentOverview.tools(workspaceId)
    const snapshot = { workspaceId, overviews, ...(events.length ? { toolEvents: events } : {}) }
    const encoded = JSON.stringify(snapshot)
    if (previous.get(workspaceId) === encoded) return
    previous.set(workspaceId, encoded)
    broadcastToAll('agentOverview:changed', snapshot)
    for (const listener of snapshotListeners) {
      try { listener(snapshot) } catch (error) { log.warn('[overview] a listener failed: %O', error) }
    }
  }
  function updateClock() {
    if (!active.size && clock) { clearTimeout(clock); clock = undefined }
    if (disposed || !active.size || clock) return
    clock = setTimeout(() => {
      clock = undefined
      for (const workspaceId of active) recompute(workspaceId)
      updateClock()
    }, 1000)
    clock.unref?.()
  }
  function schedule() {
    // Bound latency even when producers stream continuously.
    if (disposed || coalescing) return
    coalescing = setTimeout(() => {
      coalescing = undefined
      const workspaces = new Set([...previous.keys(), ...toolEvents.workspaceIds(), ...actorStore.listActors().filter(actor => actor.kind === 'agent')
        .map(actor => actor.workspaceId ?? (actor.id.startsWith('cate-agent:') ? actor.id.split(':')[1] : '')).filter(Boolean)])
      for (const workspaceId of workspaces) {
        if (getWorkspaceInfo(workspaceId)?.rootPath !== chatRoots.get(workspaceId)) void refreshChats(workspaceId).catch(() => {})
        recompute(workspaceId)
      }
      updateClock()
    }, 100)
    coalescing.unref?.()
  }
  const subscriptions = [
    toolEvents.subscribe(schedule), actorStore.subscribe(schedule), agentActivity.subscribe(schedule), codingManager.subscribeLifecycle(schedule),
    subscribeTerminalActivity(schedule), pauseStore.subscribe(schedule), getInterruptStore().subscribe(schedule),
    costs.subscribe(schedule), agentHistory.subscribe(schedule), subscribeArtifactChanges(schedule),
    subscribeChats(root => {
      const workspaces = new Set([...previous.keys(), ...actorStore.listActors().map(actor => actor.workspaceId).filter((id): id is string => !!id)])
      for (const workspaceId of workspaces) if (getWorkspaceInfo(workspaceId)?.rootPath === root) void refreshChats(workspaceId, true).catch(() => {})
    }),
  ]
  function stop() {
    if (disposed) return
    disposed = true
    clearTimeout(coalescing); clearTimeout(clock)
    for (const unsubscribe of subscriptions) unsubscribe()
    unsubscribeRemoved(); unsubscribePanels(); unsubscribeEnded?.()
    for (const watcher of watchers.values()) void watcher.close()
    watchers.clear(); active.clear()
  }
  schedule()
  prepareForQuit = (timeoutMs) => {
    if (preparation) return preparation
    acceptingClosures = false
    stop()
    preparation = new Promise(resolve => {
      const deadline = setTimeout(() => {
        for (const operation of pending) timedOut.add(operation)
        log.warn('Chat closure history cleanup timed out before quit')
        resolve('timeout')
      }, timeoutMs)
      void Promise.all([...pending]).then(() => {
        clearTimeout(deadline)
        resolve('complete')
      })
    })
    return preparation
  }
  return stop
}
