import { englishT } from '../../shared/i18n'
import { getWorkspaceInfo } from '../../main/workspaceManager'
import { windowFromEvent } from '../../main/windowRegistry'
import { parseLocator } from '../../shared/runtimeLocator'
import { sessionFileOnRuntime } from './sessionLocator'
import { humanWindowSessionKey } from '../../main/interrupts/ipcInterrupts'
// =============================================================================
// IPC handlers for AGENT_* channels — thin wrappers around CodingManager.
// =============================================================================

import { CODING_CUSTOM_MODELS_LIST_REMOTE } from '../../shared/ipc-channels'
import { listRemoteModels } from '../../main/remoteModels'
import { adoptFirstSpeechService } from '../../main/serviceChoice'
import { refreshSpeechModels } from '../../main/voice/speechModelRefresh'
import { sameOpenAIAddress } from '../../shared/openAIAddress'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  AGENT_STARTING_POINTS_GET, AGENT_STARTING_POINT_QUOTE,
  CODING_CREATE,
  CODING_PROMPT,
  CODING_STOP,
  CODING_DISPOSE,
  CODING_SET_HOST_PANEL,
  CODING_SET_MODEL,
  CODING_GET_COMMANDS,
  CODING_STEER,
  CODING_SET_THINKING_LEVEL,
  CODING_COMPACT,
  CODING_SET_AUTO_COMPACTION,
  CODING_ABORT_RETRY,
  CODING_GET_SESSION_STATS,
  CODING_GET_STATE,
  CODING_FORK,
  CODING_TRUNCATE_HISTORY,
  CODING_GET_FORK_MESSAGES,
  CODING_LIST_MODELS,
  CODING_UI_RESPONSE,
  CODING_VOICE_EVENT,
  CODING_LIST_SESSIONS,
  CODING_LOAD_SESSION_MESSAGES,
  CODING_SESSION_VERSION,
  CODING_DELETE_SESSION,
  CODING_CUSTOM_MODELS_GET,
  CODING_CUSTOM_MODELS_SAVE,
  CODING_CUSTOM_MODELS_DELETE,
} from '../../shared/ipc-channels'
import { deleteSession, listSessions, readSessionTranscript } from './sessionFiles'
import { readRecentSessionMessages, sessionRange, sessionVersion } from './sessionTail'
import {
  deleteCustomOpenAIProvider,
  readCustomOpenAIProviders,
  saveCustomOpenAIProvider,
} from './customModels'
import log from '../../main/logger'
import { AgentFailure } from '../../shared/agentErrorMessage'
import { refOf, tagErrors } from '../../shared/i18n/messageError'
import { sendEvent } from '../../main/analytics'
import type {
  CodingCreateOptions,
  CodingExtensionUIResponse,
  CodingImageAttachment,
  CateAgentModelRef,
  CodingThinkingLevel,
  CustomOpenAIProvider,
} from '../../shared/types'
import type { AuthManager } from './authManager'
import type { ChatEvent } from '../../shared/chatEvents'
import type { CodingManager } from './codingManager'
import { grantExternalAttachments } from './externalAttachments'
import { callServer, forgetRelayedChat, joinedServeFor, relayedChat, showRelayedChat } from '../../main/serve/joinedServer'
import { grantOnServer } from '../../main/serve/joinedGrants'
import { cateAgentEndpointKey } from '../../shared/actorIds'

/** A joined server's chat runs there, so the files it may read are the server's grants
 *  (Remote Works Like Local REQ-040 AC2, AC3): they are given on the server before the
 *  message goes, never here. The paths name the server's files; one the server can't find
 *  there is refused with its words, and the message isn't sent. */
async function grantOnServerFirst(joined: { workspaceId: string }, panelId: string, files: string[]): Promise<void> {
  if (!await grantOnServer(joined.workspaceId, cateAgentEndpointKey(joined.workspaceId, panelId), files)) {
    throw new Error(englishT('agent:codingRequests.remoteAttachments'))
  }
}

/** Not one of a joined server's chats: this app answers it. */
const HERE = Symbol('here')

/** A request about one of a joined server app's chats goes to that server
 *  (Always-On Server REQ-006); any other is answered here (HERE). */
async function viaServer(panelId: unknown, method: string, args: unknown[]): Promise<unknown> {
  const joined = typeof panelId === 'string' ? relayedChat(panelId) : null
  if (!joined) return HERE
  return callServer(joined, 'chat', method, [panelId, ...args])
}

// Anonymous telemetry for user-sent agent messages. We record only the kind of
// message, its length, and whether it carried images — never the message text.
function trackMessageSent(kind: 'prompt' | 'steer' | 'follow_up', text: string, images?: unknown[]): void {
  void sendEvent('agent_message_sent', {
    kind,
    chars: typeof text === 'string' ? text.length : 0,
    has_images: Array.isArray(images) && images.length > 0,
  })
}

function voiceRow(row: unknown): Extract<ChatEvent, { kind: 'voice-finished' | 'voice-context' }> | null {
  const value = row as { kind?: unknown; at?: unknown; durationMs?: unknown } | null
  if (!value || typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at))) return null
  if (value.kind === 'voice-context') return { kind: 'voice-context', at: value.at }
  if (value.kind === 'voice-finished' && typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0) {
    return { kind: 'voice-finished', at: value.at, durationMs: value.durationMs }
  }
  return null
}

/** A coded agent failure leaves a rejected invoke with its resource tagged on,
 *  so the window classifies it by code. The tag goes on a copy: the original
 *  may be shared with other pending requests. Every renderer caller of these
 *  channels reads the rejection through `failureOf` / `agentErrorMessage`. */
function codedRejection<A extends unknown[], R>(handler: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return tagErrors(async (...args: A) => {
    try { return await handler(...args) } catch (error) { throw error instanceof AgentFailure ? error.copy() : error }
  })
}

/** The access for a workspace's saved chat, and the file on the workspace's
 *  runtime (a server's chat list keeps Pi's bare path; see sessionFileOnRuntime). */
function sessionAccess(event: IpcMainInvokeEvent, workspaceId: string, locator: string) {
  const workspace = getWorkspaceInfo(workspaceId)
  if (!workspace?.rootPath) throw new Error(englishT('agent:codingRequests.workspaceUnknown'))
  const runtimeId = parseLocator(workspace.rootPath).runtimeId
  const file = sessionFileOnRuntime(locator, runtimeId)
  if (runtimeId !== parseLocator(file).runtimeId) throw new Error(englishT('agent:codingRequests.runtimeMismatch'))
  return { access: { scopeId: workspace.id, ownerWindowId: windowFromEvent(event)?.id }, file }
}

async function replayHistoryCleanup(file: string, access: ReturnType<typeof sessionAccess>['access']): Promise<void> {
  if (!/-cut-[0-9a-f-]+\.jsonl$/.test(file)) return
  const root = getWorkspaceInfo(access.scopeId)?.rootPath
  if (!root) return
  const location = parseLocator(file)
  const [{ discardPreviousHistory }, { runtimes }, { loadChats }] = await Promise.all([
    import('./truncateChat'), import('../../main/runtime/runtimeManager'), import('../../main/projectChatsStore'),
  ])
  if (!(await loadChats(root)).some(chat => chat.sessionFile && parseLocator(chat.sessionFile).path === location.path)) return
  await discardPreviousHistory(runtimes.resolve(location.runtimeId), location.path, access)
    .catch(error => log.warn('[chat history] cleanup failed: %O', error))
}

const fileAndAccess = ({ file, access }: ReturnType<typeof sessionAccess>) => [file, access] as const

export function registerCodingHandlers(authManager: AuthManager, codingManager: CodingManager): void {
  // webContents we've already hooked 'destroyed' on, so a window hosting many
  // agent chats registers a single listener (which tears down all of its
  // sessions) rather than one per CODING_CREATE.
  const hookedSenders = new Set<number>()

  ipcMain.handle(AGENT_STARTING_POINTS_GET, async (event, workspaceId: string, _panelId: string, nearby: string[] = [], current?: string) => {
    const root = getWorkspaceInfo(workspaceId)?.rootPath
    if (!root) return []
    const { startingPoints } = await import('./startingPoints/service')
    return startingPoints(workspaceId, root, windowFromEvent(event)?.id, nearby, current, async locator => {
      const { file, access } = sessionAccess(event, workspaceId, locator)
      return readRecentSessionMessages(sessionRange(file, access))
    })
  })

  // Fetch only the quoted reply, and only when the person picks a line.
  ipcMain.handle(AGENT_STARTING_POINT_QUOTE, async (event, workspaceId: string, chatId: string) => {
    const root = getWorkspaceInfo(workspaceId)?.rootPath
    if (!root) return
    const { loadChats } = await import('../../main/projectChatsStore')
    const chat = (await loadChats(root, false)).find(c => c.id === chatId)
    if (!chat?.sessionFile || chat.archivedAt || chat.quick || chat.voice || chat.workerManaged || chat.workerIdentity) return
    const { file, access } = sessionAccess(event, workspaceId, chat.sessionFile)
    const { messages } = await readSessionTranscript(file, access)
    const last = messages.reverse().find(m => m.type === 'assistant' && m.text.trim())
    return last?.type === 'assistant' ? last.text : undefined
  })

  ipcMain.handle(CODING_CREATE, async (event, options: CodingCreateOptions) => {
    try {
      // Tie pi lifetime to the owning window: when its webContents is destroyed
      // (window closed) drop every session it owns, so leaked chats don't
      // survive until app quit.
      const sender = event.sender
      if (!hookedSenders.has(sender.id)) {
        hookedSenders.add(sender.id)
        const wcId = sender.id
        sender.once('destroyed', () => {
          hookedSenders.delete(wcId)
          codingManager.disposeForWebContents(wcId)
        })
      }
      // A joined server app's chat runs there; this window shows it (REQ-006).
      const joined = joinedServeFor(options.workspaceId)
      if (joined) {
        showRelayedChat(options.panelId, joined, sender)
        return await callServer(joined, 'chat', 'create', [{ ...options, ...(joined.label ? { serverLabel: joined.label } : {}) }])
      }
      await codingManager.create(options, sender)
      return { ok: true }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[ipc.agent] create failed: %s', message)
      // The code and the resource travel beside the English text.
      const code = (err as { code?: unknown } | null)?.code
      const messageRef = refOf(err)
      return { ok: false, error: message, ...(typeof code === 'string' ? { code } : {}), ...(messageRef ? { messageRef } : {}) }
    }
  })

  ipcMain.handle(
    CODING_PROMPT,
    codedRejection(async (event: IpcMainInvokeEvent, panelId: string, text: string, images?: CodingImageAttachment[], files?: string[], voiceContext?: unknown) => {
      const relayed = relayedChat(panelId)
      if (relayed) {
        if (files?.length) await grantOnServerFirst(relayed, panelId, files)
        trackMessageSent('prompt', text, images)
        await viaServer(panelId, 'prompt', [text, images])
        return
      }
      if (files?.length) {
        const caller = codingManager.callerForPanel(panelId)
        if (!caller) throw new Error(englishT('agent:codingRequests.conversationUnavailable'))
        const workspace = getWorkspaceInfo(caller.workspaceId)
        if (!workspace || parseLocator(workspace.rootPath).runtimeId !== 'local') throw new Error(englishT('agent:codingRequests.remoteAttachments'))
        await grantExternalAttachments(caller.actorId, files)
      }
      trackMessageSent('prompt', text, images)
      if (event.senderFrame === event.sender.mainFrame && windowFromEvent(event)) codingManager.recordPersonMessage(panelId, 'prompt', text, images)
      await codingManager.prompt(panelId, text, images, voiceContext && event.senderFrame === event.sender.mainFrame && windowFromEvent(event) ? voiceContext : undefined)
    }),
  )

  ipcMain.handle(
    CODING_STEER,
    codedRejection(async (event: IpcMainInvokeEvent, panelId: string, text: string, images?: CodingImageAttachment[], messageId?: string, files?: string[], voiceContext?: unknown) => {
      const relayed = relayedChat(panelId)
      if (relayed) {
        if (files?.length) await grantOnServerFirst(relayed, panelId, files)
        trackMessageSent('steer', text, images)
        await viaServer(panelId, 'steer', [text, images, messageId])
        return
      }
      if (files?.length) {
        const caller = codingManager.callerForPanel(panelId)
        if (!caller) throw new Error(englishT('agent:codingRequests.conversationUnavailable'))
        const workspace = getWorkspaceInfo(caller.workspaceId)
        if (!workspace || parseLocator(workspace.rootPath).runtimeId !== 'local') throw new Error(englishT('agent:codingRequests.remoteAttachments'))
        await grantExternalAttachments(caller.actorId, files)
      }
      trackMessageSent('steer', text, images)
      if (event.senderFrame === event.sender.mainFrame && windowFromEvent(event)) codingManager.recordPersonMessage(panelId, 'steer', text, images)
      await codingManager.steer(panelId, text, images, messageId, voiceContext && event.senderFrame === event.sender.mainFrame && windowFromEvent(event) ? voiceContext : undefined)
    }),
  )

  ipcMain.handle(
    CODING_SET_THINKING_LEVEL,
    async (_event, panelId: string, level: CodingThinkingLevel) => {
      if (await viaServer(panelId, 'setThinkingLevel', [level]) !== HERE) return
      await codingManager.setThinkingLevel(panelId, level)
    },
  )

  ipcMain.handle(
    CODING_COMPACT,
    async (_event, panelId: string, customInstructions?: string) => {
      const relayed = await viaServer(panelId, 'compact', [customInstructions])
      if (relayed !== HERE) return relayed
      return codingManager.compact(panelId, customInstructions)
    },
  )

  ipcMain.handle(
    CODING_SET_AUTO_COMPACTION,
    async (_event, panelId: string, enabled: boolean) => {
      if (await viaServer(panelId, 'setAutoCompaction', [enabled]) !== HERE) return
      await codingManager.setAutoCompaction(panelId, enabled)
    },
  )

  ipcMain.handle(CODING_ABORT_RETRY, async (_event, panelId: string) => {
    if (await viaServer(panelId, 'abortRetry', []) !== HERE) return
    await codingManager.abortRetry(panelId)
  })

  ipcMain.handle(CODING_GET_SESSION_STATS, async (_event, panelId: string) => {
    try {
      const relayed = await viaServer(panelId, 'getSessionStats', [])
      if (relayed !== HERE) return relayed
      return await codingManager.getSessionStats(panelId)
    } catch (err) {
      log.warn('[ipc.agent] getSessionStats failed: %O', err)
      return null
    }
  })

  ipcMain.handle(CODING_GET_STATE, async (_event, panelId: string, workspaceId?: unknown) => {
    try {
      const relayed = await viaServer(panelId, 'getState', [])
      if (relayed !== HERE) return relayed
      // A joined workspace's chat this window hasn't opened yet: whether it runs is the
      // server's answer (Always-On Server Fixes REQ-001 AC1, AC5). Asking opens nothing.
      const joined = typeof workspaceId === 'string' ? joinedServeFor(workspaceId) : null
      if (joined) return await callServer(joined, 'chat', 'getState', [panelId])
      return await codingManager.getState(panelId)
    } catch (err) {
      log.warn('[ipc.agent] getState failed: %O', err)
      return null
    }
  })

  ipcMain.handle(CODING_TRUNCATE_HISTORY, async (event, panelId: string, entryId: string, revision: string) => {
    const relayed = await viaServer(panelId, 'truncateHistory', [entryId, revision])
    if (relayed !== HERE) return relayed
    return codingManager.truncateHistory(panelId, entryId, revision, event.sender)
  })

  ipcMain.handle(CODING_FORK, async (_event, panelId: string, entryId: string) => {
    const relayed = await viaServer(panelId, 'fork', [entryId])
    if (relayed !== HERE) return relayed
    return codingManager.fork(panelId, entryId)
  })

  ipcMain.handle(CODING_GET_FORK_MESSAGES, async (_event, panelId: string, passive = false) => {
    try {
      const relayed = await viaServer(panelId, 'getForkMessages', [passive])
      if (relayed !== HERE) return relayed
      return await codingManager.getForkMessages(panelId, passive)
    } catch (err) {
      log.warn('[ipc.agent] getForkMessages failed: %O', err)
      return []
    }
  })

  ipcMain.handle(CODING_LIST_MODELS, async (_event, panelId?: string, workspaceId?: string) => {
    try {
      // A joined server's chat lists the models the server can use (REQ-012).
      const relayed = await viaServer(panelId, 'listModels', [])
      if (relayed !== HERE) return relayed
      // So does a joined workspace's composer before its chat runs.
      const joined = typeof workspaceId === 'string' ? joinedServeFor(workspaceId) : null
      if (joined) return await callServer(joined, 'chat', 'listModels', [])
      return await codingManager.listModels(panelId)
    } catch (err) {
      log.warn('[ipc.agent] listModels failed: %O', err)
      return []
    }
  })

  // Extension UI sub-protocol: fire-and-forget from renderer; main writes the
  // response back to pi's stdin so the awaiting extension dialog resolves.
  // Display-only rows of the Voice view. Only a voice conversation takes them,
  // and only the two kinds the renderer owns; the skip row is main's own.
  ipcMain.handle(CODING_VOICE_EVENT, async (_event, panelId: string, row: unknown) => {
    const event = voiceRow(row)
    if (relayedChat(panelId)) return false
    if (!event || !codingManager.isVoicePanel(panelId)) return false
    try { await codingManager.appendChatEvent(panelId, event); return true } catch (err) {
      log.warn('[ipc.agent] voice row not recorded: %O', err)
      return false
    }
  })

  ipcMain.on(CODING_UI_RESPONSE, (event, panelId: string, response: CodingExtensionUIResponse) => {
    if (relayedChat(panelId)) {
      viaServer(panelId, 'uiResponse', [response]).catch(error => log.warn('[ipc.agent] answer to the server failed: %O', error))
      return
    }
    codingManager.uiResponse(panelId, response, humanWindowSessionKey(event))
  })

  // Disk-backed pi session index — read straight from the workspace's
  // .cooperate/agent/sessions/ dir.
  ipcMain.handle(CODING_LIST_SESSIONS, async (event, cwd: string, workspaceId: string) => {
    if (!cwd) return []
    const { access, file } = sessionAccess(event, workspaceId, cwd)
    return listSessions(file, access)
  })

  ipcMain.handle(CODING_SESSION_VERSION, (event, sessionFile: string, workspaceId: string) =>
    sessionVersion(...fileAndAccess(sessionAccess(event, workspaceId, sessionFile))))

  ipcMain.handle(CODING_LOAD_SESSION_MESSAGES, async (event, sessionFile: string, workspaceId: string, includeModel?: boolean) => {
    if (!sessionFile) return includeModel === true ? { messages: [] } : []
    const { file, access } = sessionAccess(event, workspaceId, sessionFile)
    await replayHistoryCleanup(file, access)
    // A chat in its first turn has no file yet: what it has said so far comes from the running chat.
    const transcript = await readSessionTranscript(file, access, () => codingManager.runningMessages(file))
    return includeModel === true ? transcript : transcript.messages
  })

  ipcMain.handle(CODING_DELETE_SESSION, async (event, sessionFile: string, workspaceId: string) => {
    if (!sessionFile) return
    const { file, access } = sessionAccess(event, workspaceId, sessionFile)
    await replayHistoryCleanup(file, access)
    await deleteSession(file, access)
  })

  ipcMain.handle(CODING_STOP, async (event, panelId: string, cause?: unknown) => {
    const closing = cause === 'close' ? 'close' as const : undefined
    const relayed = await viaServer(panelId, 'stop', closing ? [closing] : [])
    if (relayed !== HERE) return relayed
    const { stopPanelWithTeamChoice } = await import('../../main/agents/stopTeam')
    return closing ? stopPanelWithTeamChoice(event, panelId, codingManager, closing) : stopPanelWithTeamChoice(event, panelId, codingManager)
  })

  ipcMain.handle(CODING_DISPOSE, async (
    event,
    panelId: string,
    options?: { stopCodingAgents?: boolean; workspaceId?: string; cause?: import('../../shared/chatEvents').SessionDisposalCause },
  ) => {
    // Ending a joined server's chat (deleting it) ends it there.
    if (relayedChat(panelId)) {
      await viaServer(panelId, 'dispose', [{ stopCodingAgents: options?.stopCodingAgents === true, cause: options?.cause }])
      forgetRelayedChat(panelId)
      return
    }
    await codingManager.dispose(panelId, options, event.sender)
  })

  ipcMain.handle(CODING_SET_HOST_PANEL, async (event, sessionKey: string, panelId: string) => {
    if (typeof sessionKey !== 'string' || typeof panelId !== 'string') return false
    // A joined server's chat records its new panel there (REQ-006, REQ-007 AC3).
    const relayed = await viaServer(sessionKey, 'setHostPanel', [panelId])
    if (relayed !== HERE) return relayed === true
    return codingManager.setHostPanel(sessionKey, panelId, event.sender)
  })

  ipcMain.handle(CODING_SET_MODEL, codedRejection(async (_event: IpcMainInvokeEvent, panelId: string, model: CateAgentModelRef) => {
    if (await viaServer(panelId, 'setModel', [model]) !== HERE) return
    await codingManager.setModel(panelId, model)
  }))

  ipcMain.handle(CODING_GET_COMMANDS, async (_event, panelId: string, passive = false) => {
    try {
      const relayed = await viaServer(panelId, 'getCommands', [passive])
      if (relayed !== HERE) return relayed
      return await codingManager.getCommands(panelId, passive)
    } catch (err) {
      log.warn('[ipc.agent] getCommands failed: %O', err)
      return []
    }
  })

  // ---------------------------------------------------------------------------
  // Custom OpenAI-compatible provider (pi models.json)
  // ---------------------------------------------------------------------------

  ipcMain.handle(CODING_CUSTOM_MODELS_LIST_REMOTE, async (_event, request: { baseUrl: string; apiKey?: string; providerId?: string; workspaceId?: string; explicit?: boolean }) => {
    // In a joined workspace the address is looked up from the server (REQ-013 AC1, AC2).
    const joined = joinedServeFor(request?.workspaceId)
    if (joined) return callServer(joined, 'models', 'lookup', [{ baseUrl: request.baseUrl, apiKey: request.apiKey, providerId: request.providerId, explicit: request.explicit === true }])
    // No key typed: the endpoint's saved key goes to its saved address, and to an edited address only
    // on the person's own act (leaving the field, Refresh list; Voice Models Plan §7 Decision 9). The
    // form's lookup while typing never carries it, so a half-typed address never receives it (GAP-035).
    const saved = request.providerId && !request.apiKey
      ? (await readCustomOpenAIProviders()).find(provider => provider.id === request.providerId && (request.explicit === true || sameOpenAIAddress(provider.baseUrl, request.baseUrl)))
      : undefined
    return listRemoteModels(request.baseUrl, request.apiKey || saved?.apiKey)
  })
  ipcMain.handle(CODING_CUSTOM_MODELS_GET, async (_event, workspaceId?: string) => {
    try {
      const joined = joinedServeFor(workspaceId)
      if (joined) return await callServer(joined, 'models', 'list', [])
      return (await readCustomOpenAIProviders()).map(provider => ({ ...provider, apiKey:'' }))
    } catch (err) {
      log.warn('[ipc.agent] customModelsGet failed: %O', err)
      return []
    }
  })

  // Validation refusals carry their resource; the form shows them through `errorMessage`.
  ipcMain.handle(CODING_CUSTOM_MODELS_SAVE, tagErrors(async (_event: IpcMainInvokeEvent, cfg: CustomOpenAIProvider, workspaceId?: string) => {
    // Saved on the joined server, used there (REQ-013 AC3); this computer's list is unchanged.
    const joined = joinedServeFor(workspaceId)
    if (joined) { await callServer(joined, 'models', 'save', [cfg]); return }
    const previous = (await readCustomOpenAIProviders()).find(provider => provider.id === cfg.id)
    await saveCustomOpenAIProvider({ ...cfg, apiKey:cfg.apiKey || previous?.apiKey || '' })
    await codingManager.syncCustomModelsToOpenSessions()
    // An endpoint with speech models is a speech service set up: an untouched speech chain may take it.
    await adoptFirstSpeechService([{ endpointId: cfg.id }]).catch(error => log.warn('[voice] first speech service failed', error))
    // Saved before the form's lookup found speech models: the list read after this save may still
    // bring the first ones, and that counts as set up by this save (Decision 8).
    if (!cfg.speechModels?.length && !cfg.typedSpeechModels?.length)
      void refreshSpeechModels(cfg.id, { adopt: true }).catch(error => log.warn('[voice] speech model refresh failed', error))
  }))

  ipcMain.handle(CODING_CUSTOM_MODELS_DELETE, tagErrors(async (_event: IpcMainInvokeEvent, providerId: string, workspaceId?: string) => {
    const joined = joinedServeFor(workspaceId)
    if (joined) { await callServer(joined, 'models', 'remove', [providerId]); return }
    await deleteCustomOpenAIProvider(providerId)
    await codingManager.syncCustomModelsToOpenSessions()
  }))
}
