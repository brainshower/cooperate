import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { useRenderCount } from '../../renderer/lib/perf/perfClient'
import { useRestoreWorkerPanel } from '../../renderer/lib/agent/useRestoreWorkerPanel'
import { useTeamStore } from '../../renderer/stores/teamStore'
import { updateWorkerIdentity } from '../../renderer/lib/agent/teamWorkerPanel'
import type { TeamNode } from '../../shared/types'
// The agent window hosts one durable chat.

import { useCallback, useEffect, useRef, useState } from 'react'
import { nativeActorId, projectNativeActorName, renameNativeAgentPanel } from './nativeAgentNaming'
import { useAgentOverviews } from '../../renderer/stores/agentOverviewStore'
import { aggregateAgentStatus } from '../../shared/agentStatus'
import { agentStateFromStatus } from '../../shared/agentStatusDisplay'
import type { PanelProps } from '../../renderer/panels/types'
import { useAppStore } from '../../renderer/stores/appStore'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import type { ChatView } from '../../shared/types'
import { chatView, isPanelChat, useChatsStore } from '../../renderer/stores/chatsStore'
import { useStatusStore } from '../../renderer/stores/statusStore'
import { CateAgentChatView } from './AgentChatView'
import { useCodingStore } from './codingStore'
import { useCateAgentStore } from './agentChatStore'
import { directAgentKey, ensureDirectChatSession } from './directChatSession'
import { ArchivedBar } from './quickChat/ArchivedBar'
import { restoreChat } from './restoreChat'
import { PiAgentFrame } from './PiAgentFrame'
import { ReadOnlyComposer } from './ReopenedBanner'
import { takeOverPanel } from '../../renderer/lib/takeOver'
import { useWindowPanelStore } from '../../renderer/stores/windowPanelStore'
import { resolveWorktree } from '../../shared/worktrees'

export default function CateAgentPanel({ panelId, workspaceId }: PanelProps) {
  useRenderCount('CateAgentPanel')
  const workspace = useAppStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  const panel = workspace?.panels[panelId]
  const rootPath = workspace?.rootPath ?? ''
  const activeChat = useChatsStore(state => state.chatsByRoot[rootPath]?.find(chat => isPanelChat(chat, panelId)))
  const agentDetailsDefault = useSettingsStore(s => s.agentDetailsDefault)
  const agentTextWidth = useSettingsStore(s => s.agentTextWidth)
  const [draftView, setDraftView] = useState<ChatView>()
  const view = draftView ?? chatView(activeChat, { agentDetailsDefault, agentTextWidth })
  const changeView = (next: ChatView) => {
    if (activeChat) useChatsStore.getState().patchChat(rootPath, activeChat.id, { view: next })
    else setDraftView(next)
  }
  useEffect(() => {
    if (activeChat && draftView) {
      useChatsStore.getState().patchChat(rootPath, activeChat.id, { view: draftView })
      setDraftView(undefined)
    }
  }, [activeChat, draftView, rootPath])
  const activeChatId = activeChat?.id ?? null
  const chatsLoaded = useChatsStore((s) => !!s.loadedRoots[rootPath])
  const loadChats = useChatsStore((s) => s.loadChats)
  const [migrationError, setMigrationError] = useState<string>()
  const migrationAttempt = useRef<string>()

  const teamRoots = useTeamStore(state => state.workspaces[workspaceId]?.roots)
  useRestoreWorkerPanel(!!activeChat?.workerManaged, workspaceId, panelId, activeChat?.workerIdentity?.parentActorId)
  useEffect(() => {
    if (!activeChat?.workerManaged) return
    const actorId = activeChat.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:${directAgentKey(activeChat.id)}`
    const findActor = (nodes: TeamNode[]): TeamNode | undefined => {
      for (const node of nodes) {
        if (node.actor.id === actorId) return node
        const child = findActor(node.children)
        if (child) return child
      }
    }
    const actor = findActor(teamRoots ?? [])?.actor
    if (actor) updateWorkerIdentity(workspaceId, { panelId, sessionId: directAgentKey(activeChat.id),
      actorId: actor.id, displayName: actor.displayName, parentActorId: actor.parentActorId })
  }, [activeChat, teamRoots, workspaceId, panelId])
  const setActiveChatId = useCallback((chatId: string | null) => {
    useCateAgentStore.getState().setPanelActiveChat(panelId, chatId)
  }, [panelId])

  useEffect(() => {
    if (panel?.worktreeId) {
      useAppStore.getState().setPanelWorktreeId(workspaceId, panelId, undefined)
    }
  }, [panel?.worktreeId, panelId, workspaceId])
  // Keep selection while canvas culling unmounts the physical host. The chat
  // remains durable, and registry broadcasts must still know which actor labels it.
  const overviews = useAgentOverviews(workspaceId)
  const panelStatus = aggregateAgentStatus(overviews.filter(overview => overview.actor.panelId === panelId || (activeChat && overview.actor.id === nativeActorId(workspaceId, activeChat))).map(overview => overview.status))
  const activeActorId = activeChat ? nativeActorId(workspaceId, activeChat) : undefined
  const chatRunning = useCodingStore(state => activeChatId ? state.panels[directAgentKey(activeChatId)]?.running ?? false : false)
  const overviewActor = overviews.find(item => item.actor.id === activeActorId)?.actor
  const teamActor = overviewActor ? undefined : (() => {
    const find = (nodes: TeamNode[]): TeamNode['actor'] | undefined => {
      for (const node of nodes) {
        if (node.actor.id === activeActorId) return node.actor
        const found = find(node.children)
        if (found) return found
      }
    }
    return find(teamRoots ?? [])
  })()
  const canonicalName = overviewActor?.name ?? teamActor?.displayName
  const automaticName = !!overviewActor?.automaticName || teamActor?.naming?.source === 'default' || teamActor?.naming?.source === 'generated'
  const requestedActorName = activeChat?.pendingActorName ?? ''
  useEffect(() => {
    if (!activeChat) return
    // Legacy panel names belong to their original chat only. Ambiguous caches
    // remain visible with an error, rather than overwriting an arbitrary actor.
    const legacyName = panel?.titleUserOverridden ? panel.title : panel?.requestedActorName
    if (legacyName && !activeChat.workerManaged) {
      const owner = panel?.initialChatId ?? activeChat.id
      if (owner !== activeChat.id) {
        setMigrationError(t('agent:panel.legacyNameAmbiguous'))
        return
      }
      const attempt = `${panelId}:${activeChat.id}:${legacyName}`
      if (migrationAttempt.current === attempt) return
      migrationAttempt.current = attempt
      void renameNativeAgentPanel(workspaceId, panelId, legacyName, { keepRejectedName: true }).then(() => {
        // Adoption consumed this cache even if the user selected another chat
        // while main validated the rename. Preserve any newer manual edit.
        useAppStore.setState(state => ({ workspaces: state.workspaces.map(ws => {
          const current = ws.panels[panelId]
          if (ws.id !== workspaceId || !current) return ws
          const sameOverride = current.titleUserOverridden && current.title === legacyName
          const sameRequested = current.requestedActorName === legacyName
          if (!sameOverride && !sameRequested) return ws
          return { ...ws, panels: { ...ws.panels, [panelId]: { ...current,
            ...(sameOverride ? { titleUserOverridden: false } : {}),
            ...(sameRequested ? { requestedActorName: undefined } : {}),
          } } }
        }) }))
        setMigrationError(undefined)
      }).catch(error => setMigrationError(shownText(error instanceof Error ? error.message : String(error))))
      return
    }
    const name = canonicalName ?? activeChat.workerIdentity?.displayName ?? activeChat.pendingActorName
      ?? (activeChat.workerManaged ? activeChat.title : undefined)
    if (name && panel?.title !== name) projectNativeActorName(workspaceId, panelId, activeChat.id, name, automaticName)
  }, [activeChat, automaticName, canonicalName, panel?.initialChatId, panel?.requestedActorName, panel?.title, panel?.titleUserOverridden, panelId, workspaceId])
  const nameError = useCodingStore(state => activeChatId ? state.panels[directAgentKey(activeChatId)]?.actorNameError : undefined)
  useEffect(() => {
    useStatusStore.getState().setAgentState(
      workspaceId,
      panelId,
      agentStateFromStatus(panelStatus),
      t('agent:name'),
    )
    return () => useStatusStore.getState().setAgentState(workspaceId, panelId, 'notRunning', null)
  }, [panelStatus, panelId, workspaceId])

  useEffect(() => {
    if (rootPath) void loadChats(rootPath)
  }, [loadChats, rootPath])

  useEffect(() => {
    // Keep the compatibility lookup in sync for commands and window reports.
    if (chatsLoaded) setActiveChatId(activeChatId)
  }, [activeChatId, chatsLoaded, setActiveChatId])

  // Closed chats reopened from History or a parent's row are read-only
  // until Continue, which runs the existing human-continuation path.
  const readOnly = !!activeChat?.archivedAt || !!activeChat?.quick || (!!panel?.reopenedReadOnly && !!activeChat
    && (!panel.initialChatId || panel.initialChatId === activeChat.id))
  const continueAgent = useCallback(async () => {
    if (!activeChat) return false
    // Main claims the host only once it knows the panel; a freshly reopened panel
    // may still be in the renderer's debounced panel report.
    await panelReported(panelId, 3000)
    await takeOverPanel(workspaceId, panelId)
    const worktrees = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)?.worktrees
    const cwd = resolveWorktree(activeChat.worktreeId ?? undefined, worktrees)?.path ?? rootPath
    const ok = await ensureDirectChatSession(activeChat, workspaceId, rootPath, cwd, canonicalName ?? activeChat.workerIdentity?.displayName, true)
    if (ok) useAppStore.getState().setPanelReopenedReadOnly(workspaceId, panelId, false)
    return ok
  }, [activeChat, canonicalName, panelId, rootPath, workspaceId])

  if (!rootPath) {
    return <div className="flex h-full items-center justify-center text-xs text-muted">{t('agent:panel.noFolder')}</div>
  }

  return (
    <div
      className="relative isolate flex h-full min-h-0 flex-col bg-surface-1 text-primary"
    >
      {(migrationError || nameError) && <div role="alert" className="px-3 py-1 text-xs text-red-400">{migrationError || nameError}</div>}
      {chatsLoaded ? (
        <PiAgentFrame
          marked={activeChat?.timeline}
          chatId={activeChatId ?? undefined} rootPath={rootPath}
          reading={activeChat?.quick ? undefined : { view, onChange: changeView }}
          workspaceId={workspaceId}
          panelId={panelId}
          actorId={activeActorId}
          chatRunning={chatRunning}
          readOnly={readOnly}
          archived={!!activeChat?.archivedAt}
          quick={activeChat?.quick}
        >
          {/* History never depends on a sign-in; the chat warns at its composer. */}
          <CateAgentChatView
            wsId={workspaceId}
            rootPath={rootPath}
            chatId={activeChatId}
            onChatCreated={setActiveChatId}
            hostPanelId={panelId}
            actorDisplayName={requestedActorName || undefined}
            readOnlySlot={activeChat?.archivedAt
              ? <ArchivedBar onRestore={activeChat.quick ? undefined : () => restoreChat(workspaceId, rootPath, activeChat.id)} />
              : readOnly ? <ReadOnlyComposer onContinue={activeChat?.quick ? undefined : continueAgent} /> : undefined}
          />
        </PiAgentFrame>
      ) : null}
    </div>
  )
}

/** Resolves once main's cross-window inventory lists `panelId` (or after `timeoutMs`). */
function panelReported(panelId: string, timeoutMs: number): Promise<void> {
  const known = () => useWindowPanelStore.getState().panels.some(panel => panel.panelId === panelId)
  if (known()) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); unsubscribe(); resolve() }
    const timer = setTimeout(done, timeoutMs)
    const unsubscribe = useWindowPanelStore.subscribe(() => { if (known()) done() })
  })
}
