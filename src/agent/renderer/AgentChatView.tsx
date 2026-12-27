import { t } from '../../shared/i18n'
// One durable chat backed by one main-agent Pi session.

import React from 'react'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useCodingStore } from './codingStore'
import { useComposerModels } from '../../renderer/chat/useComposerModels'
import { useComposerWorktrees } from '../../renderer/chat/useComposerWorktrees'
import { useUIStore } from '../../renderer/stores/uiStore'
import { btn } from '../../renderer/ui/Modal'
import { serverSignInModel } from '../../renderer/stores/serverReadinessStore'
import { useReadinessScope, useScopedProviders, useServerProviderConnected, useServerProviderMethod } from '../../renderer/stores/readinessScope'
import { useJoinedServer } from '../../renderer/lib/joinedServer'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { ServerSignInRow } from './ChatErrorCard'
import { useAppStore } from '../../renderer/stores/appStore'
import type { CodingSlashCommand } from '../../shared/types'
import { resolveWorktree } from '../../shared/worktrees'
import { CodingChatView } from './CodingChatView'
import { CateAgentComposer } from './AgentComposer'
import {
  directAgentKey,
  directChatNeedsTranscript,
  ensureDirectChatSession,
  hydrateDirectChatTranscript,
  persistDirectSessionFile,
} from './directChatSession'
import { codingClient } from './codingClient'
import { useChatSignInHold } from './chatSignInHold'

export const CateAgentChatView: React.FC<{
  wsId: string
  rootPath: string
  quick?: boolean
  chatId: string | null
  onChatCreated?: (chatId: string) => void
  /** Set only when rendered inside an Agent panel; absent means sidebar. */
  hostPanelId?: string
  actorDisplayName?: string
  readOnlySlot?: React.ReactNode
}> = ({ wsId, rootPath, quick, chatId, onChatCreated, hostPanelId, actorDisplayName, readOnlySlot }) => {
  const chat = useChatsStore((state) => chatId
    ? (state.chatsByRoot[rootPath] ?? []).find((candidate) => candidate.id === chatId)
    : undefined)

  // A joined workspace's chats run on the server, with its sign-ins (REQ-012).
  const { loaded: providersLoaded, anyConnected } = useScopedProviders(useReadinessScope(wsId))
  // A joined server with no sign-in for the default subscription: sign the server in (C-12).
  const joined = useJoinedServer(wsId) !== null
  const defaultModel = useSettingsStore(state => state.agentDefaultModel)
  const serverMethod = useServerProviderMethod(joined ? wsId : undefined, defaultModel?.provider)
  const serverModel = serverSignInModel(joined, { kind: providersLoaded && !anyConnected ? 'noProvider' : 'ok' }, defaultModel, serverMethod)
  // A new chat's model is the default one. When the server has no sign-in for
  // it, the chat keeps it and asks to sign the server in, rather than showing
  // another of the server's models in its place (REQ-012 AC2; GAP-052).
  const serverHasDefault = useServerProviderConnected(joined ? wsId : undefined, defaultModel?.provider)
  const heldModel = defaultModel && serverHasDefault === false && (serverMethod === 'oauth' || serverMethod === 'api_key')
    ? { ...defaultModel, method: defaultModel.method ?? serverMethod }
    : null
  const signInServer = serverModel?.method === 'oauth' ? serverModel : heldModel
  const [heldSentence, setHeldSentence] = React.useState<string | undefined>(undefined)

  // The first send mints a durable record; every later turn uses that session.
  if (chatId !== null && !chat) return null
  if (!chat) {
    return (
      <div className="flex flex-1 flex-col min-h-0 justify-end">
        {!readOnlySlot && signInServer && <div className="mb-3" data-server-sign-in>
          <ServerSignInRow model={signInServer} workspaceId={wsId} onSwitchModel={() => {}} onSentence={heldModel ? setHeldSentence : undefined}/>
        </div>}
        {!readOnlySlot && !signInServer && providersLoaded && !anyConnected && <div role="status" className="text-center text-secondary mb-3">
          <p>{t('context:providers.readiness.noProvider')}</p>
          <button
            type="button"
            className={`${btn.primary} !h-7 !px-2.5 !text-[12.5px] mt-2.5`}
            onClick={() => useUIStore.getState().openSettings({
              screen: 'global',
              section: 'connections',
              anchor: 'ai-models',
            })}
          >
            {t('agent:readiness.setUpProvider')}
          </button>
        </div>}
        {readOnlySlot ?? <CateAgentComposer
          wsId={wsId}
          rootPath={rootPath}
          chatId={null}
          showStartingPoints={!quick && !(providersLoaded && !anyConnected)}
          onChatCreated={onChatCreated}
          hostPanelId={hostPanelId}
          actorDisplayName={actorDisplayName}
          heldModel={heldModel}
          heldSentence={heldSentence}
        />}
      </div>
    )
  }

  return (
    <DirectCateChatView
      wsId={wsId}
      rootPath={rootPath}
      chatId={chat.id}
      hostPanelId={hostPanelId}
      actorDisplayName={actorDisplayName}
      readOnlySlot={readOnlySlot}
    />
  )
}

const DirectCateChatView: React.FC<{
  wsId: string
  rootPath: string
  chatId: string
  hostPanelId?: string
  actorDisplayName?: string
  readOnlySlot?: React.ReactNode
}> = ({
  wsId,
  rootPath,
  chatId,
  hostPanelId,
  actorDisplayName,
  readOnlySlot,
}) => {
  const chat = useChatsStore((state) => (state.chatsByRoot[rootPath] ?? []).find((candidate) => candidate.id === chatId))
  const attachedSourceType = useAppStore(state => chat?.attachedToPanelId
    ? state.workspaces.find(workspace => workspace.id === wsId)?.panels[chat.attachedToPanelId]?.type
    : undefined)
  const agentKey = directAgentKey(chatId)
  const readOnly = readOnlySlot != null
  const sessionRecovery = useCodingStore(state => state.panels[agentKey]?.sessionRecovery)
  const sessionStarting = useCodingStore(state => state.panels[agentKey]?.sessionStarting)
  const sliceExists = useCodingStore((state) => !!state.panels[agentKey])
  const [ready, setReady] = React.useState(sliceExists)
  const [retrying, setRetrying] = React.useState(false)
  const [readyTick, setReadyTick] = React.useState(0)
  const [commands, setCommands] = React.useState<CodingSlashCommand[]>([])
  const [modelPickerOpen, setModelPickerOpen] = React.useState(false)
  const [targetId, setTargetId] = React.useState<string | null>(
    () => chat?.worktreeId ?? null,
  )
  const { models, refreshModels } = useComposerModels(wsId)
  const { worktrees, onCreateWorktree, onCheckoutPr } = useComposerWorktrees({ rootPath, workspaceId: wsId })
  const worktreeMetas = useAppStore((state) => state.workspaces.find((workspace) => workspace.id === wsId)?.worktrees)
  const directCwd = resolveWorktree(targetId ?? undefined, worktreeMetas)?.path ?? rootPath
  const chatRef = React.useRef(chat)
  chatRef.current = chat
  const onSessionFile = React.useCallback((_key: string, file: string) => {
    persistDirectSessionFile(rootPath, chatId, file)
  }, [rootPath, chatId])

  React.useEffect(() => {
    setTargetId(chat?.worktreeId ?? null)
  }, [chat?.worktreeId, chatId])

  // Hold Pi while the chat's sign-in is unusable; a running session is left alone.
  const signInHold = useChatSignInHold(agentKey, chat, models, wsId)
  const needsTranscript = useCodingStore(state => !!chat && directChatNeedsTranscript(chat, state.panels[agentKey]))
  const [historyPrepared, markHistoryPrepared] = React.useReducer((version: number) => version + 1, 0)
  const holding = () => signInHold && !useCodingStore.getState().panels[agentKey]?.sessionReady
  // A chat already running (here or in the server app this workspace joins) is
  // shown at once: attaching starts nothing, so no sign-in is needed for it
  // (Always-On Server REQ-006 AC6).
  const holdingUnlessRunning = async (): Promise<boolean> => {
    if (!holding()) return false
    try { return (await window.electronAPI.agentGetState(agentKey, wsId)) == null } catch { return true }
  }

  React.useEffect(() => {
    const currentChat = chatRef.current
    if (!currentChat) return
    let cancelled = false
    const prepare = readOnly || directChatNeedsTranscript(currentChat, useCodingStore.getState().panels[agentKey])
      ? hydrateDirectChatTranscript(currentChat, wsId).then(ok => {
        if (ok && !cancelled && !readOnly) markHistoryPrepared()
        return false
      })
      : holdingUnlessRunning().then(hold => hold
        ? false
        : ensureDirectChatSession(currentChat, wsId, rootPath, directCwd, actorDisplayName))
    void prepare.then((ok) => {
      // A later ask may have attached it meanwhile (below): never shown as not ready then.
      if (cancelled || (!ok && useCodingStore.getState().panels[agentKey]?.sessionReady)) return
      setReady(ok)
      setReadyTick((value) => value + 1)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run when the hold lifts, not when the model resolves.
  }, [actorDisplayName, chatId, directCwd, historyPrepared, readOnly, rootPath, wsId, signInHold])

  // A joined workspace's chat may start on the server after this panel asked whether it
  // runs: the chat list reaches screens before the server's session is registered. The
  // server then tells the folder's screens by the chat-list event; until this panel is
  // attached, each one asks again, and a chat that runs now attaches and streams
  // (Always-On Server Fixes REQ-001 AC1). Listening from the first render, so no start
  // that lands while the first ask is out is missed.
  const [startedTick, setStartedTick] = React.useState(0)
  React.useEffect(() => {
    if (readOnly) return
    return window.electronAPI.onProjectChatsChanged?.(changed => {
      if (changed === rootPath && !useCodingStore.getState().panels[agentKey]?.sessionReady) setStartedTick(value => value + 1)
    })
  }, [agentKey, readOnly, rootPath])
  React.useEffect(() => {
    const currentChat = chatRef.current
    if (!startedTick || !currentChat || readOnly) return
    let cancelled = false
    void window.electronAPI.agentGetState(agentKey, wsId).catch(() => null).then(async state => {
      if (cancelled || state == null) return
      // Attached by an ask before this one, its answer dropped by this event: shown ready all the same.
      const ok = useCodingStore.getState().panels[agentKey]?.sessionReady
        || await ensureDirectChatSession(currentChat, wsId, rootPath, directCwd, actorDisplayName)
      if (!ok) return
      setReady(true)
      setReadyTick((value) => value + 1)
    })
    // Only an ask not yet answered is dropped: a closed panel attaches nothing.
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once per chat-list event.
  }, [startedTick])

  const recoveryRevision = useChatsStore(state => state.recoveryRevision?.[rootPath] ?? 0)
  const retrySession = React.useCallback(async (inspect = true) => {
    const currentChat = chatRef.current
    if (!currentChat || retrying) return
    setRetrying(true)
    try {
      if (readOnly || needsTranscript) {
        if (inspect && window.electronAPI.workspaceDiagnostics) {
          const checked = await window.electronAPI.workspaceDiagnostics(wsId, true).catch(() => undefined)
          if (checked) await useChatsStore.getState().loadChats(rootPath, true)
        }
        const latest = useChatsStore.getState().getChat(rootPath, currentChat.id) ?? currentChat
        if (await hydrateDirectChatTranscript(latest, wsId) && !readOnly) markHistoryPrepared()
        return
      }
      const ok = await holdingUnlessRunning() ? false
        : await ensureDirectChatSession(currentChat, wsId, rootPath, directCwd, actorDisplayName)
      setReady(!readOnly && ok)
      setReadyTick(value => value + 1)
    } finally { setRetrying(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- holding() reads the live session state.
  }, [actorDisplayName, directCwd, needsTranscript, readOnly, retrying, rootPath, signInHold, wsId])

  const lastRecovery = React.useRef(recoveryRevision)
  React.useEffect(() => {
    if (lastRecovery.current === recoveryRevision) return
    lastRecovery.current = recoveryRevision
    if (sessionRecovery === 'history') void retrySession(false)
  }, [recoveryRevision, retrySession, sessionRecovery])

  const pickWorktree = React.useCallback(async (id: string) => {
    if (!chat || readOnly) return
    const cwd = resolveWorktree(id, worktreeMetas)?.path ?? worktrees.find((worktree) => worktree.id === id)?.path ?? rootPath
    setTargetId(id)
    useChatsStore.getState().patchChat(rootPath, chatId, { worktreeId: id })
    setReady(false)
    try {
      // Pi may have learned its session path since the last stats refresh. Save
      // it before restarting so the same transcript resumes in the new cwd.
      try {
        const state = await window.electronAPI.agentGetState(agentKey)
        if (state.sessionFile) persistDirectSessionFile(rootPath, chatId, state.sessionFile)
      } catch {
        // A brand-new empty session may not answer state yet; it is still safe
        // to restart because there is no turn to recover.
      }
      await codingClient.stop(agentKey).catch(() => {})
      await codingClient.dispose(agentKey, { cause: 'process-replacement' })
      useCodingStore.getState().dispose(agentKey)
      const current = useChatsStore.getState().getChat(rootPath, chatId) ?? chat
      const ok = await ensureDirectChatSession(current, wsId, rootPath, cwd, actorDisplayName)
      setReady(ok)
      setReadyTick((value) => value + 1)
    } catch {
      setReady(false)
    }
  }, [actorDisplayName, agentKey, chat, chatId, readOnly, rootPath, worktreeMetas, worktrees, wsId])

  const refreshCommands = React.useCallback(async (passive = false) => {
    if (readOnly || !ready && !sliceExists) return
    try {
      setCommands(await window.electronAPI.agentGetCommands(agentKey, passive))
    } catch {
      // Session startup may still be in flight; opening slash completion retries.
    }
  }, [agentKey, readOnly, ready, sliceExists])

  React.useEffect(() => {
    void refreshCommands(true)
  }, [refreshCommands])

  if (!chat) return null
  return (
    <div data-interrupt-chat={agentKey} data-workspace-id={wsId} className="flex h-full min-h-0 flex-1 flex-col">
      {sessionRecovery && (!readOnly || sessionRecovery === 'history') && <div role="status" className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
        {sessionRecovery === 'history' && !readOnly && !chat.workerManaged && !chat.quick && chat.hostPanelId && <>
          <span data-testid="missing-history">{t('agent:chat.notices.missingHistory')}</span>
          <button type="button" data-testid="continue-without-history" className="rounded px-3 py-1 hover:bg-[var(--bg-hover)]"
            onClick={() => useChatsStore.getState().continueMissingChat(rootPath, chat.id)}>
            {t('agent:chat.notices.continueMissing')}
          </button>
        </>}
        <span>{t(sessionRecovery === 'history' ? 'agent:chat.notices.historyRetry' : 'agent:chat.notices.startRetry')}</span>
        <button type="button" data-testid="retry-chat-history" disabled={sessionStarting || retrying} onClick={() => { void retrySession() }}
          className="rounded px-3 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-50">
          {t('common:runtimeLock.retry')}
        </button>
      </div>}
      <CodingChatView
        needsTranscript={needsTranscript}
        attached={chat.quick || chat.attachedToPanelId ? (attachedSourceType === 'document' ? 'document' : 'item') : undefined}
        hostPanelId={hostPanelId}
        agentKey={agentKey}
        workspaceId={wsId}
        rootPath={rootPath}
        // eslint-disable-next-line brand/no-hardcoded-brand -- a surface id for the chat view, an internal code name
        surface="cate"
        sessionReady={!readOnly && (ready || sliceExists)}
        readyTick={readyTick}
        onSessionFile={onSessionFile}
        commands={commands}
        onSlashOpen={() => { void refreshCommands() }}
        modelPickerOpen={modelPickerOpen}
        onModelPickerOpenChange={setModelPickerOpen}
        readOnlySlot={readOnlySlot}
        composerExtras={{
          availableModels: models,
          refreshModels,
          openProviderSettings: () => useUIStore.getState().openSettings({ screen: 'global', section: 'connections', anchor: 'ai-models' }),
          worktrees,
          selectedWorktreeId: targetId,
          onPickWorktree: (id) => { void pickWorktree(id) },
          onCreateWorktree,
          onCheckoutPr,
        }}
      />
    </div>
  )
}
