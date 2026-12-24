import { readEvent } from '../../main/journal/provenanceEvents'
import { ProvenanceRecorder } from './provenance'
import { readSessionTail } from './sessionTail'
import { AgentJournal, GUIDANCE_STATUS_KEY, SHELL_CAPTURE_STATUS_KEY, type JournalSkillRoots } from './agentJournal'
import { installShellCaptureExtension } from './installShellCapture'
import { flagTranscriptReference, type FlagReference, type FlagLocation } from '../../main/journal/flagReference'
import { optimizationCaptureActive, recordJournalEvent } from '../../main/journal/captureRuntime'
import { extensionChangeNotes } from '../../main/extensions/extensionChangeNotes'
import { joinedServerApp } from '../../main/serve/joinedRuntimes'
import { MessageError } from '../../shared/i18n/messageError'
import { installToolsExtension } from './installTools'
import { toolAllowances } from '../../main/externalTools/allowances'
import { withFileAccess } from '../../main/runtime/withFileAccess'
import { askUserInterruptQuestions } from '../../shared/askUserDetails'
import { checkedSuggestions } from '../../main/sources/suggestedFiles'
import { getWorkspaceInfo } from '../../main/workspaceManager'
import { t, englishT } from '../../shared/i18n'
import { workerSpawnQuestion, grantWorkerSpawnAnswer } from '../../main/agents/workerCapability'
import { actorCapabilityStore } from '../../main/actorCapabilityStore'
import { onSkillsAdded } from '../../skills/main/skillsChanges'
import { createAgentSkillRecorder } from '../../main/agents/agentSkillRecording'
import { hydrateAgentSkills } from '../../main/agents/agentSkillHistoryRuntime'
import { installSkillsReloadExtension } from './installSkillsReload'
import { installSkillsSetting } from './installSkillsSetting'
import { createAgentFileRecorder } from '../../main/agents/agentFiles'
import { agentHistory } from '../../main/agents/agentHistoryRuntime'
import { agentActivity } from '../../main/agents/agentActivity'
import { setWorkingLifecycleReader } from '../../main/agents/actorWorking'
import { mergedPeers } from '../../main/interrupts/dedup'
// =============================================================================
// CodingManager — one pi session per panel, run THROUGH the runtime.
//
// pi is no longer spawned (or bundled) by the desktop app. The session resolves
// the workspace's runtime from its locator and drives pi via `runtime.agent`
// — local (in-process spawn from the on-demand pi tarball) or remote (pi on the
// daemon's host) identically. PiRpcClient speaks pi's `--mode rpc` JSONL over
// that channel. All sessions resolve credentials through the desktop broker
// over the same private pipe, including sessions on remote hosts.
//
// This file stays a thin glue layer: forward renderer commands to pi, forward
// pi's events back to the renderer.
// =============================================================================

import { setKeyHealth } from '../../main/keyHealth'
import { refreshWorkspaceAbout, mirrorWorkspaceAbout } from '../../main/workspaceAbout'
import { getWorkspaceConfig } from '../../main/workspaceConfigStore'
import path from 'path'
import { getInterruptStore, resolveInterruptPanel } from '../../main/interrupts/ipcInterrupts'
import type { InterruptStore } from '../../main/interrupts/interruptStore'
import type { ActorMetadata, InterruptReason } from '../../shared/types'
import { agentMessageText } from '../../shared/agentMessages'
import { checkSessionModel, describeModels, isUnknownModelError, knownThinkingLevels, modelUnavailable } from './modelDiscovery'
import { app, BrowserWindow, type WebContents } from 'electron'
import { mirrorProfile } from './profileMirror'
import { findSourceDir } from './extensionInstall'
import log from '../../main/logger'
import { connectPlatform, serverRequestBlock } from '../../main/serve/networkBlock'
import { chatFamily } from '../../shared/nativeActorId'
import { cutTimeline, scheduleTimeline } from '../../main/chatTimeline'
import { askTimeline } from './timelineModel'
import { loadChats, markChatsAtQuit, replaceProjectChatHistory } from '../../main/projectChatsStore'
import { parseLocator, formatLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../../main/runtime/runtimeManager'
import type { Runtime } from '../../main/runtime/types'
import { isRuntimeDisposed } from '../../main/runtime/runtimeErrors'
import { PiRpcClient } from './piRpcClient'
import {startAutomaticNaming, type NamingTask} from './agentNaming'
import { SteeringDelivery } from './steeringDelivery'

import type { PiImageContent } from './piRpcClient'
import type {
  CodingCreateOptions,
  AgentFilesChangedEvent,
  CodingModelDescriptor,
  CodingEventEnvelope,
  CodingExtensionUIResponse,
  CodingImageAttachment,
  CateAgentModelRef,
  CodingRpcState,
  CodingSessionStats,
  CodingSlashCommand,
  CodingThinkingLevel,
} from '../../shared/types'
import { resolveEffectiveAgentModel } from '../../shared/agentModels'
import { CODING_EVENT, AUTH_CHANGED, AGENT_FILES_CHANGED } from '../../shared/ipc-channels'
import { broadcastToAll, broadcastToAllExcept } from '../../main/windowRegistry'
import { appendChatEvent, failureEvent } from './chatEvents'
import type { AgentEnding, SessionDisposalCause, ChatEvent } from '../../shared/chatEvents'
import { installPlanModeExtension } from './installPlanMode'
import { installCanvasModeExtension } from './installCanvasMode'
import { installFileObservationExtension } from './installFileObservation'
import { removeSubagentExtension } from './removeSubagent'
import { installAskUserExtension } from './installAskUser'
import { installLockExtension } from './installLock'
import { installMapExtension } from './installMap'
import { installArtifactExtension } from './installArtifact'
import { installDataExtension } from './installData'
import { installExtensionsExtension } from './installExtensions'
import { installKanbanExtension } from './installKanban'
import { installTeamExtension, installWorkerTeamExtension } from './installTeam'
import { installAgentWaitExtension } from './installAgentWait'
import { installBrowserExtension } from './installBrowser'
import { installMediaExtension } from './installMedia'
import { installPptxExtension } from './installPptx'
import { installWorkspaceExtension } from './installWorkspace'
import { installTerminalExtension } from './installTerminal'
import { installOrchestratorExtension } from './installOrchestrator'
import { syncWorkspaceSkills } from '../../skills/main/skillsMirror'
import { seedCateCliSkill } from '../../skills/main/seedWorkspaceCliSkill'
import { resolveWorktreeContext } from '../../main/worktreeContext'
import { hostCodingDir, prepareCodingDir } from './codingDir'
import { attachedChatDirectory, attachedChatForSession, markQuickPrompt, replaceAttachedChatHistory } from './attachedChats'
import { answerCatchUp, answerSoFar } from './answerSoFar'
import { mirrorModelsToWorkspace, readCustomOpenAIProviders } from './customModels'
import { isRemoteRuntimeConnection, runtimeConnectionLabel } from '../../shared/runtimeConnection'
import { unreachablePlace } from '../../shared/modelServerPlace'
import { discardPreviousHistory, stageChatHistory } from './truncateChat'
import { sessionFileOnRuntime } from './sessionLocator'
import { authManager, type AuthManager } from './authManager'
import { getSetting } from '../../main/settingsFile'
import { workspaceCateApi } from '../../main/extensions/workspaceHostApi'
import { KeyedLock } from '../../main/keyedLock'
import { isRunning, AgentLifecycleController, projectActorActivity, runAgentTurn, type CateAgentLifecycle, type CodingStopResult } from './agentLifecycle'
import { AgentFailure, agentErrorCode, agentFailure, failureOf, type AgentFailureInfo } from '../../shared/agentErrorMessage'
import { englishText } from '../../shared/i18n'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { actorStore, ActorStoreError } from '../../main/actorStore'
import { actorActivity } from '../../main/actorActivity'
import { cateAgentEndpointKey, HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { actorOperations } from '../../main/actorOperations'
import { pauseStore } from '../../main/agents/pauseStore'
import { humanWorkerResumeOptions } from './workerResume'
import { canSleepChat, sleepDelayMs } from './agentSleep'
import { sleepConfigurationSupported, sleepUnsupportedReason } from './sleepConfiguration'
import { getWorkspaceLockStore } from '../../main/locks/lockStore'
import { getWindowPanels } from '../../main/windowPanels'
import { resolveSpawnRole } from './profileMirror'
import { installVoiceExtension } from './installVoice'
import { handleVoiceStatus, liveReplyCap, parseVoiceStatus, startingThinkingLevel, voiceCapExtension, voiceSessionArgs, voiceSessionEnv, type VoiceOptions } from './voiceSession'
import { recordLiveRequest } from '../../main/voice/liveLedger'
import { VoiceSelectionDelivery } from '../../main/voice/voiceSelection'
import { voiceActors } from '../../main/voice/voiceActors'
import { markInterruptedAtQuit, type WorkingVoiceChat } from './voiceInterrupted'
import { runSummaryOneShot, summaryDigest, VoiceSummaries } from './voiceSummary'
import { keepAppWithoutWindows } from '../../main/serve/serveState'

/**
 * Where a chat's events go: a window of this app, or a screen joined to this
 * server app (Always-On Server REQ-006; src/main/serve/chatsServed.ts), which
 * is not a window and is marked `screen`.
 */
export type ChatReceiver = Pick<WebContents, 'id' | 'isDestroyed' | 'send'> & { readonly screen?: boolean }

/** The real window behind a receiver, or none for a joined screen. */
function windowContents(receiver: ChatReceiver | undefined): WebContents | undefined {
  return receiver && !receiver.screen && !(typeof receiver.isDestroyed === 'function' && receiver.isDestroyed()) ? receiver as WebContents : undefined
}

/** A session's receivers (a session made elsewhere may hold a single window). */
function receiversOf(session: { sender: ChatReceivers | ChatReceiver }): ChatReceivers {
  const sender = session.sender
  if (sender instanceof ChatReceivers) return sender
  const receivers = new ChatReceivers(sender)
  session.sender = receivers
  return receivers
}

/**
 * Every window and joined screen showing one chat (Always-On Server REQ-006
 * AC4): each gets its events, a new one joins when it opens the chat, and one
 * that closed stops getting them. A chat nobody shows keeps running.
 */
export class ChatReceivers implements ChatReceiver {
  private members: ChatReceiver[]
  constructor(first: ChatReceiver) { this.members = [first] }
  /** The first one still there (the window ids and checks of a single sender). */
  get id(): number { return (this.members.find(member => !(typeof member.isDestroyed === 'function' && member.isDestroyed())) ?? this.members[0])?.id ?? -1 }
  isDestroyed(): boolean { return this.members.every(member => typeof member.isDestroyed === 'function' && member.isDestroyed()) }
  send(channel: string, ...args: unknown[]): void {
    for (const member of this.members) {
      if (typeof member.isDestroyed === 'function' && member.isDestroyed()) continue
      try { member.send(channel, ...args) } catch (error) { log.warn('[codingManager] a chat receiver failed: %O', error) }
    }
  }
  /** True when `receiver` (or a window with its id) already gets the events. */
  includes(receiver: ChatReceiver | number): boolean {
    return typeof receiver === 'number'
      ? this.members.some(member => !member.screen && member.id === receiver)
      : this.members.includes(receiver)
  }
  /** Adds a window or screen that opened the chat; false when it already had it. */
  add(receiver: ChatReceiver): boolean {
    this.members = this.members.filter(member => !(typeof member.isDestroyed === 'function' && member.isDestroyed()))
    if (this.members.includes(receiver) || (!receiver.screen && this.includes(receiver.id))) return false
    this.members.push(receiver)
    return true
  }
  /** A window closed. */
  drop(windowId: number): void {
    this.members = this.members.filter(member => member.screen || member.id !== windowId)
  }
  /** The first window of this app that showed the chat, even one closed since. */
  firstWindow(): WebContents | undefined {
    return this.members.find(member => !member.screen) as WebContents | undefined
  }
  /** A window of this app showing the chat, for what only a window can do. */
  window(): WebContents | undefined {
    for (const member of this.members) {
      const contents = windowContents(member)
      if (contents) return contents
    }
    return undefined
  }
}

/** The id of the window behind a receiver, for file access checks. */
function ownerWindowIdOf(receiver: ChatReceiver | undefined): number | undefined {
  const contents = receiver instanceof ChatReceivers ? receiver.window() : windowContents(receiver)
  return contents ? BrowserWindow.fromWebContents(contents)?.id : undefined
}
import { isSkillsReloadPrompt, skillsReloadCommand } from '../../shared/bundledNames'

interface AgentSession {
  journal?: AgentJournal
  journalSkillRoots?: (roots: JournalSkillRoots) => void
  workspaceRoot?: string
  skillsReloadPending?: boolean
  skillsReloading?: boolean
  skillsReloadTask?: Promise<void>
  sleepBlocked?: boolean
  panelId: string
  physicalPanelId?: string
  attachedChat?: boolean
  attachedPendingWork?: number
  /** Set while a stop closes the chat: its waiting ask is cancelled as `close`, not `stop`. */
  stopCause?: 'close'
  /** The answer being written, so far (REQ-006 AC4): sent to one that opens the chat mid-answer. */
  answerSoFar?: string
  actorId: string
  workspaceId: string
  /** The runtime hosting this session (local or remote). */
  runtime: Runtime
  /** Runtime-absolute workspace path (the locator's path part). */
  cwd: string
  client: PiRpcClient
  lifecycle: AgentLifecycleController
  steeringDelivery?: SteeringDelivery
  voiceSelection?: VoiceSelectionDelivery
  sender: ChatReceivers
  unsubscribeEvents: () => void
  disposeExitWatcher: () => void
  disposeFileRecorder: () => Promise<void>
  abortFileRecorder: () => Promise<void>
  prepareFileRecorder: () => void
  namingTask?: NamingTask
  namingConsidered?: boolean
  disposing?: boolean
  historyChange?: boolean
  historyGeneration?: number
  historyWrites?: number
  submitting?: number
  disposalEnding?: AgentEnding | null
  modelRef: CateAgentModelRef | null
  /** The model the person chose that the agent refused (its key or sign-in is missing, or it
   *  is gone). Until another is set, nothing new runs: the agent would use its previous model
   *  (Always-On Server Fixes REQ-005, INV-06). */
  refusedModel?: { model: CateAgentModelRef; failure: AgentFailure }
  /** Set for a voice conversation (Voice Interface REQ-020). */
  voice?: VoiceOptions & { lastUserMessage?: string }
}

/** Convert renderer-side image attachments to pi's ImageContent shape. */
function toImageContent(images?: CodingImageAttachment[]): PiImageContent[] | undefined {
  if (!images || images.length === 0) return undefined
  return images.map((img) => ({ type: 'image', data: img.data, mimeType: img.mimeType }))
}

/** Result of one extension agent turn: the flattened `text` for convenience plus
 *  the raw assistant `message` (content blocks and all). */
export interface CodingTurnResult {
  text: string
  message: Record<string, unknown> | null
}

interface ExtSession {
  /** The handle returned to the extension — pi's own session file path, so the
   *  conversation can be resumed later with no Cate-side persistence. */
  handle: string
  /** The live pi session's panelId in `sessions`. */
  panelId: string
  extensionId: string
  /** A turn is in flight — one at a time per session. */
  busy: boolean
}

export interface WorkerCodingCreateOptions extends CodingCreateOptions {
  /** The server as the joined screen that started this chat calls it, for its
   *  failures (Always-On Server REQ-006, REQ-014); set by chatsServed.ts only. */
  serverLabel?: string
  /** A sub-agent started with no window open: its panel is in the saved layout,
   *  where no window reports it (Always-On Server REQ-007); set by spawnRuntime.ts only. */
  askerSaved?: boolean
  systemPrompt?: string
  allowedTools?: string[]
  handoffKind?: 'map' | 'board'
  actorMetadata?: ActorMetadata
  journalParentCall?: string
}
export interface CodingWorkerEvent {
  type: 'settled' | 'input' | 'exited'
  actorId: string
  panelId: string
  workspaceId: string
  text?: string
  error?: string
  ending?: AgentEnding | null
  classification?: 'aborted' | 'failed' | 'completed'
}

export class CodingManager {
  private readonly activeToolSnapshots = new Map<string, string[]>()
  activeToolsForActor(actorId: string): string[] | undefined {
    const tools = this.activeToolSnapshots.get(actorId)
    return tools ? [...tools] : undefined
  }
  private readonly queuedStarts = new Map<string, Promise<void>>()
  private readonly queueCancellation = new Map<string, Set<() => void>>()
  private readonly queueGeneration = new Map<string, number>()
  private dispatchNewWork(session: AgentSession, work: () => Promise<void>): Promise<void> {
    const execute = async () => {
      this.requireUnchangedHistory(session)
      session.submitting = (session.submitting ?? 0) + 1
      if (session.attachedChat) session.attachedPendingWork = (session.attachedPendingWork ?? 0) + 1
      try {
        this.requireOpenAttachment(session)
        await work()
      } finally {
        session.submitting--
        if (session.attachedPendingWork) session.attachedPendingWork--
      }
    }
    this.requireUnchangedHistory(session)
    const paused = () => pauseStore.isPaused(session.actorId, session.workspaceId)
    const previous = this.queuedStarts.get(session.panelId)
    if (!paused() && !previous) return execute()
    const generation = this.queueGeneration.get(session.panelId) ?? 0
    const next = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      if ((this.queueGeneration.get(session.panelId) ?? 0) !== generation) throw new Error(englishT('agent:codingSession.queuedTurnStopped'))
      if (this.sessions.get(session.panelId) !== session) throw new AgentFailure('queuedSessionEnded')
      await new Promise<void>((resolve, reject) => {
        const cancellations = this.queueCancellation.get(session.panelId) ?? new Set<() => void>()
        const cleanup = () => { unsubscribePause(); unsubscribeEvents(); cancellations.delete(cancel) }
        const cancel = () => { cleanup(); reject(new Error(englishT('agent:codingSession.queuedTurnStopped'))) }
        const check = () => {
          const status = session.lifecycle.lifecycle.state
          if (!paused() && status !== 'working' && status !== 'waiting') { cleanup(); resolve() }
        }
        const unsubscribePause = pauseStore.subscribe(check)
        const unsubscribeEvents = this.subscribeWorkerEvents(event => { if (event.panelId === session.panelId && event.type === 'settled') check() })
        cancellations.add(cancel)
        this.queueCancellation.set(session.panelId, cancellations)
        check()
      })
      await execute()
    })
    this.queuedStarts.set(session.panelId, next)
    void next.finally(() => { if (this.queuedStarts.get(session.panelId) === next) this.queuedStarts.delete(session.panelId); session.client.refreshSleep?.() }).catch(() => {})
    return next
  }
  private cancelQueuedWork(panelId: string): void {
    this.queueGeneration.set(panelId, (this.queueGeneration.get(panelId) ?? 0) + 1)
    for (const cancel of this.queueCancellation.get(panelId) ?? []) cancel()
    this.queueCancellation.delete(panelId)
    this.queuedStarts.delete(panelId)
  }
  private readonly lifecycleListeners = new Set<() => void>()
  subscribeLifecycle(listener: () => void): () => void {
    this.lifecycleListeners.add(listener)
    return () => { this.lifecycleListeners.delete(listener) }
  }
  private notifyLifecycle(): void {
    for (const listener of this.lifecycleListeners) listener()
  }
  private readonly startListeners = new Set<(workspaceRoot: string, panelId: string) => void>()
  /** Told each time a chat's session is registered here, so `getState` answers for it from
   *  then on: a screen that asked before can ask again (Always-On Server Fixes REQ-001). */
  subscribeChatStarts(listener: (workspaceRoot: string, panelId: string) => void): () => void {
    this.startListeners.add(listener)
    return () => { this.startListeners.delete(listener) }
  }
  private readonly workerListeners = new Set<(event: CodingWorkerEvent) => void>()
  subscribeWorkerEvents(listener: (event: CodingWorkerEvent) => void): () => void {
    this.workerListeners.add(listener)
    return () => { this.workerListeners.delete(listener) }
  }
  private publishWorkerEvent(event: CodingWorkerEvent): void {
    if (this.quitting && event.type !== 'input') event = { ...event, ending: null }
    for (const listener of this.workerListeners) {
      try { listener(event) } catch (error) { log.warn('[codingManager] worker listener failed: %O', error) }
    }
  }
  async deliverActorMessage(actorId: string, text: string): Promise<void> {
    const session = [...this.sessions.values()].find(candidate => candidate.actorId === actorId)
    if (!session) return
    this.requireOpenAttachment(session)
    if (session.lifecycle.lifecycle.state === 'working' || session.lifecycle.lifecycle.state === 'waiting') await this.sessionSteering(session).enqueue(() => session.client.steer(text))
    else await this.dispatchNewWork(session, () => session.client.followUp(text))
  }
  actorModel(actorId: string): CateAgentModelRef | null {
    return [...this.sessions.values()].find(session => session.actorId === actorId)?.modelRef ?? null
  }

  hasActorSession(actorId: string): boolean { return [...this.sessions.values()].some(session => session.actorId === actorId) }
  /** Live agent chats hosted on any of these runtimes (phase 23 REQ-021 AC3). */
  /** Chats answering or waiting for the person (the server's running work). */
  busySessionCount(): number {
    return [...this.sessions.values()].filter(session => session.lifecycle.lifecycle.state === 'working' || session.lifecycle.lifecycle.state === 'waiting').length
  }
  /** The chats answering or waiting for the person, by their own titles, the
   *  most recently started first (the update choice's list, Always-On Server
   *  REQ-005 AC2, Build Spec C-2). */
  busySessions(): Array<{ name: string; waitingForYou: boolean }> {
    return [...this.sessions.values()].reverse()
      .filter(session => session.lifecycle.lifecycle.state === 'working' || session.lifecycle.lifecycle.state === 'waiting')
      .map(session => {
        const actor = session.actorId ? actorStore.getActor(session.actorId) : undefined
        return { name: actor?.goal ?? '', waitingForYou: session.lifecycle.lifecycle.state === 'waiting' }
      })
  }
  liveSessionCountForRuntimes(runtimeIds: readonly string[]): number {
    const wanted = new Set(runtimeIds)
    return [...this.sessions.values()].filter(session => wanted.has(session.runtime.id)).length
  }
  /** Team results and review releases start idle owners, rather than queueing unread text. */
  async wakeActor(actorId: string, text: string): Promise<void> {
    const session = [...this.sessions.values()].find(candidate => candidate.actorId === actorId)
    if (!session) return
    await this.dispatchNewWork(session, async () => {
      if (session.lifecycle.lifecycle.state === 'working' || session.lifecycle.lifecycle.state === 'waiting') await this.sessionSteering(session).enqueue(() => session.client.steer(text))
      else {
        await this.reloadSkillsWhenIdle(session.panelId)
        session.lifecycle.dispatch({ type: 'prompt-sent' })
        await session.client.prompt(text)
      }
    })
  }
  /** A live chat was moved to another Pi window. Its questions, claims and
   *  spawn placement follow it there. A session main doesn't know is ignored. */
  async setHostPanel(sessionKey: string, physicalPanelId: string, sender: ChatReceiver): Promise<boolean> {
    const session = this.sessions.get(sessionKey)
    if (!session || !physicalPanelId || session.physicalPanelId === physicalPanelId) return false
    session.physicalPanelId = physicalPanelId
    // A joined screen's panel is claimed by no window here (as at create).
    const window = windowContents(sender)
    if (!window) return true
    // Another chat may already hold the window; starting there works the same way.
    const claim = await workspaceCateApi.claimCateAgentPanel(session.workspaceId, physicalPanelId, session.actorId, window)
      .catch(error => ({ ok: false, message: error instanceof Error ? error.message : String(error) }))
    if (!claim.ok) log.warn('[codingManager] moved chat could not claim panel=%s: %s', physicalPanelId, claim.message ?? '')
    return true
  }
  callerForPanel(panelId: string): { actorId: string; workspaceId: string; physicalPanelId?: string } | undefined {
    const session = this.sessions.get(panelId)
    return session ? { actorId: session.actorId, workspaceId: session.workspaceId, physicalPanelId: session.physicalPanelId } : undefined
  }

  recordPersonMessage(panelId: string, kind: 'prompt' | 'steer' | 'follow_up', text: string, images?: readonly unknown[]): void {
    this.sessions.get(panelId)?.journal?.personMessage(kind, text, images)
  }

  recordPersonAbort(panelId: string): void {
    this.sessions.get(panelId)?.journal?.personAbort()
  }
  /** Physical host identity and lifecycle for safe agent-driven panel cleanup. */
  panelCloseSessions(workspaceId: string) {
    return [...this.sessions.values()].filter(session => session.workspaceId === workspaceId).map(session => ({
      actorId: session.actorId, panelId: session.physicalPanelId ?? session.panelId,
      state: session.lifecycle.lifecycle.state,
    }))
  }
  /** Snapshot handles for reading visible Pi conversations; never starts a process or turn. */
  panelConversationSessions(workspaceId: string, panelId: string): import('../../main/agents/panelMessages').LivePanelConversation[] {
    return [...this.sessions.values()]
      .filter(session => session.workspaceId === workspaceId && (session.physicalPanelId ?? session.panelId) === panelId)
      .map(session => ({
        sessionKey: session.panelId, actorId: session.actorId, state: session.lifecycle.lifecycle.state,
        read: async () => {
          if (this.sessions.get(session.panelId) !== session) throw new Error(englishT('agent:codingSession.sessionEndedDuringRead'))
          const state = await session.client.getState() as { sessionFile?: string } | null
          if (state?.sessionFile) return { sessionFile: formatLocator({ runtimeId: session.runtime.id, path: state.sessionFile }) }
          return { messages: await session.client.getMessages() }
        },
      }))
  }
  async flagReference(workspaceId: string, { panel, chat }: FlagLocation): Promise<FlagReference | undefined> {
    const sessions = [...this.sessions.values()].filter(session => session.workspaceId === workspaceId && !session.disposing)
    const panelSessions = sessions.filter(session => panel !== undefined && (session.physicalPanelId ?? session.panelId) === panel)
    const exact = chat ? panelSessions.find(session => session.panelId === chat || session.panelId === `cate-direct:${chat}`) : undefined
    if (chat && !exact) return
    const candidates = panelSessions.length ? panelSessions : sessions
    const session = exact ?? candidates.sort((a, b) => agentActivity.get(b.actorId).lastActivity - agentActivity.get(a.actorId).lastActivity)[0]
    if (!session) return
    const actor = session.actorId
    const fallback = session.journal?.sessionReference()
    try {
      const snapshot = await session.client.getState() as { sessionFile?: string } | null
      if (snapshot?.sessionFile) {
        const { readSessionFile } = await import('./sessionFiles')
        const raw = await readSessionFile(formatLocator({ runtimeId: session.runtime.id, path: snapshot.sessionFile }), { scopeId: workspaceId })
        return { actor, ref: flagTranscriptReference(raw, fallback) }
      }
    } catch { /* A disappearing transcript never prevents a person from saving a flag. */ }
    return { actor, ref: fallback ? { session: fallback } : undefined }
  }

  async appendActorChatEvent(actorId: string, event: ChatEvent) {
    const live = [...this.sessions.values()].find(session => session.actorId === actorId)
    if (live?.client.isStarted()) return this.appendChatEvent(live.panelId, event)
    const actor = actorStore.getActor(actorId)
    const file = actor?.chatSessionFile
    if (!actor || !file) throw new Error(englishT('agent:codingSession.savedConversationMissing', { session: String(actorId) }))
    const message = await appendChatEvent(file, event, { scopeId: actor.workspaceId ?? actor.id.split(':')[1] })
    live?.journal?.chatEvent(event, actorId => this.sessionJournal(actorId)?.sessionReference())
    broadcastToAll(CODING_EVENT, { panelId: actorId.split(':').slice(2).join(':'), event: { type: 'cate_chat_event', message } })
    return message
  }
  private sessions = new Map<string, AgentSession>()
  private presentedWakeErrors = new WeakSet<object>()
  private quitCleanupTimedOut = false
  private quitting = false
  /** Video Support REQ-028 AC6: save which file each sent image came from, so a
   *  reopened chat's thumbnails still open their PNGs. Never shown as a row. */
  private async recordImagePaths(session: AgentSession, text: string, images?: CodingImageAttachment[]): Promise<void> {
    // Every message with images gets a record, so records and messages pair up in order.
    if (!images?.length) return
    session.historyWrites = (session.historyWrites ?? 0) + 1
    try {
      const state = await session.client.getState() as { sessionFile?: string } | null
      if (!state?.sessionFile) return
      await appendChatEvent(formatLocator({ runtimeId: session.runtime.id, path: state.sessionFile }), {
        kind: 'image-paths', at: new Date().toISOString(), text, paths: images.map(image => image.path || null),
      }, { scopeId: session.workspaceId, ownerWindowId: ownerWindowIdOf(session.sender) })
    } catch (error) {
      log.warn('[codingManager] could not save sent image paths for %s: %s', session.panelId, error instanceof Error ? error.message : String(error))
    } finally { session.historyWrites-- }
  }
  /** Always-On Server REQ-018: save a failed turn's code, place and model with
   *  the chat, so a reopened chat shows the same row once. Never shown as a row. */
  private async recordFailure(session: AgentSession, state: CateAgentLifecycle, lastAssistant: Record<string, unknown>): Promise<void> {
    session.historyWrites = (session.historyWrites ?? 0) + 1
    try {
      const status = await session.client.getState() as { sessionFile?: string } | null
      if (!status?.sessionFile) return
      // The live row names the model as the picker does: a custom endpoint by its name.
      const catalog = await this.authManager.listAvailableModels().catch(() => [])
      const connection = catalog.find(item => item.provider === lastAssistant.provider && item.id === lastAssistant.model)
      await appendChatEvent(formatLocator({ runtimeId: session.runtime.id, path: status.sessionFile }), failureEvent(state, lastAssistant, new Date().toISOString(), connection), { scopeId: session.workspaceId, ownerWindowId: ownerWindowIdOf(session.sender) })
    } catch (error) {
      log.warn('[codingManager] could not save the failure for %s: %s', session.panelId, error instanceof Error ? error.message : String(error))
    } finally { session.historyWrites-- }
  }
  /** Persist first, then publish a display-only row; never call prompt/steer. */
  async appendChatEvent(panelId: string, event: ChatEvent) {
    const session = this.requireSession(panelId)
    this.requireUnchangedHistory(session)
    session.historyWrites = (session.historyWrites ?? 0) + 1
    try {
      const state = await session.client.getState() as { sessionFile?: string }
      if (!state.sessionFile) throw new Error(englishT('agent:codingSession.sessionFileMissing'))
      const message = await appendChatEvent(formatLocator({ runtimeId: session.runtime.id, path: state.sessionFile }), event, { scopeId: session.workspaceId, ownerWindowId: ownerWindowIdOf(session.sender) })
      session.journal?.chatEvent(event, actorId => this.sessionJournal(actorId)?.sessionReference())
      if (!session.sender.isDestroyed()) session.sender.send(CODING_EVENT, { panelId, event: { type: 'cate_chat_event', message } })
      return message
    } finally { session.historyWrites-- }
  }
  private locks = new KeyedLock()
  // Used to resolve the default model for extension-initiated background runs
  // (see openForExtension) and for the auth-change mirror hook below.
  private authManager: AuthManager
  // Live extension agent sessions, keyed by handle (pi's session file). pi owns
  // all conversation state on disk; Cate keeps only this in-memory handle->client
  // routing, exactly like a panel. One live session per extension is the cap
  // against runaway loops (see openForExtension).
  private readonly extSessions = new Map<string, ExtSession>()
  private extRunSeq = 0

  constructor(authManager: AuthManager, private interruptStore?: InterruptStore) {
    this.authManager = authManager
    onSkillsAdded(scope => {
      for (const session of this.sessions.values()) {
        const matches = scope.scope === 'global' ? !scope.cwd || parseLocator(session.workspaceRoot ?? '').runtimeId === 'local' : session.workspaceRoot === scope.cwd
        if (matches) { session.skillsReloadPending = true; void this.reloadSkillsWhenIdle(session.panelId) }
      }
    })
    // When credentials change, tell every renderer so model pickers and
    // provider status refresh without a panel reload. The OAuth done event
    // reaches only the window that started the flow.
    authManager.setOnChange(() => { void this.handleAuthChanged() })
  }

  private async reloadSkillsWhenIdle(panelId: string): Promise<void> {
    const session = this.sessions.get(panelId)
    if (!session || session.disposing) return
    if (session.skillsReloadTask) {
      await session.skillsReloadTask
      if (session.skillsReloadPending) await this.reloadSkillsWhenIdle(panelId)
      return
    }
    if (session.historyChange || !session.skillsReloadPending || session.client.isSleeping?.() || isRunning(session.lifecycle.lifecycle.state)) return
    session.skillsReloadPending = false
    session.skillsReloading = true
    session.sleepBlocked = true
    const task = (async () => {
      try {
        if (!await installSkillsSetting(session.runtime, session.cwd, session.workspaceRoot ?? session.cwd, undefined, undefined, session.journalSkillRoots)) return
        if (!isRunning(session.lifecycle.lifecycle.state) && !session.disposing) await session.client.prompt(`/${skillsReloadCommand()}`)
        else session.skillsReloadPending = true
      } catch { /* early pickup is best effort; new chats still get the settings */ }
    })()
    session.skillsReloadTask = task
    try { await task } finally {
      session.skillsReloading = false
      session.skillsReloadTask = undefined
    }
    if (session.skillsReloadPending && !isRunning(session.lifecycle.lifecycle.state)) await this.reloadSkillsWhenIdle(panelId)
  }

  private async handleAuthChanged(): Promise<void> {
    // Refresh Pi's cached model availability as well as each window's readiness.
    await Promise.all(Array.from(this.sessions.values()).map(session =>
      session.client.refreshCredentials?.().catch(() => { log.warn('[authManager] session credential status refresh unavailable') }),
    ))
    broadcastToAll(AUTH_CHANGED)
  }

  private async syncConfigToOpenSessions(
    label: 'models',
    sync: (session: AgentSession) => Promise<void>,
  ): Promise<void> {
    await Promise.all(
      Array.from(this.sessions.values()).map((session) =>
        sync(session).catch((err) => {
          log.warn('[codingManager] %s sync failed for %s: %O', label, session.panelId, err)
        }),
      ),
    )
  }

  /** Re-mirror the shared models.json into every open workspace, then ask each
   *  running agent to read it again before the chats are told (Always-On Server
   *  Fixes REQ-006 AC3): a running Pi answers its model list from what it read
   *  at start. A sleeping one is only marked stale, not woken (`refreshCredentials`).
   *  Joined screens hear of it through `onModelsChanged` (AC4). */
  async syncCustomModelsToOpenSessions(): Promise<void> {
    await this.syncConfigToOpenSessions('models', async (session) => {
      await mirrorModelsToWorkspace(session.runtime, session.cwd)
      await session.client.refreshCredentials?.()
    })
    broadcastToAll(AUTH_CHANGED)
    for (const listener of this.modelsListeners) listener()
  }

  private readonly modelsListeners = new Set<() => void>()
  /** Told after the model servers changed and every open agent reread them. */
  onModelsChanged(listener: () => void): () => void {
    this.modelsListeners.add(listener)
    return () => { this.modelsListeners.delete(listener) }
  }

  async create(opts: WorkerCodingCreateOptions, sender: ChatReceiver): Promise<void> {
    return this.locks.run(opts.panelId, async () => {
      const attached = opts.attachedChat ? attachedChatForSession(opts.workspaceId, opts.panelId) : undefined
      if (opts.attachedChat && !attached) throw new Error(t('canvas:attachedChat.workspaceUnavailable'))
      if (attached) opts = { ...opts, askerPanelId: attached.attachedToPanelId }
      const existing = this.sessions.get(opts.panelId)
      if (existing && (existing.client.isStarted() || existing.client.isSleeping?.())) {
        // Idempotent per session key: a second create for a live headless Cate
        // Agent session (or a create racing an in-flight one) is a no-op adoption.
        // Respawning here would strand the first freshly-started pi process and
        // interrupt any in-flight turn. serialized by locks.run, so this check is
        // race-free against a concurrent create for the same key.
        log.info('[codingManager] adopting existing session for %s (create is a no-op)', opts.panelId)
        // A window or joined screen that opens a running chat gets it live from
        // now on (Always-On Server REQ-006 AC2, AC4), starting with its state.
        const added = !existing.sender ? (existing.sender = new ChatReceivers(sender)) : receiversOf(existing).add(sender)
        try {
          if (!sender.isDestroyed()) {
            if (added) sender.send(CODING_EVENT, { panelId: opts.panelId, event: { type: 'cate_agent_state', ...existing.lifecycle.lifecycle } })
            // A reloaded renderer can have the same receiver and an empty picker.
            if (existing.modelRef) sender.send(CODING_EVENT, { panelId: opts.panelId, event: { type: 'cate_model_changed', model: existing.modelRef } })
            // Mid-answer: the answer so far, as its start, before the next piece.
            if (added) for (const event of answerCatchUp(existing.answerSoFar)) sender.send(CODING_EVENT, { panelId: opts.panelId, event })
          }
        } catch { /* a receiver that went meanwhile gets nothing */ }
        // A chat holding a refused model: the opener shows that model with the banner and the held
        // composer, as the screens that saw the refusal do (REQ-005 AC1, REQ-006 AC5). Also to a
        // receiver it already had: a reloaded window or a screen's reloaded window opens it afresh.
        // The model first, since a pick clears the hold; sent as a switch's refusal, so no turn fails.
        const refused = existing.refusedModel
        if (refused && !existing.modelRef) {
          try {
            if (!sender.isDestroyed()) sender.send(CODING_EVENT, { panelId: opts.panelId, event: { type: 'cate_model_changed', model: refused.model } })
            this.sendErrorEvent(sender, opts.panelId, refused.failure.info, true, true)
          } catch { /* a receiver that went meanwhile gets nothing */ }
        }
        return
      }
      if (existing) {
        log.warn('[codingManager] replacing stopped session for %s', opts.panelId)
        await this.disposeInternal(opts.panelId)
      }

      const caller = !opts.callerActorId || opts.callerActorId === HUMAN_PROCESS_SESSION_KEY
        ? actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
        : actorStore.getActor(opts.callerActorId)
      if (!caller) {
        throw new ActorStoreError(
          'no-actor-binding',
          englishT('agent:codingSession.spawnRequiresIdentity'),
        )
      }
      actorOperations.requireSpawn(caller)

      // Resolve the workspace's runtime from its locator (throws if a remote
      // runtime isn't connected — surfaced as a start error).
      const { runtimeId, path: cwd } = parseLocator(opts.cwd)
      const workspace = getWorkspaceInfo(opts.workspaceId)
      if (!workspace?.rootPath || (opts.workspaceRoot && workspace.rootPath !== opts.workspaceRoot)) {
        throw new Error(englishT('agent:codingSession.workspaceNotOpen'))
      }
      if (parseLocator(workspace.rootPath).runtimeId !== runtimeId) throw new Error(englishT('agent:codingSession.runtimeMismatch'))
      // A joined server app's chats run there, with its sign-ins (INV-04); this
      // app never runs one on it itself, even when the server offers no services.
      if (joinedServerApp(runtimeId)) throw new MessageError({ key: 'agent:codingSession.serverChatsUnavailable' }, 'server-chats-unavailable')
      const access = { scopeId: opts.workspaceId, ownerWindowId: ownerWindowIdOf(sender) }
      const runtime = withFileAccess(runtimes.resolve(runtimeId), access)
      await runtime.validatePathStrict(cwd, access.ownerWindowId, access.scopeId)
      // A server's chat list keeps Pi's bare path: a file on that server.
      if (opts.sessionFile) opts = { ...opts, sessionFile: sessionFileOnRuntime(opts.sessionFile, runtimeId) }
      if (opts.sessionFile) {
        const saved = parseLocator(opts.sessionFile)
        if (saved.runtimeId !== runtimeId) throw new Error(englishT('agent:codingSession.savedRuntimeMismatch'))
        // Read from before Pi starts: an unavailable saved file must never become a new chat.
        const { checkSessionReadable } = await import('./sessionTail')
        try {
          await checkSessionReadable(opts.sessionFile, access)
        } catch (error) {
          // The one exception: the window says Pi never wrote this chat (its agent
          // ended during the first message), and the file indeed doesn't exist.
          // That chat starts afresh; Pi names its new file.
          if (!opts.startIfUnwritten || (error as { code?: unknown } | null)?.code !== 'ENOENT') throw error
          log.info('[codingManager] panel=%s starts afresh: its first message was never saved', opts.panelId)
          opts = { ...opts, sessionFile: undefined }
        }
      }

      const retainedWorkerContinuation = !!opts.sessionFile && !opts.actorMetadata && caller.kind === 'human'
      opts = await humanWorkerResumeOptions(opts,
        actorStore.getActor(cateAgentEndpointKey(opts.workspaceId, opts.panelId)), caller,
        () => getWorkspaceLockStore(opts.workspaceId).list({ resource: `panel:${opts.askerPanelId}` })
          .some(lock => lock.holderActorId === caller.id),
        name => resolveSpawnRole(runtime, cwd, name))

      // Workspace opening seeds in the background. Wait for the embedded
      // agent's skill before Pi starts, and before mirroring it to a worktree.
      await seedCateCliSkill(opts.workspaceRoot ?? opts.cwd, access)

      // The workspace manifest is canonical; materialize its managed skills in
      // this checkout before pi discovers project skills on startup.
      try {
        const worktree = resolveWorktreeContext(opts.workspaceRoot ?? opts.cwd, opts.cwd)
        if (worktree) {
          await syncWorkspaceSkills(worktree.base.locator, worktree.checkout.locator, access)
          await mirrorWorkspaceAbout(worktree.base.locator, worktree.checkout.locator)
        }
      } catch (err) {
        log.warn('[codingManager] worktree skill sync failed for %s: %O', opts.panelId, err)
      }

      // Cate uses the same direct agent home and extension set for every chat.
      await prepareCodingDir(runtime, cwd)
      await mirrorModelsToWorkspace(runtime, cwd)
      await installPlanModeExtension(runtime, cwd)
      await installCanvasModeExtension(runtime, cwd)
      await installFileObservationExtension(runtime, cwd)
      await installShellCaptureExtension(runtime, cwd)
      await removeSubagentExtension(runtime, cwd)
      await installAskUserExtension(runtime, cwd)
      await installLockExtension(runtime, cwd)
      await installKanbanExtension(runtime, cwd)
      await installMapExtension(runtime, cwd)
      await installArtifactExtension(runtime, cwd)
      await installDataExtension(runtime, cwd)
      await installExtensionsExtension(runtime, cwd)
      await installWorkspaceExtension(runtime, cwd)
      await installToolsExtension(runtime, cwd)
      if (opts.allowedTools) await installWorkerTeamExtension(runtime, cwd)
      else await installTeamExtension(runtime, cwd)
      await installAgentWaitExtension(runtime, cwd)
      await installBrowserExtension(runtime, cwd)
      await installMediaExtension(runtime, cwd)
      await installPptxExtension(runtime, cwd)
      await installTerminalExtension(runtime, cwd)
      await installOrchestratorExtension(runtime, cwd)
      await installSkillsReloadExtension(runtime, cwd)
      const journalSkills = {
        cwd, home: '', builtIn: [], extension: [], user: [],
        read: (file: string) => runtime.file.readBinary(file),
      }
      const journalSkillRoots = (roots: JournalSkillRoots) => Object.assign(journalSkills, roots)
      try { await installSkillsSetting(runtime, cwd, opts.workspaceRoot ?? opts.cwd, undefined, undefined, journalSkillRoots) }
      catch (error) { log.warn('[skills] launch settings write failed: %O', error) }
      const extraArgs: string[] = []
      if (opts.sessionFile) extraArgs.push('--session', parseLocator(opts.sessionFile).path)
      if (attached) {
        const { path: root } = parseLocator(workspace.rootPath)
        const directory = attachedChatDirectory(runtimeId, root, attached)
        await runtime.file.mkdir(directory)
        extraArgs.push('--session-dir', directory)
      }
      // REQ-020 c6: only a voice chat loads cate-voice; a typed chat never does.
      if (opts.voice) extraArgs.push(...voiceSessionArgs(await installVoiceExtension(runtime, cwd)))
      const profileSource = findSourceDir([
        path.join(app.getAppPath(), 'src', 'agent', 'profile'),
        path.join(process.resourcesPath ?? '', 'agent-profile'),
      ])
      if (!profileSource) throw new Error(t('main:errors.profileDirMissing'))
      const promptPath = await mirrorProfile(runtime, cwd, app.getPath('userData'), profileSource, message => log.warn(message))
      extraArgs.push('--system-prompt', opts.systemPrompt ?? promptPath)
      if (attached?.quickSource) extraArgs.push('--append-system-prompt', t('chat:selection.system'))

      const env: Record<string, string> = {
        ...(process.env.CATE_E2E === '1' && process.env.CATE_E2E_SKILLS_HOME && runtimeId === 'local' ? { HOME: process.env.CATE_E2E_SKILLS_HOME } : {}),
        PI_CODING_AGENT_DIR: hostCodingDir(runtimeId, cwd),
        [ENV_NAMES.PANEL_ID]: opts.askerPanelId ?? opts.panelId,
        ...(opts.allowedTools ? { [ENV_NAMES.ALLOWED_TOOLS]: JSON.stringify(opts.allowedTools) } : {}),
        ...(opts.handoffKind ? { [ENV_NAMES.HANDOFF_KIND]: opts.handoffKind } : {}),
        ...(opts.voice ? voiceSessionEnv(opts.voice) : {}),
      }

      // The embedded agent retains a panel-bound endpoint for native
      // worktree/window affinity, but uses the same public cate CLI as terminal
      // agents for orchestration.
      const cateApi = await workspaceCateApi.ensureCateAgentEndpoint(
        opts.workspaceId,
        opts.panelId,
        cwd,
        windowContents(sender),
      )
      if (cateApi) {
        env[ENV_NAMES.API] = `http://127.0.0.1:${cateApi.port}`
        env[ENV_NAMES.TOKEN] = cateApi.token
      }

      const client = new PiRpcClient(runtime, {
        cwd,
        workspaceId: opts.workspaceId,
        provider: opts.model?.provider,
        model: opts.model?.model,
        args: extraArgs.length > 0 ? extraArgs : undefined,
        env,
      })
      // E2E fixtures drop a scripted provider extension beside the bundled ones.
      const sleepAlsoAllowed = process.env.CATE_E2E === '1' ? (process.env.CATE_E2E_SLEEP_EXTENSIONS ?? '').split(',').filter(Boolean) : []
      const sleepUnsupported = runtime.id !== 'local' ? 'it runs on a remote host'
        : await sleepUnsupportedReason(cwd, hostCodingDir(runtime.id, cwd), sleepAlsoAllowed)
      const sleepSupported = sleepUnsupported === null
      // Sleep is invisible by design, so say once why a chat will keep its process.
      if (!sleepSupported && !opts.voice) log.info('[codingManager] panel=%s stays awake while idle: %s', opts.panelId, sleepUnsupported)

      // Ensure pi is present on the host BEFORE start. pi ships in the runtime
      // tarball (remote) or is resolved/extracted client-side (local), so on a
      // provisioned host this is a quick verify.
      await runtime.agent.ensurePi()

      // A remote workspace's failures name its server, and the model server the
      // server couldn't reach (REQ-013, REQ-014). Custom endpoints are read now and
      // at each run, so the address is at hand when a failure arrives.
      // A chat a joined screen started here names the server as that screen calls it (Always-On Server REQ-006).
      const serverLabel = opts.serverLabel ?? (runtimeId !== 'local' && isRemoteRuntimeConnection(workspace.connection) ? runtimeConnectionLabel(workspace.connection) : undefined)
      let modelServers: Awaited<ReturnType<typeof readCustomOpenAIProviders>> = serverLabel ? await readCustomOpenAIProviders().catch(() => []) : []
      const refreshModelServers = (): void => { if (serverLabel) void readCustomOpenAIProviders().then(list => { modelServers = list }).catch(() => {}) }

      const priorActor = actorStore.getActor(cateAgentEndpointKey(opts.workspaceId, opts.panelId))
      const savedGoal = opts.goal?.trim()
      const piActor = actorStore.registerPi(opts.workspaceId, opts.panelId, opts.actorDisplayName?.trim(), {
        ...(!priorActor ? { startedBy: { kind: 'actor' as const, actorId: caller.id } } : {}),
        ...(savedGoal && [...savedGoal].length <= 110 && !priorActor?.goal ? { goal: savedGoal } : {}),
        ...opts.actorMetadata,
        ...(!priorActor && !opts.sessionFile && caller.kind === 'human' && opts.panelId.startsWith('cate-direct:') && !opts.actorMetadata?.parentActorId
          ? {naming:{source:opts.actorDisplayName?.trim() ? 'user' as const : 'default' as const,status:opts.actorDisplayName?.trim() ? 'complete' as const : 'ready' as const}} : {}),
      })
      actorStore.bind(piActor.id, piActor.id)

      try {
        await client.start()
      } catch (err) {
        actorStore.endSession(piActor.id)
        const message = err instanceof Error ? err.message : String(err)
        log.warn('[codingManager] failed to start pi for %s: %s', opts.panelId, message)
        const unavailable = !!opts.model && isUnknownModelError(client.getStderr() || message)
        this.sendErrorEvent(
          sender,
          opts.panelId,
          unavailable ? modelUnavailable(opts.model!).info : agentFailure(agentErrorCode(err instanceof Error ? err : message, 'startFailedNewChat')),
          unavailable,
        )
        throw err
      }

      // A chat a joined screen started has no window here to claim (Always-On Server REQ-006).
      const claimWindow = windowContents(sender)
      const ownPanelClaim = opts.actorMetadata?.parentActorId || attached || !claimWindow ? { ok: true } : await workspaceCateApi.claimCateAgentPanel(
        opts.workspaceId,
        opts.askerPanelId ?? opts.panelId,
        piActor.id,
        claimWindow,
      )
      if (!ownPanelClaim.ok) {
        log.warn(
          '[codingManager] pi panel claim failed panel=%s code=%s: %s',
          opts.panelId,
          ownPanelClaim.code ?? 'unknown',
          ownPanelClaim.message ?? t('main:errors.panelClaimFailed'),
        )
      }

      const publish = (event: CodingEventEnvelope['event']): void => {
        try {
          const receiver = this.sessions.get(opts.panelId)?.sender ?? sender
          if (!receiver.isDestroyed()) receiver.send(CODING_EVENT, { panelId: opts.panelId, event })
        } catch (err) {
          log.warn('[codingManager] failed to forward event: %O', err)
        }
      }
      // Pi can silently abort a dialog before settling. Its durable record
      // still needs cleanup, but that cleanup must not send a second reply.
      const cancelPending = (cancelledBy: 'stop' | 'asker-exit' | 'agent', dialogId?: string): void => {
        for (const record of this.interruptStore?.listAllPending() ?? []) {
          if (record.actor.id === piActor.id && record.workspaceId === opts.workspaceId && ((record.dialogId && (!dialogId || dialogId === record.dialogId)) || (!dialogId && record.source === 'external-tool'))) {
            this.interruptStore!.resolve(record.id, 'cancel', { cancelledBy: cancelledBy === 'stop' && this.sessions.get(opts.panelId)?.stopCause === 'close' ? 'close' : cancelledBy })
          }
        }
      }
      const lifecycle = new AgentLifecycleController(client, {
        publish,
        cancelDialog: id => cancelPending('stop', id),
        onChange: state => { this.notifyLifecycle(); actorActivity.arm(piActor.id, projectActorActivity(state.state)); client.refreshSleep?.(); if (!isRunning(state.state)) void this.reloadSkillsWhenIdle(opts.panelId) },
      })
      const fileRecorder = createAgentFileRecorder(agentHistory, () => getWorkspaceConfig(opts.workspaceRoot ?? opts.cwd).files.excluded, async (actorId, file, tool) => {
        const { artifactForFile } = await import('../../main/artifacts/artifactService')
        const artifact = await artifactForFile(opts.workspaceId, file)
        if (!artifact) return undefined
        return agentHistory.resource(actorId, { key: `artifact:${artifact.id}`, type: 'artifact', name: artifact.name, open: false }, tool === 'read' ? 'read' : 'write', { tool })
      })
      const skillRecorder = createAgentSkillRecorder({ cwd, runtimeId: runtime.id, previousSkills: agentHistory.get(piActor.id).skills,
        record: entry => agentHistory.skill(piActor.id, entry) })
      const refreshSkillCommands = async () => {
        try { skillRecorder.commands(await client.getCommands()) }
        catch { /* Metadata is optional; successful SKILL.md reads still identify skills. */ }
      }
      try { fileRecorder.prepare(cwd, runtime) } catch (error) { log.warn('[overview] file watcher unavailable: %O', error) }
      const fileStarts = new Map<string, Promise<void>>()
      const directStarts = new Map<string, { tool: string; args: Record<string, unknown> }>()
      const fileInvalidations = new Map<string, { path?: string }>()
      let compactionBeforeTokens: number | undefined
      let compactionSnapshot: Promise<import('../../shared/chatEvents').EventMessage> | undefined
      const steeringDelivery = new SteeringDelivery(publish)
      const voiceSelection = opts.voice ? new VoiceSelectionDelivery(opts.workspaceId, cateAgentEndpointKey(opts.workspaceId, opts.panelId)) : undefined
      // The journal's panel is the session's host panel, never the endpoint key: for a worker or
      // a composer-started chat that key is a chat id, which no panel has (REQ-019 AC3).
      const endpointIsChat = opts.panelId.startsWith('cate-direct:') || !!piActor.parentActorId
      let provenance: ProvenanceRecorder | undefined
      const journal = new AgentJournal({
        ws: opts.workspaceId, actor: piActor.id,
        panel: () => this.sessions.get(opts.panelId)?.physicalPanelId ?? opts.askerPanelId ?? (endpointIsChat ? undefined : opts.panelId),
        runtime: runtime.id === 'local' ? undefined : runtimes.backEndHello?.(runtime.id)?.runtimeVersion ?? 'unknown',
        write: recordJournalEvent, recording: optimizationCaptureActive, skills: journalSkills
      })
      const unsubscribeEvents = client.onEvent((event) => {
        const input = event as { type: string; [key: string]: unknown }
        journal.observe(input)
        provenance?.observe(input)
        if (input.type === 'extension_ui_request' && (input.statusKey === SHELL_CAPTURE_STATUS_KEY || input.statusKey === GUIDANCE_STATUS_KEY)) return
        const writing = this.sessions.get(opts.panelId)
        if (writing?.client === client) writing.answerSoFar = answerSoFar(writing.answerSoFar, input)
        skillRecorder.event(input)
        let failurePlace: import('../../shared/modelServerPlace').FailurePlace | undefined
        if (input.type === 'message_end' && input.message && typeof input.message === 'object') {
          const message = input.message as { role?: string; provider?: string; stopReason?: string; errorMessage?: string; timestamp?: number }
          // Pi emits this when a prompt (including queued steering) reaches the agent.
          if (message.role === 'user' && writing?.client === client) this.timelineDelivered(writing)
          if (serverLabel && message.role === 'assistant' && message.stopReason === 'error' && message.errorMessage) {
            failurePlace = unreachablePlace(message.errorMessage, { server: serverLabel, provider: message.provider, modelServers })
            // This computer is the server: whether macOS here clearly blocked its own
            // request is judged here, by this platform (REQ-007 AC5, provisional).
            const block = failurePlace?.address
              ? serverRequestBlock(connectPlatform(), { address: failurePlace.address, errorMessage: message.errorMessage, ...(typeof message.timestamp === 'number' ? { elapsedMs: Date.now() - message.timestamp } : {}) })
              : undefined
            if (failurePlace && block) failurePlace = { ...failurePlace, networkBlock: block }
          }
          // This computer's Connections marks only what this computer reached
          // (REQ-014 AC5): a remote agent's requests leave from the server.
          if (runtimeId === 'local' && message.role === 'assistant' && message.provider) {
            const code = agentErrorCode(message.errorMessage ?? '')
            if (message.stopReason !== 'error' || code === 'authFailed' || code === 'providerUnreachable') {
              void Promise.resolve().then(() => this.authManager.status()).then(statuses => {
                const status = statuses.find(status => status.id === message.provider && status.connected)
                if (status) setKeyHealth(message.provider!,message.stopReason !== 'error' ? 'ok' : code === 'authFailed' ? 'needsAttention' : 'unreachable',status.method)
              }).catch(() => {})
            }
          }
        }
        if (input.type === 'agent_start') {
          toolAllowances.begin(piActor.id)
          void refreshSkillCommands()
          refreshModelServers()
        }
        const inventoryMessage = input.method === 'notify' ? input.message : input.method === 'input' ? input.title : undefined
        if (input.type === 'extension_ui_request' && typeof inventoryMessage === 'string' && inventoryMessage.startsWith('cate-active-tools:')) {
          let recorded = false
          try {
            const snapshot = JSON.parse(inventoryMessage.slice('cate-active-tools:'.length)) as { tools?: unknown; ready?: boolean }
            const tools = snapshot.tools
            if (Array.isArray(tools) && tools.every(tool => typeof tool === 'string' && tool && !tool.includes('*'))) {
              this.activeToolSnapshots.set(piActor.id, [...tools])
              const launch = actorStore.getActor(piActor.id)?.workerLaunch
              if (snapshot.ready && launch?.allowedTools.some(tool => tool.endsWith('*'))) actorStore.updateMetadata(piActor.id, { workerLaunch: { ...launch, allowedTools: [...tools] } })
              recorded = true
            }
          } catch (error) { log.warn('[team] Invalid active tool snapshot: %O', error) }
          if (input.method === 'input') client.writeRaw({ type: 'extension_ui_response', id: input.id, ...(recorded ? { value: 'recorded' } : { cancelled: true }) })
          return
        }
        steeringDelivery.onEvent(input)
        voiceSelection?.onEvent(input)
        const voiceStatus = opts.voice ? parseVoiceStatus(input) : null
        if (voiceStatus) {
          // REQ-029 c4: the skip is shown by Cate, in the blocked call's place.
          void handleVoiceStatus(voiceStatus, { publish, append: row => this.appendChatEvent(opts.panelId, row) })
            .catch(error => log.warn('[voice] skipped call not recorded: %O', error))
          return
        }
        if (input.type === 'extension_ui_request' && input.method === 'setStatus' && input.statusKey === 'cate:file-observation:v1') {
          try {
            const observed = JSON.parse(String(input.statusText)) as { toolCallId?: unknown; toolName?: unknown; path?: unknown; existed?: unknown }
            if (typeof observed.toolCallId === 'string' && typeof observed.path === 'string' && path.isAbsolute(observed.path)
              && typeof observed.existed === 'boolean') {
              skillRecorder.observe(observed.toolCallId, observed.path)
              const call = directStarts.get(observed.toolCallId)
              if (call && call.tool === observed.toolName) {
                const invalidation = fileInvalidations.get(observed.toolCallId)
                if (invalidation) invalidation.path = formatLocator({ runtimeId: runtime.id, path: observed.path })
                directStarts.delete(observed.toolCallId)
                fileStarts.set(observed.toolCallId, fileRecorder.start(piActor.id, observed.toolCallId, call.tool, call.args, cwd, runtime,
                  { path: observed.path, existed: observed.existed }).catch(error => log.warn('[overview] file observation failed: %O', error)))
              }
            }
          } catch (error) { log.warn('[overview] invalid pre-tool file observation: %O', error) }
          return
        }
        if (input.type === 'compaction_start') {
          const assistant = lifecycle.model.lastAssistant as { usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } } | undefined
          const usage = assistant?.usage
          const before = { at: new Date().toISOString(), contextUsed: usage ? (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : undefined }
          compactionBeforeTokens = before.contextUsed
          compactionSnapshot = import('../../main/agents/statsRuntime').then(module => module.snapshotsFor(this).take(piActor.id, 'before-compaction', undefined, before))
          void compactionSnapshot.catch(error => log.warn('[stats] before compaction: %O', error))
        }
        if (input.type === 'compaction_end') {
          const snapshot = compactionSnapshot
          const beforeTokens = compactionBeforeTokens
          compactionSnapshot = undefined
          compactionBeforeTokens = undefined
          void (async () => {
            try {
              const row = await snapshot
              const module = await import('../../main/agents/statsRuntime')
              const stats = await module.refreshActorStats(piActor.id, undefined, this)
              if (row && stats?.context) await module.snapshotsFor(this).compacted(piActor.id, row.id, stats.context.used)
              journal.compacted(beforeTokens, stats?.context?.used, input.reason)
            } catch (error) { log.warn('[stats] after compaction: %O', error) }
            publish(event as CodingEventEnvelope['event'])
            lifecycle.dispatch(input)
          })()
          return
        }
        if (input.type === 'agent_start') fileRecorder.prepare(cwd, runtime)
        agentActivity.event(piActor.id, input, cwd)
        if (input.type === 'tool_execution_start') {
          const key = String(input.toolCallId)
          const tool = String(input.toolName)
          const args = (input.args ?? {}) as Record<string, unknown>
          if (['write', 'edit', 'bash'].includes(tool)) fileInvalidations.set(key, {})
          if (['read', 'write', 'edit'].includes(tool)) directStarts.set(key, { tool, args })
          else fileStarts.set(key, fileRecorder.start(piActor.id, key, tool, args, cwd, runtime).catch(error => log.warn('[overview] file observation failed: %O', error)))
        }
        if (input.type === 'tool_execution_end') {
          const key = String(input.toolCallId)
          directStarts.delete(key)
          const invalidation = fileInvalidations.get(key)
          fileInvalidations.delete(key)
          if (invalidation) {
            // Re-read even on tool failure: writes or shell commands may have
            // partially succeeded. Missing path observations fall back to the
            // workspace, rather than guessing Pi's path normalization.
            const change: AgentFilesChangedEvent = {
              workspaceId: opts.workspaceId,
              runtimeId: runtime.id,
              ...(invalidation.path ? { paths: [invalidation.path] } : {}),
            }
            broadcastToAll(AGENT_FILES_CHANGED, change)
          }
          // Local direct-file starts are synchronous up to their resolved
          // promise; close their live marker in this event, before a turn can
          // settle. Remote starts still close when their stat completes.
          fileRecorder.end(piActor.id, key)
          void fileStarts.get(key)?.then(() => fileRecorder.end(piActor.id, key)).catch(() => {})
          fileStarts.delete(key)
        }
        if (input.type === 'extension_ui_request' && typeof input.id === 'string' && ['select', 'confirm', 'input', 'editor'].includes(String(input.method))) {
          const store = this.interruptStore ??= getInterruptStore()
          if (store.listAllPending().some(r => r.dialogId === input.id && r.actor.id === piActor.id && r.workspaceId === opts.workspaceId)) return
          const askUser = typeof input.title === 'string' && input.title.startsWith('cate-ask-user:')
          try {
            const envelope = askUser ? JSON.parse(String(input.title).slice('cate-ask-user:'.length)) : undefined
            const capabilityQuestions = envelope ? workerSpawnQuestion(envelope, piActor) : undefined
            let surfaceId = envelope?.panelId
            if (surfaceId !== undefined && envelope?.reason !== 'acquire') {
              const panel = resolveInterruptPanel(opts.workspaceId, piActor, surfaceId)
              if (!panel) throw new Error(englishT('agent:codingSession.panelMissing'))
              surfaceId = panel.panelId
            }
            const timeoutMs = envelope?.timeoutSeconds !== undefined ? envelope.timeoutSeconds * 1000 : typeof input.timeout === 'number' ? input.timeout : undefined
            const record = store.create({
              actor: piActor, workspaceId: opts.workspaceId, askerPanelId: this.sessions.get(opts.panelId)?.physicalPanelId ?? opts.askerPanelId ?? opts.panelId, dialogId: input.id,
              source: askUser ? 'ask_user' : 'extension-dialog', reason: envelope?.reason as InterruptReason | undefined,
              surfaceId,
              ...(envelope?.narrative !== undefined ? { narrative: envelope.narrative } : {}),
              ...(envelope?.cardId !== undefined ? { sourceCard: envelope.cardId } : {}),
              affordances: { accept: true, cancel: true, ...(askUser || ['select', 'confirm'].includes(String(input.method)) ? { decline: true } : {}) },
              payload: { questions: capabilityQuestions ?? (askUser ? checkedSuggestions(askUserInterruptQuestions(envelope.questions), runtimeId === 'local') : [{ text: String(input.title ?? input.message ?? ''), ...(Array.isArray(input.options) ? { choices: input.options as string[] } : {}) }]) },
              ...(timeoutMs !== undefined ? { timeoutMs, onTimeout: envelope?.onTimeout ?? (askUser ? undefined : 'abandon') } : {}),
            })
            const unsubscribe = store.subscribe((resolved, transition) => {
              if (transition !== 'resolved' || resolved.id !== record.id) return
              unsubscribe()
              if (capabilityQuestions) grantWorkerSpawnAnswer(envelope, piActor, resolved, actorCapabilityStore)
              lifecycle.dispatch({ type: 'dialog-expired', id: input.id })
              // Disk is already committed. Route only to the client that asked.
              const response = askUser
                ? { value: JSON.stringify({ resolution: resolved.resolution, ...(resolved.cancelledBy === 'close' ? { cancelledBy: 'close' } : {}), ...(mergedPeers(resolved, store.list()).length ? { mergedNames: mergedPeers(resolved, store.list()).map(peer => peer.actor.displayName) } : {}), ...(resolved.reason === 'acquire' && resolved.resolution === 'accept' && !resolved.answer ? { text: englishT('agent:codingSession.accessReady', { provider: String('site' in resolved.payload ? resolved.payload.site : 'the site') }) } : {}), answers: resolved.answer?.choices ?? [], ...(resolved.answer?.notes ? { notes: resolved.answer.notes } : {}), ...(resolved.answer?.text ? { text: resolved.answer.text } : {}) }) }
                : resolved.resolution === 'accept'
                  ? input.method === 'confirm' ? { confirmed: resolved.answer?.text !== 'false' } : { value: resolved.answer?.text ?? resolved.answer?.choices?.[0]?.[0] ?? '' }
                  : { cancelled: true }
              if (resolved.cancelledBy !== 'agent' && resolved.cancelledBy !== 'asker-exit' && client.isStarted()) client.writeRaw({ type: 'extension_ui_response', id: input.id, ...response })
            })
          } catch (error) {
            client.writeRaw({ type: 'extension_ui_response', id: input.id, ...(askUser ? { value: JSON.stringify({ error: error instanceof Error ? error.message : String(error), ...((error as { code?: string }).code ? { code: (error as { code: string }).code } : {}) }) } : { cancelled: true }) })
            return
          }
          // The durable record precedes both renderer publication and waiting.
          publish(event as CodingEventEnvelope['event'])
          lifecycle.dispatch({ ...input, storeOwnsTimeout: true })
          return
        }
        if (input.type === 'agent_settled') {
          toolAllowances.end(piActor.id)
          cancelPending('agent')
        }
        publish(event as CodingEventEnvelope['event'])
        lifecycle.dispatch(failurePlace ? { ...input, failurePlace } : input)
        if (input.type === 'agent_settled') {
          if (lifecycle.lifecycle.state === 'aborted') void fileRecorder.abort()
          const state = lifecycle.lifecycle
          if (state.state === 'failed' && lifecycle.model.lastAssistant?.stopReason === 'error') {
            const session = this.sessions.get(opts.panelId)
            if (session) void this.recordFailure(session, state, lifecycle.model.lastAssistant)
          }
          agentActivity.settled(piActor.id, state.state, agentMessageText(lifecycle.model.lastAssistant), state.errorMessage, state.errorCode)
          this.publishWorkerEvent({ type: 'settled', actorId: piActor.id, panelId: opts.panelId, workspaceId: opts.workspaceId,
            text: agentMessageText(lifecycle.model.lastAssistant), error: state.errorMessage,
            ending: this.sessions.get(opts.panelId)?.disposing ? this.sessions.get(opts.panelId)?.disposalEnding ?? null : undefined,
            classification: state.state === 'aborted' ? 'aborted' : state.state === 'failed' ? 'failed' : 'completed' })
          if (opts.voice && state.state === 'settled') this.summarize(opts.panelId)
          // Artifacts REQ-005.3: what the agent wrote this turn becomes ready.
          if (opts.workspaceId) void import('../../main/artifacts/artifactService').then(({ noteAgentTurnSettled }) => noteAgentTurnSettled(opts.workspaceId!, piActor.id)).catch(() => undefined)
          // Extensions REQ-009.3: an extension this chat installed and never showed is ready once its turn ends.
          void import('../../main/extensions/installedExtensions').then(({ installedExtensions }) => { installedExtensions().noteChatSettled(piActor.id) }).catch(() => undefined)
        }
      })

      // If pi exits UNEXPECTEDLY (crash on launch, killed, etc.), surface its
      // exit code + stderr to the panel instead of letting every subsequent RPC
      // hang for 30s. stop()/dispose set a flag so a clean shutdown stays quiet.
      let starting = true
      const disposeExitWatcher = client.onExit((code, stderr, endReason) => {
        journal.exited(code, endReason ?? 'unexpected')
        const reason = stderr ? `\n${stderr}` : ''
        log.warn('[codingManager] pi exited unexpectedly panel=%s code=%s%s%s', opts.panelId, code, endReason ? ` (${endReason})` : '', reason)
        // The connection to a remote server closed (REQ-013): a working agent
        // stopped and says so, naming the server; an idle one shows nothing new,
        // and nothing records it as failed (its board cards, a waiting parent,
        // its final stats row in the chat).
        const dropped = endReason === 'connectionClosed'
        const stoppedWork = !dropped || isRunning(lifecycle.lifecycle.state)
        const unavailable = starting && !!opts.model && isUnknownModelError(stderr ?? '')
        const failure = dropped ? agentFailure('connectionDropped', { server: serverLabel ?? '' })
          : unavailable ? modelUnavailable(opts.model!).info : agentFailure('processExited', { code, ...(stderr ? { detail: stderr } : {}) })
        const message = englishText(failure.messageRef)
        toolAllowances.end(piActor.id)
        voiceSelection?.clear()
        cancelPending('asker-exit')
        void fileRecorder.dispose()
        steeringDelivery.fail()
        publish({ type: 'cate_session_ended' })
        lifecycle.dispatch({ type: 'process-exited', message, failure, ...(dropped ? { reason: endReason, ...(serverLabel ? { place: { server: serverLabel } } : {}) } : {}) })
        if (stoppedWork) agentActivity.settled(piActor.id, 'failed', '', message, failure.code)
        // A crashed top-level Pi stays inspectable, but its board assignments
        // still need the same orphan disposition as an ended actor.
        if (stoppedWork && !piActor.parentActorId) void Promise.all([
          import('../../main/boards/boardService'), import('../../main/agents/workerDisposition'), import('../../main/agents/workerResults'),
        ]).then(async ([boards, disposition, results]) => {
          if (results.hasWorkerRun(piActor.id)) return
          const store = await boards.getWorkspaceBoards(opts.workspaceId)
          await disposition.releaseEndedActorCards(store.list(), [{ ...piActor, endedAt: new Date().toISOString(), outcome: 'failed' }],
            getWindowPanels().filter(panel => panel.workspaceId === opts.workspaceId))
        }).catch(error => log.warn('[codingManager] failed to release crashed actor assignments: %O', error))
        if (stoppedWork) this.publishWorkerEvent({ type: 'exited', actorId: piActor.id, panelId: opts.panelId, workspaceId: opts.workspaceId, error: message, classification: 'failed', ending: starting || this.quitting ? null : { cause: 'process-exited' } })
        if (stoppedWork && !starting && !this.quitting && !this.sessions.get(opts.panelId)?.disposing) void import('../../main/agents/statsRuntime').then(stats => stats.finalStats(piActor.id, { cause: 'process-exited' }, 'failed', this)).catch(error => log.warn('[stats] process exit: %O', error))
        if (stoppedWork) this.sendErrorEvent(this.sessions.get(opts.panelId)?.sender ?? sender, opts.panelId, failure, unavailable)
      })

      // REQ-020 c10: a voice conversation's agent has the human's map access.
      if (opts.voice) voiceActors.add(piActor.id)
      this.sessions.set(opts.panelId, {
        journal, journalSkillRoots,
        panelId: opts.panelId,
        physicalPanelId: opts.askerPanelId,
        attachedChat: !!attached,
        workspaceRoot: opts.workspaceRoot ?? opts.cwd,
        actorId: piActor.id,
        workspaceId: opts.workspaceId,
        runtime,
        cwd,
        client,
        lifecycle,
        steeringDelivery,
        voiceSelection,
        sender: new ChatReceivers(sender),
        unsubscribeEvents,
        disposeExitWatcher,
        disposeFileRecorder: () => fileRecorder.dispose(),
        abortFileRecorder: () => fileRecorder.abort(),
        prepareFileRecorder: () => fileRecorder.prepare(cwd, runtime),
        modelRef: opts.model ?? null,
        ...(opts.voice ? { voice: { ...opts.voice } } : {}),
      })
      log.info(
        '[codingManager] started pi panel=%s model=%s/%s sessionFile=%s',
        opts.panelId,
        opts.model?.provider ?? '(default)',
        opts.model?.model ?? '(default)',
        opts.sessionFile ?? '(none)',
      )
      for (const listener of this.startListeners) {
        try { listener(opts.workspaceRoot ?? opts.cwd, opts.panelId) } catch (error) { log.warn('[codingManager] chat start listener failed: %O', error) }
      }

      try {
        // A ready session must acknowledge the requested model before it can run.
        await checkSessionModel(client, opts.model)
        // REQ-020 c3: a voice chat runs at its own level, set before the first
        // prompt; the global default never applies to it.
        const startingLevel = startingThinkingLevel({ voice: opts.voice, resumed: !!opts.sessionFile, globalDefault: getSetting('agentDefaultThinkingLevel') ?? null })
        if (startingLevel) await client.setThinkingLevel(startingLevel)
        await this.refreshThinkingLevels(this.requireSession(opts.panelId))
        if (opts.actorMetadata?.parentActorId && opts.askerPanelId
          && !opts.askerSaved && !getWindowPanels().some(panel => panel.workspaceId === opts.workspaceId && panel.panelId === opts.askerPanelId)) {
          throw new AgentFailure('workerPanelClosed')
        }
        const ready = await client.getState() as { sessionId?: string; sessionFile?: string; model?: { provider?: string; id?: string } } | null
        if (opts.sessionFile && ready?.sessionFile !== parseLocator(opts.sessionFile).path) throw new AgentFailure('piResumedDifferent')
        if (!opts.model && ready?.model?.provider && ready.model.id) {
          const model = { provider: ready.model.provider, model: ready.model.id }
          this.requireSession(opts.panelId).modelRef = model
          if (!sender.isDestroyed()) sender.send(CODING_EVENT, { panelId: opts.panelId, event: { type: 'cate_model_changed', model } })
        }
        if (ready?.sessionFile) {
          const sessionFile = formatLocator({ runtimeId: runtime.id, path: ready.sessionFile })
          if (attached) await replaceAttachedChatHistory(opts.workspaceId, opts.panelId, sessionFile)
          actorStore.updateMetadata(piActor.id, { chatSessionFile: sessionFile })
          const root = parseLocator(workspace.rootPath).path
          const chat = opts.voice?.chatId ?? opts.panelId.replace(/^cate-direct:/, '')
          const workspaceRoot = workspace.rootPath
          provenance = new ProvenanceRecorder({
            root, cwd, chat, transcript: sessionFile, agent: piActor.id,
            model: ready.model?.id ?? opts.model?.model ?? 'unknown',
            tail: enough => readSessionTail((offset, length) => runtime.file.readRange(ready.sessionFile!, offset, length), enough, 64 * 1024),
            privateChat: async () => {
              const chats = await loadChats(workspaceRoot, false)
              const current = chats.find(row => row.id === chat)
              return !!current && chatFamily(opts.workspaceId, chats).lineage(current).some(row => row.private === true)
            },
            append: async record => { await runtime.file.provenance!(root, { append: record }) },
            report: event => {
              if (event.kind === 'provenance.record.fail') log.warn('[provenance] %s failed (%s)', event.tool, (event.error as NodeJS.ErrnoException)?.code ?? 'write-failed')
              if (optimizationCaptureActive() && ready.sessionId) {
                recordJournalEvent({ ws: opts.workspaceId, actor: piActor.id, ...readEvent(event, ready.sessionId) })
              }
            },
          })
          if (ready.sessionId) journal.start({
            sessionId: ready.sessionId, transcript: sessionFile,
            model: ready.model?.id ?? opts.model?.model ?? 'unknown',
            role: piActor.parentActorId ? 'worker' : attached ? 'attached'
              : opts.panelId.startsWith('cate-direct:') && !opts.askerPanelId ? 'composer' : 'main',
            title: attached?.title ?? getWindowPanels().find(panel => panel.workspaceId === opts.workspaceId &&
              panel.panelId === (opts.askerPanelId ?? opts.panelId))?.title ??
              (piActor.naming?.source === 'default' ? t('context:defaults.chatTitle') : piActor.displayName),
            goal: piActor.goal ?? opts.goal ?? '', guidanceHash: '',
            ...(piActor.parentActorId && {
              name: piActor.displayName,
              parentSpan: this.sessionJournal(piActor.parentActorId)?.toolSpan(opts.journalParentCall, 'spawn_agent')
            })
          })
          if (opts.sessionFile) void hydrateAgentSkills(piActor.id, sessionFile, access)
        }
        void refreshSkillCommands()
        starting = false
        client.configureSleep({
          delayMs: () => sleepDelayMs(getSetting('agentSleepMinutes'), process.env.CATE_AGENT_SLEEP_MS),
          eligible: () => {
            const session = this.sessions.get(opts.panelId)
            return sleepSupported && !!session && !session.sleepBlocked && !session.historyChange && canSleepChat({
              worker: !!piActor.parentActorId && !retainedWorkerContinuation,
              voice: !!opts.voice,
              background: [...this.extSessions.values()].some(ext => ext.panelId === opts.panelId),
              state: lifecycle.lifecycle.state, dialogs: lifecycle.lifecycle.openDialogs,
              pendingQuestion: !!this.interruptStore?.listAllPending().some(record => record.actor.id === piActor.id && record.workspaceId === opts.workspaceId),
              queued: this.queuedStarts.has(opts.panelId) || !!session.skillsReloading,
              disposing: !!session.disposing,
            })
          },
          checkpointEligible: () => sleepConfigurationSupported(cwd, hostCodingDir(runtime.id, cwd), sleepAlsoAllowed),
          wakeFailed: error => {
            if (error && typeof error === 'object') this.presentedWakeErrors.add(error)
            this.sendErrorEvent(this.sessions.get(opts.panelId)?.sender ?? sender, opts.panelId, agentFailure(agentErrorCode(error instanceof Error ? error : String(error), 'startFailedResend')))
          },
        })
        if (attached) this.notifyLifecycle()
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        const diagnostic = `${detail}\n${client.getStderr()}`
        const unavailable = !!opts.model && (failureOf(err)?.code === 'modelGone' || isUnknownModelError(diagnostic))
        const failure = unavailable ? modelUnavailable(opts.model!) : err
        this.sendErrorEvent(sender, opts.panelId, failureOf(failure) ?? detail, unavailable)
        await this.disposeInternal(opts.panelId)
        throw failure instanceof Error ? failure : new Error(detail)
      }
    })
  }

  // ---------------------------------------------------------------------------
  // Prompting / steering
  // ---------------------------------------------------------------------------

  async prompt(panelId: string, text: string, images?: CodingImageAttachment[], voiceContext?: unknown): Promise<void> {
    const session = this.requireSession(panelId)
    // The chosen model was refused: nothing is sent to any model, from any screen (REQ-005 AC1).
    // A refusal for a key or sign-in that is now here is asked again first (AC2): the chat then
    // sends on the chosen model, or the new refusal is reported as the switch's.
    const refused = session.refusedModel
    if (refused?.failure.code === 'authFailed' && !await this.missingCredential(refused.model)) {
      await this.setModel(panelId, refused.model, true)
    } else if (refused) {
      this.sendErrorEvent(session.sender, panelId, refused.failure.info, true)
      throw refused.failure
    }
    this.requireUnchangedHistory(session)
    this.requireOpenAttachment(session)
    if (isSkillsReloadPrompt(text)) session.sleepBlocked = true
    this.publishWorkerEvent({ type: 'input', actorId: session.actorId, panelId, workspaceId: session.workspaceId, text })
    if (session.lifecycle.lifecycle.openDialogs) throw new Error(englishT('agent:codingSession.answerQuestionFirst'))
    if (session.voice) {
      session.voice.lastUserMessage = text
      // A live test run counts each voice turn, and refuses one past the budget.
      recordLiveRequest('brain', 'turn')
    }
    return this.dispatchNewWork(session, async () => {
    if (session.runtime.id !== 'local') await refreshWorkspaceAbout(session.workspaceId).catch(() => {})
    await this.reloadSkillsWhenIdle(panelId)
    session.prepareFileRecorder?.()
    agentActivity.event(session.actorId, { type: 'agent_start' }, session.cwd)
    session.lifecycle.dispatch({ type: 'prompt-sent' })
    try {
      const deliver = () => session.client.prompt(text, toImageContent(images))
      await (session.voiceSelection ? session.voiceSelection.send(text, voiceContext, deliver) : deliver())
      if (session.attachedChat) await markQuickPrompt(session.workspaceId, panelId)
      void this.recordImagePaths(session, text, images)
      if (!session.namingConsidered && !session.disposing && this.sessions.get(panelId) === session) {
        session.namingConsidered = true
        if (session.modelRef) session.namingTask = startAutomaticNaming({
          actorId: session.actorId, runtime: session.runtime, cwd: session.cwd,
          agentDir: hostCodingDir(session.runtime.id, session.cwd), model: session.modelRef, message: text,
        })
        else if (actorStore.getActor(session.actorId)?.naming?.status === 'ready') {
          actorStore.beginAutoName(session.actorId)
          actorStore.finishAutoName(session.actorId)
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[codingManager] prompt failed for %s: %s', panelId, message)
      const failure = failureOf(err)
      session.voiceSelection?.clear()
      session.lifecycle.dispatch({ type: 'process-exited', message, failure })
      agentActivity.settled(session.actorId, 'failed', '', message, failure?.code)
      if (!err || typeof err !== 'object' || !this.presentedWakeErrors.has(err)) this.sendErrorEvent(session.sender, panelId, failure ?? message)
      throw err
    }
    })
  }

  private timelineDelivered(session: AgentSession): void {
    if (session.voice || session.attachedChat || !session.panelId.startsWith('cate-direct:') || !getSetting('agentTimeline')) return
    const root = getWorkspaceInfo(session.workspaceId)?.rootPath
    const id = session.panelId.slice('cate-direct:'.length)
    const sessionFile = actorStore.getActor(session.actorId)?.chatSessionFile
    if (!root || !sessionFile) return
    const generation = session.historyGeneration
    void scheduleTimeline(root,id,{
      sessionFile,
      active: async () => {
        if (!getSetting('agentTimeline') || session.historyChange || generation !== session.historyGeneration) return false
        const chat = (await loadChats(root,false)).find(c => c.id === id)
        return !!chat?.timeline && !chat.archivedAt && !chat.workerManaged && !chat.quick && !chat.voice
      },
      ask: async prompt => {
        const model = getSetting('agentTimelineModel') ?? getSetting('agentDefaultModel') ?? session.modelRef
        if (!model) throw new AgentFailure('modelUnavailable')
        return askTimeline({ actorId:session.actorId, runtime:session.runtime, cwd:session.cwd,
          agentDir:hostCodingDir(session.runtime.id,session.cwd), model },prompt)
      },
    }).catch(() => log.warn('[timeline] storage'))
  }

  private sessionSteering(session: AgentSession): SteeringDelivery {
    return session.steeringDelivery ??= new SteeringDelivery(event => {
      if (!session.sender.isDestroyed()) session.sender.send(CODING_EVENT, { panelId: session.panelId, event })
    })
  }

  async steer(panelId: string, text: string, images?: CodingImageAttachment[], messageId?: string, voiceContext?: unknown): Promise<void> {
    const session = this.requireSession(panelId)
    this.requireUnchangedHistory(session)
    this.requireOpenAttachment(session)
    if (session.lifecycle.lifecycle.openDialogs) throw new Error(englishT('agent:codingSession.answerQuestionFirst'))
    // Queue steering at Pi before releasing agent_wait. Releasing the wait
    // first lets Pi finish its turn before it sees this human message.
    if (session.voice) session.voice.lastUserMessage = text
    await this.sessionSteering(session).enqueue(() => {
      const deliver = () => session.client.steer(text, toImageContent(images))
      const steering = session.voiceSelection ? session.voiceSelection.send(text, voiceContext, deliver) : deliver()
      this.publishWorkerEvent({ type: 'input', actorId: session.actorId, panelId, workspaceId: session.workspaceId, text })
      void steering.then(() => this.recordImagePaths(session, text, images), () => undefined)
      return steering
    }, messageId)
  }

  getLifecycle(panelId: string): CateAgentLifecycle | undefined {
    return this.sessions.get(panelId)?.lifecycle.lifecycle
  }

  isAttachedChatBusy(panelId: string): boolean {
    const session = this.sessions.get(panelId)
    return !!session && (!!session.historyChange || !!session.attachedPendingWork || isRunning(session.lifecycle.lifecycle.state))
  }

  private requireUnchangedHistory(session: AgentSession): void {
    if (session.historyChange) throw new Error(t('agent:chat.history.busy'))
  }

  private requireOpenAttachment(session: AgentSession): void {
    if (session.attachedChat && !attachedChatForSession(session.workspaceId, session.panelId)) {
      throw new Error(t('canvas:attachedChat.workspaceUnavailable'))
    }
  }

  // ---------------------------------------------------------------------------
  // Voice conversations (Voice Interface REQ-031, REQ-032)
  // ---------------------------------------------------------------------------

  /** Voice conversations that are working right now, for the quit marker. */
  workingVoiceChats(): WorkingVoiceChat[] {
    return [...this.sessions.values()].flatMap((session) => {
      const state = session.lifecycle.lifecycle.state
      if (!session.voice || (state !== 'working' && state !== 'waiting')) return []
      return [{ rootPath: session.voice.rootPath, chatId: session.voice.chatId, lastUserMessage: session.voice.lastUserMessage ?? '' }]
    })
  }

  /** REQ-031 c2: record every working voice conversation before the app exits.
   *  The working set is read now, before any session is disposed; the write
   *  goes through the chats write queue and the quit awaits it (GAP-036). */
  markVoiceInterruptedAtQuit(): Promise<void> {
    try {
      return markInterruptedAtQuit(this.workingVoiceChats(), markChatsAtQuit)
        .catch(error => log.warn('[voice] quit marker failed: %O', error))
    } catch (error) { log.warn('[voice] quit marker failed: %O', error); return Promise.resolve() }
  }

  isVoicePanel(panelId: string): boolean { return !!this.sessions.get(panelId)?.voice }

  hasVoiceSession(chatId: string): boolean {
    return [...this.sessions.values()].some(session => session.voice?.chatId === chatId)
  }

  private readonly summaries = new VoiceSummaries({
    run: (request) => {
      const session = [...this.sessions.values()].find(candidate => candidate.voice?.chatId === request.chatId)
      if (!session) throw new Error(englishT('agent:codingSession.voiceClosed'))
      return installVoiceExtension(session.runtime, session.cwd).then(entry => runSummaryOneShot(session.runtime, { cwd: session.cwd, request,
        env: { PI_CODING_AGENT_DIR: hostCodingDir(session.runtime.id, session.cwd), ...liveReplyCap() },
        extraArgs: ['--extension', voiceCapExtension(entry)] }))
    },
    store: (chatId, summary) => {
      const session = [...this.sessions.values()].find(candidate => candidate.voice?.chatId === chatId)
      if (session && !session.sender.isDestroyed()) session.sender.send(CODING_EVENT, { panelId: session.panelId, event: { type: 'cate_voice_summary', summary } })
    },
    warn: message => log.warn(message),
  })

  /** REQ-032: ask for the one-line summary; never awaited by the turn. */
  private summarize(panelId: string): void {
    const session = this.sessions.get(panelId)
    if (!session?.voice || !session.modelRef) return
    const { voice, modelRef } = session
    const { thinkingLevel } = voice
    const generation = session.historyGeneration
    void session.client.getMessages().then((messages) => {
      if (session.historyGeneration !== generation) return
      this.summaries.schedule({ chatId: voice.chatId, model: modelRef, thinkingLevel, digest: summaryDigest(messages) })
    }).catch(error => log.warn('[voice] summary not requested: %O', error))
  }

  /** `close`: the stop closes the chat, so a waiting ask is recorded as closed, not skipped. */
  async stop(panelId: string, cause?: 'close'): Promise<CodingStopResult> {
    this.cancelQueuedWork(panelId)
    const session = this.sessions.get(panelId)
    if (session && cause) session.stopCause = cause
    if (session) this.requireUnchangedHistory(session)
    if (session && !session.client.isStarted() && !session.client.isSleeping?.()) session.steeringDelivery?.fail()
    if (session?.attachedChat) session.attachedPendingWork = (session.attachedPendingWork ?? 0) + 1
    try {
      const stop = () => session?.client.isStarted()
        ? this.sessionSteering(session).stop(() => session.lifecycle.stop())
        : Promise.resolve({ steering: [], followUp: [] })
      const result = await (session?.voiceSelection ? session.voiceSelection.stop(stop) : stop())
      await session?.abortFileRecorder?.()
      return result
    } finally {
      if (session?.attachedPendingWork) session.attachedPendingWork--
      if (session) delete session.stopCause
    }
  }

  async dispose(
    panelId: string,
    options?: { stopCodingAgents?: boolean; workspaceId?: string; cause?: SessionDisposalCause; ending?: AgentEnding },
    cleanupSender?: WebContents,
  ): Promise<void> {
    return this.locks.run(panelId, () => this.disposeInternal(panelId, options, cleanupSender))
  }

  /** Finish live sessions while their runtimes are still available. */
  async disposeAllForQuit(timeoutMs: number): Promise<'complete' | 'timeout'> {
    this.quitting = true
    const cleanup = Promise.allSettled([...this.sessions.keys()].map(panelId => this.dispose(panelId, { cause: 'app-quit' })))
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
    })
    const result = await Promise.race([cleanup.then(results => {
      for (const result of results) {
        if (result.status === 'rejected') log.warn('[codingManager] quit session cleanup failed: %O', result.reason)
      }
      return 'complete' as const
    }), timeout])
    if (timer) clearTimeout(timer)
    if (result === 'timeout') this.quitCleanupTimedOut = true
    return result
  }

  isExpectedQuitCancellation(error: unknown): boolean {
    return this.quitCleanupTimedOut && isRuntimeDisposed(error)
  }

  /** Closing a managed physical host ends its worker, without ending manual sidebar chats. */
  async disposeWorkersForHost(workspaceId: string, physicalPanelId: string): Promise<void> {
    const workers = [...this.sessions.values()].filter(session => session.workspaceId === workspaceId
      && session.physicalPanelId === physicalPanelId && actorStore.getActor(session.actorId)?.parentActorId)
    await Promise.all(workers.map(session => this.dispose(session.panelId, { cause: 'view-closed' })))
  }

  /** Stop a pi actor while retaining its renderer panel and transcript. */
  async terminateActor(actorId: string, ending: AgentEnding = { cause: 'terminated' }): Promise<boolean> {
    const match = [...this.sessions.values()].find((session) =>
      cateAgentEndpointKey(session.workspaceId, session.panelId) === actorId,
    )
    if (!match) return false
    const ended = agentFailure('processEnded')
    match.lifecycle.dispatch({ type: 'process-exited', message: englishText(ended.messageRef), failure: ended })
    this.sendErrorEvent(match.sender, match.panelId, ended)
    await this.locks.run(match.panelId, () => this.disposeInternal(match.panelId, { ending }))
    return true
  }

  // ---------------------------------------------------------------------------
  // Extension agent sessions (cate.agent.open / send / dispose, and run sugar)
  //
  // An enabled extension drives a real pi session the same way a panel does:
  // Cate holds the live client in `sessions` and forwards its events to the
  // active window; pi owns ALL conversation state on its session jsonl. The
  // handle returned to the extension IS that jsonl path, so a conversation can
  // be resumed later with nothing persisted on Cate's side. Turn-based: each
  // `send` runs one turn and returns the final assistant message. One live
  // session per extension, one in-flight turn per session — the anti-runaway cap.
  // ---------------------------------------------------------------------------

  /** Open (or resume) a persistent agent session for an extension. Returns the
   *  handle (pi's session file) to pass to `sendForExtension`. */
  async openForExtension(opts: {
    workspaceId: string
    locator: string
    extensionId: string
    sender: WebContents
    resume?: string
  }): Promise<{ sessionId: string }> {
    for (const s of this.extSessions.values()) {
      // One live session per extension — the anti-runaway cap. Checked first, so
      // an extension re-opening its OWN live handle sees 'agent-busy', not the
      // ownership error below.
      if (s.extensionId === opts.extensionId) throw new Error('agent-busy')
      // The workspace's .cooperate/agent dir is shared across its extensions, so a
      // `resume` handle can name a session live under a DIFFERENT extension.
      // Refuse it — overwriting the routing entry would strand that extension's
      // pi child (leak) and fork both onto one jsonl.
      if (opts.resume && s.handle === opts.resume) {
        throw new Error('session-owned-by-another-extension')
      }
    }
    const panelId = `ext-${opts.extensionId}-${++this.extRunSeq}`
    const model = await this.resolveDefaultModel()
    await this.create(
      {
        panelId,
        workspaceId: opts.workspaceId,
        cwd: opts.locator,
        model: model ?? undefined,
        sessionFile: opts.resume,
        actorMetadata: { startedBy: { kind: 'extension' } },
      },
      opts.sender,
    )
    const session = this.sessions.get(panelId)
    if (!session) throw new Error('agent-failed')
    // The handle is pi's session file: known up-front on resume, else read back
    // from pi (it assigns one for a fresh session). Fall back to the panelId so
    // the session is still routable this run even if the path can't be read.
    let handle = opts.resume ?? ''
    if (!handle) {
      try {
        const state = (await session.client.getState()) as { sessionFile?: string } | null
        handle = state?.sessionFile ?? ''
      } catch { /* fall through */ }
    }
    if (!handle) handle = panelId
    this.extSessions.set(handle, { handle, panelId, extensionId: opts.extensionId, busy: false })
    log.info('[codingManager] ext session open ext=%s handle=%s', opts.extensionId, handle)
    return { sessionId: handle }
  }

  /** Run one turn on an open extension session and return the final assistant
   *  message. The session must belong to `extensionId`. */
  async sendForExtension(opts: {
    extensionId: string
    sessionId: string
    text: string
  }): Promise<CodingTurnResult> {
    const ext = this.extSessions.get(opts.sessionId)
    if (!ext || ext.extensionId !== opts.extensionId) throw new Error('no-session')
    if (ext.busy) throw new Error('agent-busy')
    const session = this.sessions.get(ext.panelId)
    if (!session) { this.extSessions.delete(opts.sessionId); throw new Error('no-session') }
    ext.busy = true
    try {
      const result = await this.runTurn(session, opts.text)
      log.info('[codingManager] ext session turn ext=%s chars=%d', opts.extensionId, result.text.length)
      return result
    } finally {
      ext.busy = false
    }
  }

  /** Tear down an open extension session's live client. pi's jsonl stays on disk,
   *  so the same handle can be re-opened later via `resume`. */
  async disposeForExtension(opts: { extensionId: string; sessionId: string }): Promise<void> {
    const ext = this.extSessions.get(opts.sessionId)
    if (!ext || ext.extensionId !== opts.extensionId) return
    this.extSessions.delete(opts.sessionId)
    await this.dispose(ext.panelId)
  }

  /** Abort the in-flight turn of this extension's session (best effort). */
  async cancelForExtension(extensionId: string): Promise<void> {
    for (const ext of this.extSessions.values()) {
      if (ext.extensionId === extensionId) await this.stop(ext.panelId)
    }
  }

  /** Extensions resolve only at agent_settled, with the run's last assistant message. */
  private runTurn(session: AgentSession, text: string): Promise<CodingTurnResult> {
    return runAgentTurn(session.client, session.lifecycle, text)
  }

  /** The user's configured default agent model, or the first available one;
   *  null when no provider is connected (pi then falls back to its own default). */
  private async resolveDefaultModel(): Promise<CateAgentModelRef | null> {
    const pref = getSetting('agentDefaultModel')
    try {
      const models = await this.authManager.listAvailableModels()
      return resolveEffectiveAgentModel(
        undefined,
        pref,
        models.map((model) => ({ provider: model.provider, model: model.id })),
      )
    } catch { /* fall through to null */ }
    return null
  }

  private async disposeInternal(
    panelId: string,
    options?: { stopCodingAgents?: boolean; workspaceId?: string; cause?: SessionDisposalCause; ending?: AgentEnding },
    _cleanupSender?: WebContents,
  ): Promise<void> {
    const session = this.sessions.get(panelId)
    const actor = session && actorStore.getActor(session.actorId)
    const activeWork = session && !actor?.endedAt && (isRunning(session.lifecycle?.lifecycle?.state) || !!actor?.parentActorId)
    const ending = this.quitting ? null : options?.ending ?? (options?.cause === 'view-closed' && activeWork ? { cause: 'window-closed' as const } : null)
    if (session) toolAllowances.end(session.actorId)
    session?.voiceSelection?.clear()
    if (session) { session.disposing = true; session.disposalEnding = ending; session.namingTask?.cancel() }
    const workspaceId = session?.workspaceId ?? options?.workspaceId
    if (options?.stopCodingAgents && workspaceId) {
      try {
        const { stopCodingAgentsForMission } = await import('../../main/extensions/extensionHostHandlers')
        await stopCodingAgentsForMission(workspaceId, panelId)
      } catch (err) {
        log.warn('[codingManager] failed to stop mission workers for %s: %O', panelId, err)
      }
    }
    if (!session) return
    this.cancelQueuedWork(panelId)
    session.steeringDelivery?.fail()
    try {
      if (!session.sender.isDestroyed()) session.sender.send(CODING_EVENT, { panelId, event: { type: 'cate_session_ended' } })
    } catch { /* A closed renderer must not prevent session cleanup. */ }
    for (const record of this.interruptStore?.listAllPending() ?? []) {
      if (record.workspaceId === session.workspaceId && record.actor.id === session.actorId && (record.dialogId || record.source === 'external-tool')) this.interruptStore!.resolve(record.id, 'cancel', { cancelledBy: 'asker-exit' })
    }
    try {
      const stats = await import('../../main/agents/statsRuntime')
      if (ending) await stats.finalStats(session.actorId, ending, actor?.outcome ? undefined : 'stopped', this)
      else await stats.persistActorStats(session.actorId, this)
    } catch (error) {
      if (!this.isExpectedQuitCancellation(error)) log.warn('[stats] final before disposal: %O', error)
    }
    session.lifecycle?.dispose()
    await session.disposeFileRecorder?.()
    try { session.unsubscribeEvents() } catch { /* noop */ }
    try { session.disposeExitWatcher() } catch { /* noop */ }
    // Reject any in-flight requests so their promises don't hang once pi is gone.
    try { session.client.rejectAllPending('Pi session disposed') } catch { /* noop */ }
    try { await session.client.stop() } catch { /* noop */ }
    session.journal?.end(ending?.cause ?? 'closed')
    this.activeToolSnapshots.delete(session.actorId)
    extensionChangeNotes.forget(session.actorId)
    this.sessions.delete(panelId)
    this.notifyLifecycle()
    voiceActors.delete(session.actorId)
    this.publishWorkerEvent({ type: 'exited', actorId: session.actorId, panelId, workspaceId: session.workspaceId, classification: 'aborted', ending })
    workspaceCateApi.disposeCateAgentEndpoint(session.workspaceId, panelId)
    actorStore.endSession(cateAgentEndpointKey(session.workspaceId, panelId))
    // Drop any extension handle that routed to this session (e.g. the owning
    // window went away) so a stale handle can't outlive its client.
    for (const [handle, ext] of this.extSessions) {
      if (ext.panelId === panelId) this.extSessions.delete(handle)
    }
    log.info('[codingManager] disposed session panel=%s', panelId)
  }

  // ---------------------------------------------------------------------------
  // Model / thinking
  // ---------------------------------------------------------------------------

  async listModels(panelId?: string): Promise<CodingModelDescriptor[]> {
    const session = panelId ? this.sessions.get(panelId) : undefined
    const catalog = await this.authManager.listAvailableModels()
    if (!session || (!session.client.isStarted() && !session.client.isSleeping?.())) return catalog
    const live = describeModels(await session.client.getAvailableModels())
    return live.map(model => {
      const connection = catalog.find(item => item.provider === model.provider && item.id === model.id)
      return { ...model, method: connection?.method, endpointName: connection?.endpointName }
    })
  }

  private async refreshThinkingLevels(session: AgentSession): Promise<void> {
    const levels = knownThinkingLevels(await session.client.getAvailableThinkingLevels(), message => log.info(message))
    if (!session.sender.isDestroyed()) {
      session.sender.send(CODING_EVENT, { panelId: session.panelId, event: { type: 'cate_thinking_levels', levels } })
    }
  }

  /** `forSend`: asked by a send (`prompt`), so a refusal is that send's failure, with its row. */
  async setModel(panelId: string, modelRef: CateAgentModelRef, forSend = false): Promise<void> {
    const session = this.requireSession(panelId)
    try {
      await session.client.setModel(modelRef.provider, modelRef.model)
      session.modelRef = modelRef
      session.journal?.modelChanged(modelRef.model)
      if (session.voice) session.voice.thinkingLevel = null
      log.info('[codingManager] panel=%s model -> %s/%s', panelId, modelRef.provider, modelRef.model)
      // Every receiver of the chat, the server's windows and screens alike (Always-On
      // Server Fixes REQ-002 AC4): their pickers show the chat's model.
      if (!session.sender.isDestroyed()) session.sender.send(CODING_EVENT, { panelId, event: { type: 'cate_model_changed', model: modelRef } })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[codingManager] setModel failed for %s: %s', panelId, message)
      session.modelRef = null
      // The agent lists only the models it has a key or sign-in for, so a missing key reads as
      // "not found": the chat's row then asks for the key (REQ-005 AC1, AC3), not another model.
      const failure = await this.missingCredential(modelRef) ? new AgentFailure('authFailed') : modelUnavailable(modelRef)
      session.refusedModel = { model: modelRef, failure }
      // A switch the chat made by itself is no failed turn: the screens hold the composer and say
      // why, with no row in the thread (DGAP-003 option A, Matt's ruling, 2026-12-11). An older screen ignores the flag.
      this.sendErrorEvent(session.sender, panelId, failure.info, true, !forSend)
      throw failure
    }
    session.refusedModel = undefined
    await this.refreshThinkingLevels(session)
  }

  /** Whether `model` needs a key or sign-in that this app doesn't have (a model server's own
   *  key lives in its entry, so one is never "missing" here). */
  private async missingCredential(model: CateAgentModelRef): Promise<boolean> {
    if (model.method !== 'api_key' && model.method !== 'oauth') return false
    try { return (await this.authManager.connectionType?.(model.provider)) === undefined } catch { return false }
  }

  async setThinkingLevel(panelId: string, level: CodingThinkingLevel): Promise<void> {
    const session = this.requireSession(panelId)
    await session.client.setThinkingLevel(level)
    session.journal?.thinkingChanged(level)
    if (session.voice) session.voice.thinkingLevel = level
  }


  // ---------------------------------------------------------------------------
  // Compaction / retry
  // ---------------------------------------------------------------------------

  async compact(panelId: string, customInstructions?: string): Promise<unknown> {
    const session = this.requireSession(panelId)
    this.requireUnchangedHistory(session)
    return session.client.compact(customInstructions)
  }

  async setAutoCompaction(panelId: string, enabled: boolean): Promise<void> {
    const session = this.requireSession(panelId)
    await session.client.setAutoCompaction(enabled)
  }

  async abortRetry(panelId: string): Promise<void> {
    const session = this.requireSession(panelId)
    await session.client.abortRetry()
  }

  // ---------------------------------------------------------------------------
  // Session / fork / clone
  // ---------------------------------------------------------------------------

  private sessionJournal(actorId: string) {
    return [...this.sessions.values()].find(candidate => candidate.actorId === actorId)?.journal
  }

  journalBashContext(actorId: string, toolCall: string) {
    return this.sessionJournal(actorId)?.runningBash(toolCall)
  }

  recordActorName(actorId: string, title: string, by: 'agent' | 'person' | 'auto') {
    this.sessionJournal(actorId)?.describe({ title, by })
  }

  async getState(panelId: string): Promise<CodingRpcState | null> {
    const session = this.sessions.get(panelId)
    if (!session || session.historyChange) return null
    try {
      const generation = session.historyGeneration
      const state = await session.client.getState()
      return (session.historyChange || session.historyGeneration !== generation ? null : state) as CodingRpcState | null
    } catch (err) {
      log.warn('[codingManager] getState failed for %s: %O', panelId, err)
      return null
    }
  }

  /** The messages of a chat running here whose session file is `sessionFile`
   *  (Pi has not written it yet), or null when none is. Matched by the file's
   *  name, which Pi makes unique: a joined screen names the folder its own way. */
  async runningMessages(sessionFile: string): Promise<unknown[] | null> {
    const name = path.basename(parseLocator(sessionFile).path)
    if (!name) return null
    for (const session of this.sessions.values()) {
      if (!session.client.isStarted()) continue
      try {
        const state = await session.client.getState() as { sessionFile?: string } | null
        if (state?.sessionFile && path.basename(state.sessionFile) === name) return await session.client.getMessages()
      } catch (err) {
        log.warn('[codingManager] could not read a running chat for %s: %O', name, err)
      }
    }
    return null
  }

  async getMessages(panelId: string): Promise<unknown> {
    const session = this.sessions.get(panelId)
    return session && (session.client.isStarted() || session.client.isSleeping?.()) ? session.client.getMessages() : []
  }

  async getSessionStats(panelId: string): Promise<CodingSessionStats | null> {
    const session = this.sessions.get(panelId)
    if (!session) return null
    try {
      return (await session.client.getSessionStats()) as unknown as CodingSessionStats
    } catch (err) {
      log.warn('[codingManager] getSessionStats failed for %s: %O', panelId, err)
      return null
    }
  }

  async truncateHistory(panelId: string, entryId: string, revision: string, sender: ChatReceiver) {
    return this.locks.run(panelId, async () => {
      const session = this.requireSession(panelId)
      const prefix = 'cate-direct:'
      const root = getWorkspaceInfo(session.workspaceId)?.rootPath
      if (!root || !panelId.startsWith(prefix) || !receiversOf(session).includes(sender.screen ? sender : sender.id) || session.disposing) {
        throw new Error(t('agent:chat.history.changed'))
      }
      this.requireOpenAttachment(session)
      const lifecycle = session.lifecycle.lifecycle
      if (session.historyChange || session.historyWrites || session.submitting || session.attachedPendingWork || this.queuedStarts.has(panelId) ||
        isRunning(lifecycle.state) || lifecycle.openDialogs || session.skillsReloading) throw new Error(t('agent:chat.history.busy'))
      session.historyChange = true
      try {
        const state = await session.client.getState() as CodingRpcState
        if (state.isStreaming || state.isCompacting || state.pendingMessageCount) throw new Error(t('agent:chat.history.busy'))
        if (!state.sessionFile) throw new Error(t('agent:chat.history.changed'))
        // A joined screen asking has no window here (ownerWindowIdOf: none).
        const access = { scopeId: session.workspaceId, ownerWindowId: ownerWindowIdOf(sender) }
        const previous = formatLocator({ runtimeId: session.runtime.id, path: state.sessionFile })
        await discardPreviousHistory(session.runtime, state.sessionFile, access).catch(error => log.warn('[chat history] cleanup failed: %O', error))
        const next = await stageChatHistory(session.runtime, previous, access, revision, entryId)
        try {
          if (session.disposing || this.sessions.get(panelId) !== session) throw new Error(t('agent:chat.history.changed'))
          const switched = await session.client.switchSession(next.path)
          if (switched.cancelled || (await session.client.getState() as CodingRpcState).sessionFile !== next.path || session.disposing) {
            throw new Error(t('agent:chat.history.changed'))
          }
          const replaced = session.attachedChat
            ? await replaceAttachedChatHistory(session.workspaceId, panelId, next.file)
            : await replaceProjectChatHistory(root, panelId.slice(prefix.length), previous, next.file, next.lastMessageAt)
          if (!replaced) throw new Error(t('agent:chat.history.changed'))
        } catch (error) {
          try {
            if ((await session.client.getState() as CodingRpcState).sessionFile !== state.sessionFile) {
              const restored = await session.client.switchSession(state.sessionFile)
              if (restored.cancelled || (await session.client.getState() as CodingRpcState).sessionFile !== state.sessionFile) {
                throw new Error(t('agent:chat.history.changed'))
              }
            }
          } catch (restoreError) {
            log.warn('[chat history] restoring original session failed: %O', restoreError)
            await this.disposeInternal(panelId, { cause: 'process-replacement' })
          } finally { await next.rollback() }
          throw error
        }
        if (actorStore.getActor(session.actorId)) actorStore.updateMetadata(session.actorId, { chatSessionFile: next.file })
        session.historyGeneration = (session.historyGeneration ?? 0) + 1
        if (!session.voice && !session.attachedChat) {
          const kept = next.messages.filter(m => m.type === 'user' && m.text.trim()).length
          await cutTimeline(root,panelId.slice(prefix.length),kept).catch(() => log.warn('[timeline] cut'))
        }
        if (session.voice) {
          session.voice.lastUserMessage = undefined
          this.summaries.forget(session.voice.chatId)
        }
        const result = { sessionFile: next.file, lastMessageAt: next.lastMessageAt, messages: next.messages }
        broadcastToAllExcept(access.ownerWindowId ?? -1, CODING_EVENT, { panelId, event: { type: 'cate_history_cut', root, workspaceId: session.workspaceId, sessionFile: next.file, lastMessageAt: next.lastMessageAt } })
        await discardPreviousHistory(session.runtime, next.path, access).catch(error => log.warn('[chat history] cleanup failed: %O', error))
        return result
      } finally {
        session.historyChange = false
        if (this.sessions.get(panelId) === session) void this.reloadSkillsWhenIdle(panelId)
      }
    })
  }

  async fork(panelId: string, entryId: string): Promise<{ text: string; cancelled: boolean }> {
    const session = this.requireSession(panelId)
    this.requireUnchangedHistory(session)
    return session.client.fork(entryId)
  }

  async getForkMessages(panelId: string, passive = false): Promise<Array<{ entryId: string; text: string }>> {
    const session = this.sessions.get(panelId)
    if (!session) return []
    try {
      return await session.client.getForkMessages(passive)
    } catch (err) {
      log.warn('[codingManager] getForkMessages failed for %s: %O', panelId, err)
      return []
    }
  }


  // ---------------------------------------------------------------------------
  // Commands (skills / prompts / extensions)
  // ---------------------------------------------------------------------------

  async getCommands(panelId: string, passive = false): Promise<CodingSlashCommand[]> {
    const session = this.sessions.get(panelId)
    if (!session) return []
    try {
      const commands = await session.client.getCommands(passive)
      const homeAgent = hostCodingDir(session.runtime.id, session.cwd) + path.sep
      return commands.map((c) => {
        const filePath = (c as { sourceInfo?: { path?: string; scope?: 'user' | 'project' | 'temporary' } }).sourceInfo?.path
        const scope = (c as { sourceInfo?: { scope?: 'user' | 'project' | 'temporary' } }).sourceInfo?.scope
        const editable = !!filePath && filePath.startsWith(homeAgent)
        return {
          name: c.name,
          description: c.description,
          source: c.source,
          path: filePath,
          scope,
          editable,
        }
      })
    } catch (err) {
      log.warn('[codingManager] getCommands failed for %s: %O', panelId, err)
      return []
    }
  }

  // ---------------------------------------------------------------------------
  // Extension UI sub-protocol — reply to dialog requests by writing the raw
  // response JSON back to pi's stdin.
  // ---------------------------------------------------------------------------

  uiResponse(panelId: string, response: CodingExtensionUIResponse, answeredBy?: string): void {
    const session = this.sessions.get(panelId)
    if (!session) return
    const record = this.interruptStore?.listAllPending().find(r => r.dialogId === response.id && r.actor.id === session.actorId && r.workspaceId === session.workspaceId)
    if (!record) return
    let answer = response.answer ?? (response.confirmed !== undefined ? { text: String(response.confirmed) } : undefined)
    let resolution = response.resolution ?? (response.cancelled ? 'cancel' : 'accept')
    if (!answer && response.value !== undefined) {
      if (record.source === 'ask_user') {
        try {
          const parsed = JSON.parse(response.value)
          resolution = parsed.resolution ?? resolution
          answer = { choices: parsed.answers ?? [], ...(Array.isArray(parsed.notes) ? { notes: parsed.notes } : {}), ...(typeof parsed.text === 'string' ? { text: parsed.text } : {}) }
        } catch { resolution = 'cancel' }
      } else answer = { text: response.value }
    }
    if (!['accept', 'decline', 'cancel'].includes(resolution) || !record.affordances[resolution]) return
    this.interruptStore!.resolve(record.id, resolution, { answer, answeredBy })
  }

  /** A window closed: its chats stop sending to it. A chat no other window or
   *  joined screen shows ends, unless the app outlives its windows (it serves a
   *  joined screen, or Quit and Keep Server Running: Always-On Server INV-02,
   *  REQ-006 AC1); then it carries on until a window or screen opens it again. */
  disposeForWebContents(wcId: number): void {
    for (const [panelId, session] of this.sessions) {
      const receivers = receiversOf(session)
      if (!receivers.includes(wcId)) continue
      receivers.drop(wcId)
      if (session.attachedChat || !receivers.isDestroyed() || keepAppWithoutWindows()) continue
      void this.dispose(panelId)
    }
  }

  async adoptAttachedChat(panelId: string, sender: WebContents): Promise<string | undefined> {
    return this.locks.run(panelId, async () => {
      const session = this.sessions.get(panelId)
      if (!session?.attachedChat) return
      session.sender = new ChatReceivers(sender)
      if (!sender.isDestroyed()) sender.send(CODING_EVENT, { panelId, event: {
        type: 'cate_agent_state', ...session.lifecycle.lifecycle,
      } })
      const state = await this.getState(panelId)
      if (state?.sessionFile) return formatLocator({ runtimeId: session.runtime.id, path: state.sessionFile })
    })
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private requireSession(panelId: string): AgentSession {
    const session = this.sessions.get(panelId)
    if (!session) throw new AgentFailure('noSession')
    return session
  }

  /** A coded failure crosses as its code and resource beside the English
   *  message; any other failure crosses as the text it came with. */
  private sendErrorEvent(sender: ChatReceiver, panelId: string, failure: AgentFailureInfo | string, modelUnavailable = false, switchRefused = false): void {
    try {
      if (sender.isDestroyed()) return
      const envelope: CodingEventEnvelope = {
        panelId,
        event: {
          type: 'error',
          ...(typeof failure === 'string' ? { message: failure } : { message: englishText(failure.messageRef), code: failure.code, messageRef: failure.messageRef }),
          ...(modelUnavailable ? { modelUnavailable: true } : {}),
          ...(switchRefused ? { switchRefused: true } : {}),
        },
      }
      sender.send(CODING_EVENT, envelope)
    } catch { /* noop */ }
  }
}

// Single shared instance — one pi agent manager per app (main process).
export const codingManager = new CodingManager(authManager)
actorStore.onNameChanged?.((actorId, title, by) => codingManager.recordActorName(actorId, title, by))

setWorkingLifecycleReader(panelId => codingManager.getLifecycle(panelId))
