import { optimizationCaptureActive, recordJournalEvent } from '../journal/captureRuntime'
import { interruptJournalEvent } from '../journal/interventions'
import path from 'node:path'
import { confirmedSuggestions, stillThere } from '../sources/suggestedFiles'
import { externalToolHost } from '../externalTools/toolHost'
import { openToolAttachment } from '../externalTools/attachment'
import { toolQuestionAnswer } from '../../shared/externalTools/questionAnswer'
import { toolArgumentError } from '../../shared/externalTools/validation'
import { validateToolApproval } from '../externalTools/approvals'
import { affectsAgentAttention } from '../../shared/attention'
import { t, englishT } from '../../shared/i18n'
import { MessageError, tagErrors } from '../../shared/i18n/messageError'
import { interruptAnswerSummary } from '../../shared/interruptAnswers'
import type { Interrupt, InterruptAnswerDraft } from '../../shared/types'
import { interruptPresentationPanel } from '../../shared/interruptPresentation'
import { applyMapJoinApproval, validateMapJoinApproval, publishMapJoinApproval, hasMapJoinMembership, flushMapInterrupts } from '../maps/mapService'
import { app, ipcMain } from 'electron'
import type { ActorAttribution, WindowPanelInfo } from '../../shared/types'
import type { ElectronAPI } from '../../shared/electron-api'
import { INTERRUPT_OPEN_TOOL_FILE, INTERRUPT_SUGGESTED_FILES, INTERRUPT_VALIDATE_TOOL, INTERRUPT_DRAFT, INTERRUPT_STATE, INTERRUPT_RESPOND, INTERRUPT_CLEAR, NEEDS_YOU_DISMISS, NEEDS_YOU_DISMISSED, AGENT_CLEAR_QUESTION, UI_BREAKPOINT } from '../../shared/ipc-channels'
import { matchingPanelIds } from '../../shared/panels'
import { getWindowPanels } from '../windowPanels'
import { actorWouldSeePanel } from '../panelVisibility'
import { broadcastToAll, listWindows, windowFromEvent } from '../windowRegistry'
import log from '../logger'
import { actorStore } from '../actorStore'
import { isActorWorking } from '../agents/actorWorking'
import { reportBreakpoint } from './deferral'
import { startRecordNotificationDelivery } from '../ipc/notifications'
import { createInterruptStore, type InterruptStore } from './interruptStore'
import { connectBoardInterrupts, inferSourceCard, validateSourceCard } from '../boards/boardInterrupts'
import { applyBoardJoinApproval, validateBoardJoinApproval, publishBoardJoinApproval, hasBoardJoinMembership, getWorkspaceBoards, loadedWorkspaceBoards, humanBoardCaller } from '../boards/boardService'
import { resolveJoinRequest } from './participation'
import { dismissNeedsYou } from './needsYouDismiss'
import { agentActivity } from '../agents/agentActivity'
import { terminalActorForPanel } from '../ipc/terminal'

/** Resolve only within the asker's visible workspace, using CLI lookup order. */
export function resolveInterruptPanel(workspaceId: string, actor: ActorAttribution, target: string, browserOnly = false): WindowPanelInfo | undefined {
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId
    && (!browserOnly || panel.type === 'browser') && actorWouldSeePanel(actor, panel))
  const matches = matchingPanelIds(panels, target)
  return matches.length === 1 ? panels.find(panel => panel.panelId === matches[0]) : undefined
}

const draftStores = new WeakMap<InterruptStore, Map<string, InterruptAnswerDraft>>()
function draftsFor(authority: InterruptStore) {
  let drafts = draftStores.get(authority)
  if (!drafts) { drafts = new Map(); draftStores.set(authority, drafts) }
  return drafts
}
function draftSnapshot(authority: InterruptStore) { return Object.fromEntries(draftsFor(authority)) }
let store: InterruptStore | undefined

/** Questions a joined server app's agent waits on, shown here beside this app's
 *  own and answered there (Always-On Server REQ-006 AC3; serve/joinedServer.ts). */
interface JoinedQuestions {
  list(): Interrupt[]
  answer(response: { id: string; resolution: string; answer?: unknown }): Promise<boolean>
}
let joined: JoinedQuestions = { list: () => [], answer: async () => false }
let joinedShown = new Set<string>()
export function setJoinedQuestions(source: JoinedQuestions): void { joined = source }
function pendingHere(authority: InterruptStore): Interrupt[] {
  const remote = joined.list()
  joinedShown = new Set(remote.map(record => record.id))
  return [...authority.listAllPending(), ...remote]
}
/** The joined servers' questions changed: every window gets the new list. */
export function joinedQuestionsChanged(): void {
  if (!store) return
  const before = joinedShown
  const pending = pendingHere(store)
  broadcastToAll(INTERRUPT_STATE, { drafts: draftSnapshot(store), pending, resolvedIds: [...before].filter(id => !joinedShown.has(id)) })
}
let boardLinks: ReturnType<typeof connectBoardInterrupts> | undefined
export function flushBoardInterrupts(): Promise<void> { return boardLinks?.flush() ?? Promise.resolve() }

/** Main owns the one process-wide record store; lazy creation respects userData setup. */
export function getInterruptStore(): InterruptStore {
  if (store) return store
  store = createInterruptStore({
    userData: app.getPath('userData'),
    logger: log,
    isOtherAgentWorking: (workspaceId, actorId) => actorStore.listActors().some(actor => actor.id !== actorId && isActorWorking(actor, workspaceId)),
    validateSourceCard: (input, cardId) => validateSourceCard(input, cardId, loadedWorkspaceBoards(input.workspaceId)),
    resolveConcernedWindow: input => {
      const panel = getWindowPanels().find(p => p.workspaceId === input.workspaceId && p.panelId === input.surfaceId)
      if (!panel) return undefined
      const { type, title, url, filePath, boardId, mapId, browserJar } = panel
      return { type, title, url, filePath, boardId, mapId, browserJar }
    },
    resolveSourceBoard: (input, cardId) => loadedWorkspaceBoards(input.workspaceId)?.resolveCard(cardId).read().board.id,
    resolveSourceCard: input => inferSourceCard(input, loadedWorkspaceBoards(input.workspaceId)),
    validateAcquire(input) {
      const panel = input.surfaceId && resolveInterruptPanel(input.workspaceId, input.actor, input.surfaceId, true)
      if (!panel) return undefined
      try {
        const site = new URL(panel.url ?? '').host
        return site ? { surfaceId: panel.panelId, site } : undefined
      } catch { return undefined }
    },
  })
  store.load()
  const authority = store
  store.subscribe((record, event) => {
    if (event === 'resolved') {
      draftsFor(authority).delete(record.id)
      if (optimizationCaptureActive()) {
        const input = interruptJournalEvent(record)
        if (input) recordJournalEvent(input)
      }
    }
    broadcastToAll(INTERRUPT_STATE, {
      drafts: draftSnapshot(authority),
      pending: pendingHere(authority),
      resolvedIds: event === 'resolved' ? [record.id] : [],
      resolved: event === 'resolved' ? ['toolQuestion' in record.payload ? { ...record, answer: undefined } : record] : [],
    })
  })
  boardLinks = connectBoardInterrupts(store, { workspace: getWorkspaceBoards, human: humanBoardCaller, logger: log })
  startRecordNotificationDelivery(store)
  return store
}

/** Authority comes from the registered answering window, never from IPC data. */
export function humanWindowSessionKey(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): string {
  const win = windowFromEvent(event)
  if (!win || win.webContents !== event.sender || !listWindows().some(candidate => candidate === win)) {
    throw new Error(t('main:errors.interruptWindowOnly'))
  }
  return `human:window:${win.id}`
}

function validateKeys(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))) throw new Error(englishT('context:interruptRequests.invalidResponse'))
}

/** `tagErrors` for a handler that may throw before it returns a promise: the throw stays
 *  synchronous (callers and tests rely on it) and still leaves with its message ref attached.
 *  `tagErrors` attaches the ref before its first await, so the rethrow below already carries it. */
function tagged<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  const attach = (error: unknown): never => {
    void tagErrors(() => { throw error })().catch(() => {})
    throw error
  }
  return (...args: A) => {
    try {
      const result = handler(...args)
      return result instanceof Promise ? result.catch(attach) as R : result
    } catch (error) { return attach(error) }
  }
}

export function registerInterruptHandlers(authority: InterruptStore = getInterruptStore()): void {
  ipcMain.handle(AGENT_CLEAR_QUESTION, (event, actorId: string) => {
    humanWindowSessionKey(event)
    if (typeof actorId !== 'string' || !actorStore.getActor(actorId)) throw new Error(englishT('context:interruptRequests.actorUnknown'))
    agentActivity.clearQuestion(actorId)
  })
  ipcMain.handle(NEEDS_YOU_DISMISS, (event, target: Parameters<ElectronAPI['needsYouDismiss']>[0]) => {
    humanWindowSessionKey(event)
    if (typeof target !== 'string') {
      validateKeys(target, ['actorId', 'workspaceId'])
      if (typeof target.actorId !== 'string' || !target.actorId || typeof target.workspaceId !== 'string' || !target.workspaceId) throw new Error(englishT('context:interruptRequests.invalidDismissalTarget'))
      const actor = actorStore.getActor(target.actorId)
      if (!actor || actor.kind !== 'agent') throw new Error(englishT('context:interruptRequests.agentUnknown'))
      const workspaceId = actor.workspaceId ?? (actor.id.startsWith('cate-agent:') ? actor.id.split(':')[1] : undefined)
      if (workspaceId !== target.workspaceId) throw new Error(englishT('context:interruptRequests.differentWorkspace'))
      // Agent rows outlive their panels. Scope by identity, not presentation,
      // which may have moved to another window or disappeared altogether.
      const result = dismissNeedsYou(authority, record => record.workspaceId === workspaceId && record.actor.id === actor.id,
        () => agentActivity.clearQuestion(actor.id))
      if (!result.failed.length) {
        for (const panel of getWindowPanels()) {
          if (panel.workspaceId === workspaceId && (panel.workerIdentity?.actorId === actor.id || panel.hostedActorIds?.includes(actor.id)
            || panel.type === 'terminal' && terminalActorForPanel(workspaceId, panel.panelId)?.id === actor.id)) {
            broadcastToAll(NEEDS_YOU_DISMISSED, panel.panelId)
          }
        }
      }
      return result
    }
    const panelId = target
    if (typeof panelId !== 'string' || !panelId) throw new Error(englishT('context:interruptRequests.invalidPanelId'))
    const panel = getWindowPanels().find(candidate => candidate.panelId === panelId)
    const actorIds = new Set([panel?.workerIdentity?.actorId, ...(panel?.hostedActorIds ?? [])].filter((id): id is string => !!id))
    const directActors = panelId.startsWith('cate-direct:') ? actorStore.listActors().filter(actor => actor.id.endsWith(`:${panelId}`)) : []
    for (const actor of directActors) actorIds.add(actor.id)
    const result = dismissNeedsYou(authority, record => (!panel || record.workspaceId === panel.workspaceId)
      && (interruptPresentationPanel(record, id => getWindowPanels().some(p => p.workspaceId === record.workspaceId && p.panelId === id), getWindowPanels()) === panelId || (!interruptPresentationPanel(record, id => getWindowPanels().some(p => p.workspaceId === record.workspaceId && p.panelId === id), getWindowPanels()) && directActors.some(actor => actor.id === record.actor.id))),
    () => { for (const id of actorIds) agentActivity.clearQuestion(id) })
    if (!result.failed.length) broadcastToAll(NEEDS_YOU_DISMISSED, panelId)
    return result
  })
  ipcMain.on(UI_BREAKPOINT, (event, payload: { workspaceId?: unknown }) => {
    humanWindowSessionKey(event)
    if (typeof payload?.workspaceId === 'string') reportBreakpoint(payload.workspaceId)
  })
  ipcMain.handle(INTERRUPT_STATE, event => {
    humanWindowSessionKey(event)
    return { pending: pendingHere(authority), resolvedIds: [], drafts: draftSnapshot(authority) }
  })
  ipcMain.handle(INTERRUPT_DRAFT, (event, request: Parameters<ElectronAPI['interruptDraft']>[0]) => {
    humanWindowSessionKey(event)
    validateKeys(request, ['id', 'draft'])
    const record = typeof request.id === 'string' && authority.get(request.id)
    if (!record || record.state !== 'pending') return
    validateKeys(request.draft, ['selected', 'texts', 'modelTouched'])
    const { selected, texts, modelTouched } = request.draft
    if (!Array.isArray(selected) || selected.some(row => !Array.isArray(row) || row.some(value => typeof value !== 'string'))
      || !Array.isArray(texts) || texts.some(value => typeof value !== 'string') || typeof modelTouched !== 'boolean') throw new Error(englishT('context:interruptRequests.invalidDraft'))
    draftsFor(authority).set(record.id, request.draft)
    broadcastToAll(INTERRUPT_STATE, { pending: authority.listAllPending(), resolvedIds: [], drafts: draftSnapshot(authority) })
  })
  ipcMain.handle(INTERRUPT_SUGGESTED_FILES, (event, id: string, index: number) => {
    humanWindowSessionKey(event)
    const record = typeof id === 'string' ? authority.get(id) : undefined
    const file = record?.state === 'pending' && 'questions' in record.payload && Number.isInteger(index) ? record.payload.questions[index]?.file : undefined
    return file?.suggestions?.filter(path => stillThere(file, path)) ?? []
  })
  ipcMain.handle(INTERRUPT_OPEN_TOOL_FILE, (event, id: string, field: string, index: number, itemId?: string) => {
    humanWindowSessionKey(event)
    const record = authority.get(id)
    if (!record || record.state !== 'pending' || !('toolApproval' in record.payload)
      || typeof field !== 'string' || !Number.isInteger(index) || index < 0) return false
    const approval = record.payload.toolApproval
    const item = itemId === undefined ? approval.items[0] : approval.items.find(item => item.id === itemId)
    return item ? openToolAttachment({ ...approval, items: [item] }, field, index) : false
  })
  ipcMain.handle(INTERRUPT_VALIDATE_TOOL, (event, id: string, args: Record<string, unknown>, itemId?: string) => {
    humanWindowSessionKey(event)
    const record = authority.get(id)
    if (!record || record.state !== 'pending' || !('toolApproval' in record.payload)) return '$schema'
    const items = record.payload.toolApproval.items
    const item = itemId === undefined ? items[0] : items.find(item => item.id === itemId)
    return item ? toolArgumentError(item.schemaRef, args) : '$schema'
  })
  // Rejections of these two channels are shown through shownText (slideout, participation row) or a bounded map (chat reply).
  ipcMain.handle(INTERRUPT_RESPOND, tagged((event: Electron.IpcMainInvokeEvent, response: Parameters<ElectronAPI['interruptRespond']>[0]) => {
    const answeredBy = humanWindowSessionKey(event)
    validateKeys(response, ['id', 'resolution', 'answer'])
    // A joined server's question is answered there.
    if (typeof response.id === 'string' && !authority.get(response.id) && joinedShown.has(response.id)) {
      return joined.answer(response).then(() => undefined)
    }
    if (typeof response.id !== 'string' || !['accept', 'decline', 'cancel', 'reply'].includes(response.resolution)) throw new Error(englishT('context:interruptRequests.invalidResponse'))
    const record = authority.get(response.id)
    if (!record || record.state !== 'pending') throw new MessageError({ key: 'context:interrupts.errors.notPending' }, 'not-pending')
    if (record.source === 'terminal-hook') throw new MessageError({ key: 'context:interrupts.errors.answerInTerminal' }, 'answer-in-terminal')
    if (response.resolution !== 'reply' && !record.affordances[response.resolution]) throw new MessageError({ key: 'context:interrupts.errors.unavailable' }, 'unavailable')
    if (response.answer !== undefined) {
      validateKeys(response.answer, ['text', 'choices', 'notes', ...('toolApproval' in record.payload ? ['toolApproval'] : [])])
      const { text, choices, notes } = response.answer
      if ((text !== undefined && typeof text !== 'string') || (choices !== undefined && (!Array.isArray(choices)
        || choices.some(row => !Array.isArray(row) || row.some(choice => typeof choice !== 'string'))))
        || (notes !== undefined && (!Array.isArray(notes) || notes.some(note => typeof note !== 'string')))) throw new Error(englishT('context:interruptRequests.invalidAnswer'))
      if (response.resolution !== 'accept' && response.resolution !== 'reply') throw new Error(englishT('context:interruptRequests.answerRequiresAccept'))
    }
    if ('toolQuestion' in record.payload && response.resolution === 'accept') {
      const { questions, toolId } = record.payload.toolQuestion
      const content = toolQuestionAnswer(questions, response.answer)
      if (!content) throw new MessageError({ key: 'externalTools:question.invalid' })
      return externalToolHost.containsCredential(toolId, content).then(secret => {
        if (secret) throw new MessageError({ key: 'externalTools:question.invalid' })
        authority.resolve(response.id, 'accept', { answer: response.answer, answeredBy })
      })
    }
    if ('toolApproval' in record.payload && response.resolution === 'accept') {
      const answer = response.answer?.toolApproval
      const { toolId } = record.payload.toolApproval
      validateToolApproval(record.payload.toolApproval, answer)
      return (async () => {
        for (const edit of [answer.args, ...(answer.items?.map(item => item.args) ?? [])]) {
          if (edit && await externalToolHost.containsCredential(toolId, edit)) throw new MessageError({ key: 'externalTools:agent.invalidArgs' })
        }
        const latest = authority.get(record.id)
        if (!latest || latest.state !== 'pending' || !('toolApproval' in latest.payload)) {
          throw new MessageError({ key: 'context:interrupts.errors.notPending' }, 'not-pending')
        }
        validateToolApproval(latest.payload.toolApproval, answer)
        authority.resolve(response.id, 'accept', { answer: { toolApproval: answer }, answeredBy })
      })()
    }
    if (response.resolution === 'reply') {
      if (record.source !== 'ask_user' || !record.dialogId || !response.answer?.text) throw new Error(englishT('context:interruptRequests.replyRequiresQuestion'))
      const groups = authority.listAllPending().filter(r => r.workspaceId === record.workspaceId && r.actor.id === record.actor.id && affectsAgentAttention(r) && r.source === 'ask_user')
      const picked = groups.map(group => { const draft = draftsFor(authority).get(group.id); return draft ? interruptAnswerSummary(group, draft) : '' }).filter(Boolean).join('\n')
      const text = response.answer.text + (picked ? englishT('context:interruptRequests.pickedChoices', { choices: String(picked) }) : '')
      // Each group also keeps its own picks and notes, so the chat can show them against the questions.
      for (const group of groups) {
        const draft = draftsFor(authority).get(group.id)
        authority.resolve(group.id, 'reply', { answer: { text, ...(draft ? { choices: draft.selected, notes: draft.texts.map(note => note.trim()) } : {}) }, answeredBy })
      }
      return
    }
    // An install or replace request from a caller with no chat: the same answer
    // the card's buttons give (Extensions REQ-011.7). Only this human-window channel reaches it.
    if ('extensionApproval' in record.payload) {
      const requestId = record.payload.extensionApproval.requestId
      return import('../extensions/installedExtensions').then(async ({ installedExtensions }) => {
        const answered = await installedExtensions().answerApproval(requestId, response.resolution === 'accept' ? 'install' : 'not-now')
        if (!answered.ok) throw new Error(answered.message)
      })
    }
    if (record.reason === 'join-request' && 'itemId' in record.payload) {
      const resolution = response.resolution
      return import('../extensionData/extensionDataService').then(items => resolveJoinRequest(authority, record.id, resolution, answeredBy, items.applyItemJoinApproval, {
        validate: items.validateItemJoinApproval, hasMembership: items.hasItemJoinMembership, refused: items.itemJoinRefused,
      })).then(resolved => {
        if (resolved) void notifyParticipationResult(authority.get(record.id)!).catch(error => log.error('Could not notify requesting agent', error))
      })
    }
    if (record.reason === 'join-request') {
      return resolveJoinRequest(authority, record.id, response.resolution, answeredBy, async current => {
        if ('mapId' in current.payload) await applyMapJoinApproval(current)
        else if ('boardId' in current.payload) await applyBoardJoinApproval(current)
        else throw new Error(englishT('context:interruptRequests.participationTargetUnavailable'))
      }, {
        validate: current => 'mapId' in current.payload ? validateMapJoinApproval(current) : validateBoardJoinApproval(current),
        publish: current => 'mapId' in current.payload ? publishMapJoinApproval(current) : publishBoardJoinApproval(current),
        hasMembership: current => 'mapId' in current.payload ? hasMapJoinMembership(current) : hasBoardJoinMembership(current),
      }).then(async resolved => {
        await Promise.all([flushBoardInterrupts(), flushMapInterrupts()])
        if (resolved) void notifyParticipationResult(authority.get(record.id)!).catch(error => log.error('Could not notify requesting agent', error))
      })
    }
    // Sending a suggested file is what approves it, as choosing one in the dialog does.
    const confirmed = response.resolution === 'accept' && record.source === 'ask_user' && 'questions' in record.payload
      ? confirmedSuggestions(record.payload.questions, response.answer?.choices) : []
    if (confirmed.length) {
      const lost = confirmed.find(({ file, path: each }) => !stillThere(file, each))
      if (lost) throw new MessageError({ key: 'context:sourceFile.gone', params: { file: path.basename(lost.path) } })
      const windowId = windowFromEvent(event)!.id
      return (async () => {
        const { grantFileAccess } = await import('../ipc/pathValidation')
        const { forwardFileGrant } = await import('../runtime/runtimeManager')
        const { recordPersistentGrant } = await import('../grantedPathStore')
        if (authority.get(record.id)?.state !== 'pending') throw new MessageError({ key: 'context:interrupts.errors.notPending' }, 'not-pending')
        for (const each of confirmed) {
          const approved = await grantFileAccess(windowId, each.path)
          await recordPersistentGrant(approved)
          forwardFileGrant(approved, windowId)
        }
        authority.resolve(response.id, 'accept', { answer: response.answer, answeredBy })
        await Promise.all([flushBoardInterrupts(), flushMapInterrupts()])
      })()
    }
    authority.resolve(response.id, response.resolution, { answer: response.answer, answeredBy, cancelledBy: 'human' })
    return Promise.all([flushBoardInterrupts(), flushMapInterrupts()]).then(() => undefined)
  }))
  ipcMain.handle(INTERRUPT_CLEAR, tagged((event: Electron.IpcMainInvokeEvent, response: { id: string }) => {
    const answeredBy = humanWindowSessionKey(event)
    validateKeys(response, ['id'])
    if (typeof response.id !== 'string') throw new Error(englishT('context:interruptRequests.invalidInterruptId'))
    const record = authority.get(response.id)
    if (record && 'extensionApproval' in record.payload && record.state === 'pending') {
      const requestId = record.payload.extensionApproval.requestId
      return import('../extensions/installedExtensions').then(async ({ installedExtensions }) => { await installedExtensions().answerApproval(requestId, 'not-now') })
    }
    if (record?.reason === 'join-request') {
      return resolveJoinRequest(authority, record.id, 'cancel', answeredBy, async () => {}, {
        hasMembership: async current => 'itemId' in current.payload ? (await import('../extensionData/extensionDataService')).hasItemJoinMembership(current)
          : 'mapId' in current.payload ? hasMapJoinMembership(current) : hasBoardJoinMembership(current),
      }).then(() => {
        void notifyParticipationResult(authority.get(record.id)!).catch(error => log.error('Could not notify requesting agent', error))
      })
    }
    authority.clear(response.id, answeredBy)
    return Promise.all([flushBoardInterrupts(), flushMapInterrupts()]).then(() => undefined)
  }))
}

export async function notifyParticipationResult(record: import('../../shared/types').Interrupt): Promise<void> {
  if (record.actor.kind !== 'agent') return
  const { codingManager } = await import('../../agent/main/codingManager')
  if (!codingManager.hasActorSession(record.actor.id)) return
  if ('itemId' in record.payload) {
    // Extensions REQ-041.3: control of an extension's item, worked on with the data tools.
    const item = `${record.payload.itemName} (${record.payload.itemId})`
    if (record.resolution === 'accept') await codingManager.wakeActor(record.actor.id, `The human allowed you to change ${item}. You are in control of it now. Continue the requested work with the data tools (data_add, data_edit, data_apply …).`)
    else await codingManager.deliverActorMessage(record.actor.id, `The human ${record.resolution === 'decline' ? 'declined' : 'cancelled'} your request to change ${item}. You are not in control of it; do not ask again unless the human asks.`)
    return
  }
  const target = 'mapName' in record.payload ? `map ${record.payload.mapName} (${record.payload.mapId})` : 'boardName' in record.payload ? `board ${record.payload.boardName} (${record.payload.boardId})` : 'resource'
  // An approval lets the approved work go ahead: an idle requester starts a
  // turn on it rather than holding the notice until its next prompt (Voice
  // GAP-020). A refusal is only information: it waits for the next turn.
  if (record.resolution === 'accept') {
    await codingManager.wakeActor(record.actor.id, `The human approved your participation in ${target}. Membership is active. Continue the requested work using its map or board tools.`)
    return
  }
  await codingManager.deliverActorMessage(record.actor.id, `The human ${record.resolution === 'decline' ? 'declined' : 'cancelled'} your participation request for ${target}. Access was not granted; do not retry unless the human asks.`)
}
