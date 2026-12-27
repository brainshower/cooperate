import {ActivityNavigationProvider} from './activityNavigation'
import {QuickMessages,QuickOptions,quickPlaceholder} from './quickChat/QuickMessages'
import { useContext } from 'react'
import { ReadingContext } from './readingContext'
import { useAgentOverviewStore } from '../../renderer/stores/agentOverviewStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { directAgentKey } from './directChatSession'
import { mergeScriptToolMessages } from './scriptToolMessages'
// =============================================================================
// CodingChatView — render + drive ONE pi coding chat.
//
// Extracted verbatim from CateAgentPanel's per-chat half so the same surface can be
// reused outside the panel (e.g. the sidebar). All per-chat state, effects and
// handlers now live in the headless `useCodingChat` hook; this component is the
// bundled layout that renders the transcript AND composer together. A future
// split layout can call the same hook to render them separately.
//
// Multi-chat bookkeeping (which chats are open, readiness, the session
// registry, worktree/model MENU DATA) stays in the host and is threaded in via
// props: the composer's model + worktree menus are host-owned, and the
// model-picker open state is controlled so the host's readiness banner can open
// it. Per-chat readiness (`sessionReady`/`readyTick`) is derived from the host's
// readyByKey ref, so it too arrives as a prop.
// =============================================================================

import { userMessageBeforeError } from './failedMessage'
import { ModelFailureContext } from './ModelFailureContext'
import { useAppStore } from '../../renderer/stores/appStore'
import { workspaceRuntime } from '../../renderer/lib/workspace/workspaceRuntime'
import { FailurePrimaryButton, ServerSignInRow, openConnectionsFor } from './ChatErrorCard'
import { useCallback, useMemo, useRef, useState } from 'react'
import { serverSignInModel } from '../../renderer/stores/serverReadinessStore'
import { useServerProviderMethod, verifyForWorkspace } from '../../renderer/stores/readinessScope'
import { useJoinedServer } from '../../renderer/lib/joinedServer'
import { useT } from '../../renderer/i18n'
import { useActivePanelStore } from '../../renderer/lib/activePanel'
import { useOptionalCanvasStoreApi, useOptionalCanvasStoreContext } from '../../renderer/stores/CanvasStoreContext'
import { peekCanvasStoreForPanel } from '../../renderer/stores/canvasStore'
import { focusedNodeId } from '../../renderer/stores/canvas/selectionModel'
import { ChatThread, type ChatThreadPaging } from './ChatThread'
import { ChatComposer } from '../../renderer/chat/ChatComposer'
import { ExtensionWidget, QueueBadges } from './AgentPanelChrome'
import { useCodingChat, type CodingChatComposerExtras } from './useCodingChat'
import type { CodingSlashCommand } from '../../shared/types'
import { StartingPoints } from './StartingPoints'
import { OrchestrationPreflight, useOrchestrationPreflight } from './OrchestrationPreflight'
import {
  CanvasModeSettings,
  DEFAULT_CANVAS_MODE_CONFIG,
  canvasModeEnableCommand,
  canvasModeSummary,
  canvasModeUpdateCommand,
  type CanvasModeConfig,
} from './CanvasModeSettings'
import {
  PlanModeSettings,
  DEFAULT_PLAN_MODE_CONFIG,
  planModeEnableCommand,
  planModeSummary,
  planModeUpdateCommand,
  type PlanModeConfig,
} from './PlanModeSettings'

export type { CodingChatComposerExtras }

export interface CodingChatViewProps {
  /** The pi session this view renders. Null during the brief window before the
   *  host has resolved an active chat — the empty-state composer shows then,
   *  matching the pre-extraction behaviour. */
  agentKey: string | null
  workspaceId: string
  rootPath: string
  /** Namespaces the ChatThread scroll-memory key so mounting the SAME agentKey
   *  on two surfaces never collides. Defaults to 'panel'. */
  surface?: string
  /** Physical panel hosting this chat; absent for the sidebar. */
  hostPanelId?: string
  /** Per-chat pi readiness (host's readyByKey[agentKey]). Polling effects bail
   *  until true. */
  sessionReady: boolean
  needsTranscript?: boolean
  /** Host counter bumped whenever any chat's readiness flips — preserves the
   *  polling effects' re-run semantics. */
  readyTick: number
  /** Persist pi's learned on-disk session file onto host bookkeeping + the
   *  durable coding chat. */
  onSessionFile: (agentKey: string, file: string) => void
  /** Slash-command list for this chat (host-fetched) + a request to refresh it
   *  when the "/" popup opens. */
  commands: CodingSlashCommand[]
  onSlashOpen: () => void
  /** Controlled model-picker open state (the readiness banner opens it). */
  modelPickerOpen: boolean
  onModelPickerOpenChange: (open: boolean) => void
  composerExtras: CodingChatComposerExtras
  /** REQ-036: a reopened read-only sub-agent shows this in place of the composer. */
  readOnlySlot?: React.ReactNode
  attached?: 'document' | 'item'
}

export function CodingChatView({
  agentKey,
  workspaceId,
  rootPath,
  surface = 'panel',
  hostPanelId,
  sessionReady,
  needsTranscript,
  readyTick,
  onSessionFile,
  commands,
  onSlashOpen,
  modelPickerOpen,
  onModelPickerOpenChange,
  composerExtras,
  readOnlySlot,
  attached,
}: CodingChatViewProps) {
  const t = useT()
  const reading = useContext(ReadingContext)
  const quick = useContext(QuickOptions)
  const attachedPlaceholder = quick?.beforeMessages ? t('canvas:attachedChat.message') : attached ? quickPlaceholder(attached) : undefined
  const externalCalls = useAgentOverviewStore(state => state.toolsByWorkspace[workspaceId])
  // A remote workspace's failure cards resend only once it is connected again.
  const workspaceUsable = useAppStore(state => workspaceRuntime(state.workspaces.find(ws => ws.id === workspaceId)).editable)
  const worker = useChatsStore(state => state.chatsByRoot[rootPath]?.find(chat => directAgentKey(chat.id) === agentKey)?.workerIdentity?.actorId)
  const actorId = worker ?? (agentKey ? `cate-agent:${workspaceId}:${agentKey}` : '')

  const resendError = useRef<string>()
  const pagingRef = useRef<ChatThreadPaging>(null)
  const canvasStore = useOptionalCanvasStoreApi()
  const hostNodeFocused = useOptionalCanvasStoreContext((state) => {
    const focused = focusedNodeId(state)
    return !!hostPanelId && focused !== null && state.nodeForPanel(hostPanelId) === focused
  }, false)
  // Pointer capture first activates the containing canvas; mouse-down then
  // reasserts the leaf panel. A focused node remains active through that handoff.
  const transcriptActive = useActivePanelStore((state) => !hostPanelId || state.activePanelId === hostPanelId || (
    hostNodeFocused && state.activePanelId !== null && peekCanvasStoreForPanel(state.activePanelId) === canvasStore
  ))
  const { refreshModels, openProviderSettings } = composerExtras
  const [canvasModeConfigByAgent, setCanvasModeConfigByAgent] = useState<Record<string, CanvasModeConfig>>({})
  const [planModeConfigByAgent, setPlanModeConfigByAgent] = useState<Record<string, PlanModeConfig>>({})
  const canvasModeConfig = agentKey
    ? canvasModeConfigByAgent[agentKey] ?? DEFAULT_CANVAS_MODE_CONFIG
    : DEFAULT_CANVAS_MODE_CONFIG
  const planModeConfig = agentKey
    ? planModeConfigByAgent[agentKey] ?? DEFAULT_PLAN_MODE_CONFIG
    : DEFAULT_PLAN_MODE_CONFIG

  const {
    messages,
    running,
    retry,
    historyAnchors,
    onRemoveAfter,
    onEditResend,
    resendFailedMessage,
    onImplementPlan,
    onRefinePlan,
    onClearAndImplement,
    onAbortRetry,
    scrollKeyBase,
    composerProps, sendReply,
    readiness,
    composerPlaceholder,
    onDragOver,
    onDrop,
    extensionWidgets,
    steeringQueue,
    followUpQueue,
    configurePromptMode,
  } = useCodingChat({
    hostPanelId,
    agentKey,
    workspaceId,
    rootPath,
    sessionReady,
    readyTick,
    onSessionFile,
    commands,
    onSlashOpen,
    modelPickerOpen,
    onModelPickerOpenChange,
    promptModeCommands: {
      plan: planModeEnableCommand(planModeConfig),
      canvas: canvasModeEnableCommand(canvasModeConfig),
    },
    composerExtras,
  })
  // On a joined screen the agent runs on the server: a missing or expired sign-in
  // there is the server's, asked for in the C-12 row (Always-On Server REQ-012 AC2).
  const joinedServer = useJoinedServer(workspaceId)
  const serverMethod = useServerProviderMethod(joinedServer !== null ? workspaceId : undefined, composerProps.selectedModel?.provider)
  const serverRowModel = serverSignInModel(joinedServer !== null, readiness, composerProps.selectedModel, serverMethod)
  // While the server's row shows, the held composer repeats its sentence, as it does the banner's (DGAP-004).
  const serverRowKey = serverRowModel ? `${serverRowModel.provider}/${serverRowModel.model}` : null
  const [serverRowSentence, setServerRowSentence] = useState<{ key: string; text: string } | null>(null)
  const onServerRowSentence = useCallback((text: string) => { if (serverRowKey) setServerRowSentence({ key: serverRowKey, text }) }, [serverRowKey])
  // Only in place of the readiness sentence: a waiting question's own placeholder stays.
  const serverRowPlaceholder = serverRowKey && serverRowSentence?.key === serverRowKey && composerPlaceholder === readiness.message ? serverRowSentence.text : undefined
  const orchestrationPreflight = useOrchestrationPreflight({
    active: composerProps.promptMode === 'orchestrate',
    workspaceId,
    rootPath,
  })
  const updateCanvasModeConfig = (next: CanvasModeConfig): void => {
    if (agentKey) {
      setCanvasModeConfigByAgent((current) => ({ ...current, [agentKey]: next }))
    }
    void configurePromptMode('canvas', canvasModeUpdateCommand(next))
  }
  const updatePlanModeConfig = (next: PlanModeConfig): void => {
    if (agentKey) {
      setPlanModeConfigByAgent((current) => ({ ...current, [agentKey]: next }))
    }
    void configurePromptMode('plan', planModeUpdateCommand(next))
  }
  const promptModeStatus = composerProps.promptMode === 'orchestrate'
    ? orchestrationPreflight.status ?? undefined
    : composerProps.promptMode === 'plan'
      ? planModeSummary(planModeConfig)
      : composerProps.promptMode === 'canvas'
        ? canvasModeSummary(canvasModeConfig)
        : undefined
  const promptModeDetails = composerProps.promptMode === 'orchestrate'
    ? <OrchestrationPreflight state={orchestrationPreflight} />
    : composerProps.promptMode === 'plan'
      ? <PlanModeSettings config={planModeConfig} onChange={updatePlanModeConfig} />
      : composerProps.promptMode === 'canvas'
        ? <CanvasModeSettings config={canvasModeConfig} onChange={updateCanvasModeConfig} />
        : undefined

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const transcript = useMemo(() => externalCalls && actorId
    ? mergeScriptToolMessages(messages, externalCalls, actorId) : messages, [messages, actorId, externalCalls])
  const hasMessages = messages.length > 0
  return (
    <div
      className="relative flex-1 flex flex-col min-h-0"
      data-filedrop={readOnlySlot ? undefined : "cateAgent"}
      onDragOver={readOnlySlot ? undefined : onDragOver}
      onDrop={readOnlySlot ? undefined : onDrop}
      onKeyDownCapture={(event) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (event.key !== 'PageUp' && event.key !== 'PageDown') return
        const target = event.target as HTMLElement
        // React portals bubble here too; menus and other overlays own their keys.
        if (!event.currentTarget.contains(target)) return
        if (!target.closest('[data-pi-transcript], [data-question-composer]')) return
        if (pagingRef.current?.page(event.key === 'PageUp' ? 'up' : 'down')) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      {readOnlySlot ? null : serverRowModel ? (
        <div className="px-3 py-2 border-b border-subtle" data-server-sign-in>
          <ServerSignInRow model={serverRowModel} workspaceId={workspaceId} onSwitchModel={() => { void refreshModels(); onModelPickerOpenChange(true) }} onSentence={onServerRowSentence}/>
        </div>
      ) : readiness.kind !== 'ok' && readiness.kind !== 'loading' ? (
        <div className="px-3 py-2 bg-agent/10 border-b border-agent/30 flex items-center gap-2 text-[12px] text-primary">
          <span className="flex-1 truncate" title={readiness.error ?? readiness.message}>
            {readiness.message}
          </span>
          {/* A missing model, or one its provider no longer has, is fixed at
              the composer's model pill, not in provider settings — send the
              user to the control that fixes the thing the banner is
              complaining about. */}
          {readiness.kind === 'noModel' || readiness.kind === 'modelGone' ? (
            <FailurePrimaryButton
              // The picker closes on a click outside it, and this click would reach it once open.
              onClick={event => { event.stopPropagation(); void refreshModels(); onModelPickerOpenChange(true) }}
              className="shrink-0"
            >
              {t('agent:readiness.pickModel')}
            </FailurePrimaryButton>
          ) : (
            <FailurePrimaryButton
              onClick={readiness.kind === 'error' && readiness.providerId
                ? () => { void verifyForWorkspace(workspaceId, readiness.providerId!) }
                : readiness.kind === 'noKey' && composerProps.selectedModel
                  ? () => openConnectionsFor(composerProps.selectedModel!)
                  : openProviderSettings}
              className="shrink-0"
            >
              {readiness.kind === 'error' ? t('settings:common.retry') : readiness.kind === 'needsReauth' ? t('agent:readiness.reconnect') : t('agent:readiness.setUpProvider')}
            </FailurePrimaryButton>
          )}
        </div>
      ) : null}

      {/* Retry status is now shown inline in the chat thread */}
      <ExtensionWidget widgets={extensionWidgets} placement="aboveEditor" />
      <QueueBadges steering={steeringQueue} followUp={followUpQueue} />

      <ModelFailureContext.Provider value={{ connected: workspaceUsable, workspaceId, retry: (errorId, switchModel) => {
        if (switchModel) { resendError.current = errorId; onModelPickerOpenChange(true); return }
        const user = userMessageBeforeError(messages,errorId)
        if (user?.type === 'user') void resendFailedMessage(user)
      } }}>
      {quick ? <ActivityNavigationProvider workspaceId={workspaceId} rootPath={rootPath} sourcePanelId={quick.sourcePanelId}>
        <QuickMessages {...quick} messages={transcript} running={running}
          onImplementPlan={readOnlySlot ? undefined : onImplementPlan}
          onRefinePlan={readOnlySlot ? undefined : onRefinePlan}
          onClearAndImplement={readOnlySlot ? undefined : onClearAndImplement}/>
      </ActivityNavigationProvider> : hasMessages && (
        <>
          <ChatThread
            details={reading?.details}
            pagingRef={pagingRef}
            sendReply={sendReply}
            replyChatKey={readOnlySlot ? undefined : agentKey ?? undefined}
            jumpChatId={agentKey?.startsWith('cate-direct:') ? agentKey.slice('cate-direct:'.length) : undefined}
            workspaceId={workspaceId}
            rootPath={rootPath}
            sourcePanelId={hostPanelId}
            isActive={transcriptActive}
            scrollKey={`${surface}:${scrollKeyBase}`}
            messages={transcript}
            running={running}
            historyAnchors={historyAnchors}
            onRemoveAfter={readOnlySlot ? undefined : onRemoveAfter}
            onEditResend={readOnlySlot ? undefined : onEditResend}
            onImplementPlan={readOnlySlot ? undefined : onImplementPlan}
            onRefinePlan={readOnlySlot ? undefined : onRefinePlan}
            onClearAndImplement={readOnlySlot ? undefined : onClearAndImplement}
            retry={retry}
            onAbortRetry={readOnlySlot ? undefined : onAbortRetry}
          />
          <ExtensionWidget widgets={extensionWidgets} placement="belowEditor" />
        </>
      )}
      </ModelFailureContext.Provider>
      {readOnlySlot ? (
        hasMessages ? readOnlySlot : <div className="flex flex-1 flex-col justify-end">{readOnlySlot}</div>
      ) : quick?.answerSlot ? (
        <div className="min-h-[140px] basis-[65%] shrink-0 overflow-auto border-t border-subtle">{quick.answerSlot}</div>
      ) : (
        <>
          {!needsTranscript && !hasMessages && !attached && readiness.kind !== 'noProvider' && agentKey &&
            <StartingPoints {...composerProps} workspaceId={workspaceId} panelId={hostPanelId} chatKey={agentKey} />}
          <div data-question-composer className="mt-auto px-3 py-2 shrink-0">
            <ChatComposer
              {...composerProps}
              onSubmit={quick?.answer ? () => {
                if(!composerProps.draft.trim()) return
                quick.answer?.(composerProps.draft)
                composerProps.onChange('')
              } : composerProps.onSubmit}
              hasMessages={!!reading && hasMessages}
              onPickWorktree={reading?.details === 'hidden' ? undefined : composerProps.onPickWorktree}
              compact={!!attached}
              dictation
              onModelMenuOpenChange={hasMessages ? open => {
                if (!open) resendError.current = undefined
                composerProps.onModelMenuOpenChange?.(open)
              } : composerProps.onModelMenuOpenChange}
              onPickModel={hasMessages ? async model => {
                const errorId = resendError.current
                resendError.current = undefined
                const picked = await composerProps.onPickModel?.(model)
                if (picked === false || !errorId) return
                const user = userMessageBeforeError(messages, errorId)
                if (user?.type === 'user') void resendFailedMessage(user)
              } : composerProps.onPickModel}
              promptModeStatus={promptModeStatus}
              promptModeDetails={promptModeDetails}
              placeholder={serverRowPlaceholder ?? composerPlaceholder ?? (!hasMessages && !attached
                ? t('agent:composer.placeholder.empty')
                : hasMessages && running ? undefined : attachedPlaceholder)}
            />
          </div>
        </>
      )}
    </div>
  )
}
