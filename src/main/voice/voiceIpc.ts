import { setKeyHealth } from '../keyHealth'
import { checkKey } from '../keyCheck'
import { adoptFirstSpeechService, reconcileConnectionChoices } from '../serviceChoice'
import type { KeySaveRequest } from '../../shared/types'
import { getWorkspaceConfig } from '../workspaceConfigStore'
import { t, englishT } from '../../shared/i18n'
import { app, BrowserWindow, ipcMain, webContents, type IpcMainInvokeEvent } from 'electron'
import {
  VOICE_DIAGNOSTICS,
  VOICE_DIAGNOSTICS_CHANGED,
  VOICE_AUDIO,
  VOICE_PCM,
  VOICE_WORDS,
  VOICE_HALT,
  VOICE_LOG_TURN,
  VOICE_CANCEL,
  VOICE_FINALIZE,
  VOICE_KEY_CLEAR,
  VOICE_KEY_SET,
  VOICE_KEY_STATUS,
  VOICE_KEY_STATUS_CHANGED,
  VOICE_MIC_ACCESS,
  VOICE_OPEN_MIC_SETTINGS,
  VOICE_RELEASE,
  VOICE_REQUEST_MIC_ACCESS,
  VOICE_RETRY,
  VOICE_START,
  VOICE_SPEECH_MODEL_CHECK,
  VOICE_SPEECH_MODELS_REFRESH,
} from '../../shared/ipc-channels'
import { isSpeechChain, isSpeechModelName, type SpeechStart, type SpeechKeyStatus, type SpeechModelCheck, type VoiceTurnRow } from '../../shared/voice'
import { onCustomProvidersChanged, readCustomOpenAIProviders } from '../../agent/main/customModels'
import { endpointKey, readSpeechEndpoints, speechEndpointStatus } from './speechEndpoints'
import { refreshAllSpeechModels, refreshSpeechModels } from './speechModelRefresh'
import { checkSpeechModel } from './speechModelCheck'
import { subscribeAuthChanges } from '../../agent/main/authManager'
import { clearSpeechKey, getSpeechKey, saveSpeechKey, speechKeyState } from './speechKeyStore'
import { readGroqCredential } from './groqKey'
import { micAccess, openMicSettings, requestMicAccess } from './micAccess'
import { SpeechSessions, speechEndpoint } from './speechSession'
import { getWorkspaceInfo } from '../workspaceManager'
import { appendVoiceTurn } from './turnLog'
import { joinedVoiceLog } from '../serve/joinedVoiceLog'
import log from '../logger'
import { readSpeechDiagnostics, subscribeSpeechDiagnostics } from './diagnostics'
import { setVoiceRecordingQuery } from './recordingState'

export function registerVoiceHandlers(): void {
  const deepgramKey = async () => process.env.CATE_E2E === '1' && process.env.CATE_LIVE_VOICE === '1' && process.env.DEEPGRAM_API_KEY
    ? process.env.DEEPGRAM_API_KEY : getSpeechKey()
  const deepgramKeySaved = async () => process.env.CATE_E2E === '1' && process.env.CATE_LIVE_VOICE === '1' && process.env.DEEPGRAM_API_KEY
    ? true : await speechKeyState() === true
  // Endpoints and their keys come from this computer's own list, read here in the main process.
  const sessions = new SpeechSessions({ endpoint: speechEndpoint(), endpoints: readSpeechEndpoints,
    key: async (service) => service === 'deepgram' ? deepgramKey() : (await readGroqCredential()).key,
    // Words as you speak go to the window that owns the session, never to the others.
    words: (owner, words) => {
      const contents = webContents.fromId(owner)
      if (contents && !contents.isDestroyed()) contents.send(VOICE_WORDS, words)
    } })
  setVoiceRecordingQuery(id => sessions.isRecording(id))
  const observed = new Set<number>()
  function owner(event: IpcMainInvokeEvent): number {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error(t('main:errors.voiceWindowOnly'))
    }
    const id = event.sender.id
    if (!observed.has(id)) {
      observed.add(id)
      event.sender.once('destroyed', () => { sessions.closeOwner(id); observed.delete(id) })
      event.sender.once('render-process-gone', () => { sessions.closeOwner(id); observed.delete(id) })
    }
    return id
  }
  const endpointStatus = async () => {
    try { return speechEndpointStatus(await readSpeechEndpoints()) } catch { return [] }
  }
  const status = async (): Promise<SpeechKeyStatus> => ({
    // Whether one is saved: every chat window asks, and reading the key could ask the user first.
    deepgram: await deepgramKeySaved() ? 'stored' : 'missing', groq: (await readGroqCredential()).source,
    // Endpoints by name and speech models; an endpoint needs no key to be set up.
    endpoints: await endpointStatus(),
  })
  const broadcast = async () => {
    const value = await status()
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send(VOICE_KEY_STATUS_CHANGED, value)
    }
  }
  const diagnosticOff = subscribeSpeechDiagnostics(attempt => {
    // Key health is Deepgram's and Groq's; an endpoint's is shown by its own check in Connections.
    if (attempt.service !== 'speech-server' && (attempt.failure === 'auth' || attempt.outcome === 'success')) {
      const value = attempt.failure === 'auth' ? 'needsAttention' : 'ok'
      if (attempt.service === 'groq') void readGroqCredential().then(credential => setKeyHealth('groq',value,credential.source === 'env' ? 'env' : 'api_key'))
      else setKeyHealth(attempt.service,value)
    }
    if (attempt.outcome === 'failed') log.warn('[voice] Speech request failed', attempt)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send(VOICE_DIAGNOSTICS_CHANGED)
    }
  })
  ipcMain.handle(VOICE_DIAGNOSTICS, e => { owner(e); return { appVersion: app.getVersion(), attempts: readSpeechDiagnostics() } })
  const unsubscribe = subscribeAuthChanges(() => { void broadcast() })
  const endpointsOff = onCustomProvidersChanged(() => { void broadcast() })
  // `before-quit` also fires for a quit the user then cancels (running-terminal
  // confirm, session-save ACK), which must leave voice intact. `will-quit` fires
  // only once the quit is committed.
  app.on('will-quit', () => { sessions.dispose(); unsubscribe(); endpointsOff(); diagnosticOff() })
  ipcMain.handle(VOICE_KEY_STATUS, (e) => { owner(e); return status() })
  // Never inside VOICE_KEY_STATUS: a refresh that changes a list broadcasts the status, and
  // windows read the status again on that broadcast.
  ipcMain.handle(VOICE_SPEECH_MODELS_REFRESH, async (e, providerId?: unknown) => {
    owner(e)
    if (typeof providerId === 'string') await refreshSpeechModels(providerId).catch(error => log.warn('[voice] speech model refresh failed', error))
    else await refreshAllSpeechModels()
  })
  ipcMain.handle(VOICE_SPEECH_MODEL_CHECK, async (e, request: { baseUrl?: unknown; model?: unknown; apiKey?: unknown; providerId?: unknown }): Promise<SpeechModelCheck> => {
    owner(e)
    const { baseUrl, model, apiKey, providerId } = request ?? {}
    if (typeof baseUrl !== 'string' || !isSpeechModelName(model)) return { result: 'unreachable' }
    // The typed key, else the endpoint's saved one, whatever address the form now holds: an edited
    // address keeps its saved key for Check, the model list and Save alike (Plan §7 Decision 9).
    const saved = typeof apiKey === 'string' && apiKey.trim() ? null : typeof providerId === 'string'
      ? (await readCustomOpenAIProviders()).find(provider => provider.id === providerId) : undefined
    const key = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : saved ? endpointKey(saved.apiKey) : null
    return checkSpeechModel(baseUrl, model.trim(), key)
  })
  // Every credential save uses the shared checked-result contract.
  ipcMain.handle(VOICE_KEY_SET, async (e, value: KeySaveRequest) => {
    owner(e)
    if (value?.id !== 'deepgram' || typeof value.key !== 'string' || !value.key.trim()) return { result: 'cancelled' as const }
    const checked = await checkKey('deepgram', value.key, value.requestId ?? crypto.randomUUID(), e.sender.id, value.skipCheck)
    if (checked.result !== 'saved') return checked
    try { await saveSpeechKey(value.key.trim()) } catch {
      return { ok: false as const, code: 'write-failed' as const, messageRef: { key: 'settings:connections.key.saveFailed' as const } }
    }
    setKeyHealth('deepgram','ok')
    await reconcileConnectionChoices(); await adoptFirstSpeechService(['deepgram']).catch(error => log.warn('[voice] first speech service failed', error))
    await broadcast(); return checked
  })
  ipcMain.handle(VOICE_KEY_CLEAR, async (e) => { owner(e); await clearSpeechKey(); setKeyHealth('deepgram','ok'); await reconcileConnectionChoices(); await broadcast() })
  ipcMain.handle(VOICE_MIC_ACCESS, (e) => { owner(e); return micAccess() })
  ipcMain.handle(VOICE_REQUEST_MIC_ACCESS, (e) => { owner(e); return requestMicAccess() })
  ipcMain.handle(VOICE_OPEN_MIC_SETTINGS, (e) => { owner(e); return openMicSettings() })
  ipcMain.handle(VOICE_START, (e, opts: SpeechStart) => {
    const id = owner(e)
    // A test tries exactly one entry; anything else runs the chain it was given.
    if (!opts || typeof opts.sessionId !== 'string' || !opts.sessionId || !isSpeechChain(opts.chain)
      || !['new', 'continue', 'dictate', 'test'].includes(opts.mode) || (opts.mode === 'test' && opts.chain.length !== 1)
      || (opts.mimeType !== undefined && typeof opts.mimeType !== 'string')
      || (opts.liveWords !== undefined && typeof opts.liveWords !== 'boolean')) throw new Error(englishT('voice:voiceRequests.invalidSession'))
    return sessions.start(id, { sessionId: opts.sessionId, chain: opts.chain, mode: opts.mode, ...(opts.mimeType ? { mimeType: opts.mimeType } : {}),
      // Words as you speak, a test's too (Plan §7 Decision 12): sent only from an entry that can show them.
      ...(opts.liveWords ? { liveWords: true } : {}) })
  })
  ipcMain.handle(VOICE_AUDIO, (e, value: { sessionId: string; chunk: Uint8Array }) => {
    const id = owner(e)
    if (!(value.chunk instanceof Uint8Array)) throw new Error(englishT('voice:voiceRequests.invalidAudio'))
    sessions.push(id, value.sessionId, value.chunk)
  })
  ipcMain.handle(VOICE_PCM, (e, value: { sessionId: string; frame: Uint8Array }) => {
    const id = owner(e)
    if (!(value?.frame instanceof Uint8Array)) throw new Error(englishT('voice:voiceRequests.invalidAudio'))
    sessions.pushPcm(id, value.sessionId, value.frame)
  })
  ipcMain.handle(VOICE_HALT, (e, value: { sessionId: string }) => sessions.halt(owner(e), value.sessionId))
  ipcMain.handle(VOICE_LOG_TURN, async (e, value: { workspaceId: string; row: VoiceTurnRow }) => {
    owner(e)
    const workspace = getWorkspaceInfo(value?.workspaceId)
    if (!workspace) return
    // A joined workspace's log is its server's, kept there only while its config says so (Remote
    // Works Like Local REQ-005): turnLog.ts sends the turn. Any other folder elsewhere keeps none.
    const onServer = joinedVoiceLog(workspace.rootPath) !== null
    if (!onServer && (workspace.connection || !getWorkspaceConfig(workspace.rootPath).voice.keepLog)) return
    // Keys of endpoints used for speech; a short placeholder key ("local") is no secret, and
    // redacting it would mangle the line.
    const endpointKeys = await readSpeechEndpoints().then(endpoints => endpoints
      .filter(endpoint => endpoint.speechModels.length && (endpoint.key?.length ?? 0) >= 8).map(endpoint => endpoint.key), () => [])
    const keys = [await deepgramKey(), (await readGroqCredential()).key, ...endpointKeys].filter((key): key is string => !!key)
    await appendVoiceTurn(workspace.rootPath, value.row, true, keys)
  })
  ipcMain.handle(VOICE_FINALIZE, (e, value: { sessionId: string }) => sessions.finalize(owner(e), value.sessionId))
  ipcMain.handle(VOICE_CANCEL, (e, value: { sessionId: string }) => sessions.cancel(owner(e), value.sessionId))
  ipcMain.handle(VOICE_RETRY, (e, value: { sessionId: string }) => sessions.retry(owner(e), value.sessionId))
  ipcMain.handle(VOICE_RELEASE, (e, value: { sessionId: string }) => sessions.release(owner(e), value.sessionId))
}
