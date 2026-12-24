import { ReadingContext } from './readingContext'
import { StartingPoints } from './StartingPoints'
import { ReplyCards } from './ReplyCardList'
import { useReplyCards, useReplyCardsStore } from './replyCardsStore'
import { encodeReplies, replySources } from './replyCards'
import React from 'react'
import { useT } from '../../renderer/i18n'
import { ChatComposer, type ComposerPromptMode } from '../../renderer/chat/ChatComposer'
import { buildExtensionStarted, buildExtensionStartKey, useBuildExtensionStarts } from './buildExtensionStart'
import { useComposerModels } from '../../renderer/chat/useComposerModels'
import { useComposerWorktrees } from '../../renderer/chat/useComposerWorktrees'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { useUIStore } from '../../renderer/stores/uiStore'
import { sendDirectAgentMessage } from './agentSend'
import { previewDefaultModel, saveDefaultModel } from './codingModelPrefs'
import { saveDefaultThinkingLevel } from './codingThinkingPrefs'
import { buildFileMentions, withExternalFiles } from './codingDrop'
import { isRuntimeLocator } from '../../shared/runtimeLocator'
import { buildContextToken } from '../../shared/contextCapture'
import {
  readFileAsImage,
} from './AgentPanelChrome'
import {
  readCateFileLocation,
  readCateFilePaths,
} from '../../renderer/drag/fileDragPayload'
import type {
  CodingImageAttachment,
  CodingThinkingLevel,
} from '../../shared/types'
import type { CateAgentModelRef } from '../../shared/types'
import {
  attachPasted,
  composerContextChips,
  contextPayloadsFromPaste,
  detachAttachment,
  type ContextAttachment, frameFileName, framePathFromHtml } from './contextAttachments'
import { OrchestrationPreflight, useOrchestrationPreflight } from './OrchestrationPreflight'
import {
  CanvasModeSettings,
  DEFAULT_CANVAS_MODE_CONFIG,
  canvasModeEnableCommand,
  canvasModeSummary,
} from './CanvasModeSettings'
import {
  PlanModeSettings,
  DEFAULT_PLAN_MODE_CONFIG,
  planModeEnableCommand,
  planModeSummary,
} from './PlanModeSettings'

const draftKey = (wsId: string, hostPanelId?: string): string => (
  hostPanelId ? `cate.mainAgentDraft.${wsId}.${hostPanelId}` : `cate.mainAgentDraft.${wsId}`
)

function loadDraft(wsId: string, hostPanelId?: string): string {
  try {
    return localStorage.getItem(draftKey(wsId, hostPanelId)) ?? ''
  } catch {
    return ''
  }
}

function saveDraft(wsId: string, hostPanelId: string | undefined, value: string): void {
  try {
    if (value) localStorage.setItem(draftKey(wsId, hostPanelId), value)
    else localStorage.removeItem(draftKey(wsId, hostPanelId))
  } catch {
    // Draft persistence is best-effort.
  }
}

/** Composer for the new-chat surface. Existing chats use CodingChatView. */
export const CateAgentComposer: React.FC<{
  wsId: string
  rootPath: string
  showStartingPoints?: boolean
  chatId?: string | null
  onChatCreated?: (chatId: string) => void
  hostPanelId?: string
  actorDisplayName?: string
  /** The default model, kept while the joined server has no sign-in for it:
   *  shown as chosen, and nothing is sent until it is signed in or another is picked. */
  heldModel?: CateAgentModelRef | null
  /** The sign-in row's sentence, repeated in the held composer (DGAP-004). */
  heldSentence?: string
}> = ({
  wsId,
  rootPath,
  onChatCreated,
  hostPanelId,
  actorDisplayName,
  heldModel,
  heldSentence,
  showStartingPoints,
}) => {
  const t = useT()
  const reading = React.useContext(ReadingContext)
  const [draft, setDraft] = React.useState(() => loadDraft(wsId, hostPanelId))
  const [images, setImages] = React.useState<CodingImageAttachment[]>([])
  const [files, setFiles] = React.useState<string[]>([])
  const [fileError, setFileError] = React.useState<string | null>(null)
  // Pasted references live in the composer until removed or sent (REQ-035).
  const [contextAttachments, setContextAttachments] = React.useState<ContextAttachment[]>([])
  const [promptMode, setPromptMode] = React.useState<ComposerPromptMode | null>(null)
  // The starter and the palette's Build an extension… start this chat in that
  // mode, with focus here; nothing is sent.
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const startKey = buildExtensionStartKey(wsId, hostPanelId)
  const chatKey = 'new:' + startKey
  const cards = useReplyCards(chatKey)
  const buildExtensionAsked = useBuildExtensionStarts((state) => state.waiting[startKey])
  React.useEffect(() => {
    if (!buildExtensionAsked) return
    setPromptMode('extension')
    textareaRef.current?.focus()
    buildExtensionStarted(startKey)
  }, [buildExtensionAsked, startKey])
  const [canvasModeConfig, setCanvasModeConfig] = React.useState(DEFAULT_CANVAS_MODE_CONFIG)
  const [planModeConfig, setPlanModeConfig] = React.useState(DEFAULT_PLAN_MODE_CONFIG)
  const [autoCompactionEnabled, setAutoCompactionEnabled] = React.useState(true)
  const [targetId, setTargetId] = React.useState<string | null>(null)
  const { models, refreshModels } = useComposerModels(wsId)
  const defaultModel = useSettingsStore((state) => state.agentDefaultModel)
  const thinkingLevel = useSettingsStore((state) => state.agentDefaultThinkingLevel)
  const setThinkingLevel = React.useCallback((level: CodingThinkingLevel) => {
    saveDefaultThinkingLevel(level)
  }, [])
  const { worktrees, onCreateWorktree, onCheckoutPr } = useComposerWorktrees({
    rootPath,
    workspaceId: wsId,
  })
  const orchestrationPreflight = useOrchestrationPreflight({
    active: promptMode === 'orchestrate',
    workspaceId: wsId,
    rootPath,
  })

  const updateDraft = React.useCallback((value: string) => {
    const normalized = value.replace(/\r\n?/g, '\n').replace(/^\n+/, '')
    setDraft(normalized)
    saveDraft(wsId, hostPanelId, normalized)
  }, [hostPanelId, wsId])

  const addImage = React.useCallback((image: CodingImageAttachment) => {
    setImages((current) => [...current, image])
  }, [])

  const handlePaste = React.useCallback(async (event: React.ClipboardEvent) => {
    const payloads = contextPayloadsFromPaste(event.clipboardData)
    if (payloads.length > 0) {
      // Consume a reference-only paste, leaving mixed clipboard text to the textarea.
      let remaining = event.clipboardData.getData('text/plain').trim()
      const isReferenceOnly = !remaining || (payloads.every(payload => {
        const token = buildContextToken(payload)
        if (!remaining.startsWith(token)) return false
        remaining = remaining.slice(token.length).trimStart()
        return true
      }) && !remaining)
      if (isReferenceOnly) {
        event.preventDefault()
        setContextAttachments((current) => attachPasted(current, payloads))
      }
    }
    const imageFiles = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((file): file is File => file !== null)
    // Video Support REQ-028: a captured frame keeps its saved file, so the sent
    // thumbnail opens it. Read during the event, before any await.
    const framePath = imageFiles.length === 1 ? framePathFromHtml(event.clipboardData.getData('text/html')) : null
    for (const file of imageFiles) {
      const image = await readFileAsImage(file)
      if (image) {
        addImage(framePath ? { ...image, path: framePath, fileName: frameFileName(framePath) } : image)
        event.preventDefault()
      }
    }
  }, [addImage])

  const handleDrop = React.useCallback(async (event: React.DragEvent) => {
    const paths = readCateFilePaths(event.dataTransfer)
    if (paths.length > 0) {
      event.preventDefault()
      const mentions = buildFileMentions(paths, readCateFileLocation(event.dataTransfer))
      updateDraft(draft ? `${draft}${draft.endsWith(' ') ? '' : ' '}${mentions} ` : `${mentions} `)
      return
    }
    event.preventDefault()
    const dropped = Array.from(event.dataTransfer.files).map(file => ({ file, path: window.electronAPI?.getPathForFile?.(file) }))
    for (const { file, path } of dropped) {
      const image = await readFileAsImage(file)
      if (image) addImage(image)
      else if (isRuntimeLocator(rootPath)) setFileError('Files from this computer cannot be attached to a remote workspace.')
      else if (!path) setFileError(`Could not access ${file.name}: no local path was provided.`)
      else { setFileError(null); setFiles(current => [...current, path]) }
    }
  }, [addImage, draft, updateDraft, rootPath])

  const submit = (): void => {
    if (heldModel) return
    const text = [encodeReplies(cards, draft), ...contextAttachments.map(({ token }) => token)].filter(Boolean).join(' ')
    if (!text && images.length === 0 && files.length === 0) return
    const cwd = worktrees.find((worktree) => worktree.id === targetId)?.path
    const contexts = [...contextAttachments.map(({ envelope }) => envelope), ...replySources(cards)]
    const chatId = sendDirectAgentMessage(
      wsId,
      rootPath,
      withExternalFiles(text, files),
      targetId ?? undefined,
      {
        images: images.length > 0 ? images : undefined,
        files: files.length > 0 ? files : undefined,
        contextAttachments: contexts.length > 0 ? contexts : undefined,
        autoCompactionEnabled,
        promptMode: promptMode ?? undefined,
        promptModeCommand: promptMode === 'plan'
          ? planModeEnableCommand(planModeConfig)
          : promptMode === 'canvas'
            ? canvasModeEnableCommand(canvasModeConfig)
            : undefined,
      },
      cwd,
      hostPanelId,
      actorDisplayName,
    )
    if (cards.length) useReplyCardsStore.getState().clear(chatKey)
    updateDraft('')
    setImages([])
    setFiles([])
    setContextAttachments([])
    setPromptMode(null)
    onChatCreated?.(chatId)
  }
  const promptModeStatus = promptMode === 'orchestrate'
    ? orchestrationPreflight.status ?? undefined
    : promptMode === 'plan'
      ? planModeSummary(planModeConfig)
      : promptMode === 'canvas'
        ? canvasModeSummary(canvasModeConfig)
        : undefined
  const promptModeDetails = promptMode === 'orchestrate'
    ? <OrchestrationPreflight state={orchestrationPreflight} />
    : promptMode === 'plan'
      ? <PlanModeSettings config={planModeConfig} onChange={setPlanModeConfig} />
      : promptMode === 'canvas'
        ? <CanvasModeSettings config={canvasModeConfig} onChange={setCanvasModeConfig} />
        : undefined

  return (
    <>
    {showStartingPoints && <StartingPoints workspaceId={wsId} panelId={hostPanelId} chatKey={chatKey}
      textareaRef={textareaRef} draft={draft} onChange={updateDraft} promptMode={promptMode} onPromptModeChange={setPromptMode} />}
    <div className="shrink-0 px-3 py-2" data-question-composer>
    <ChatComposer
      replyCount={cards.length}
      replySlot={cards.length ? <ReplyCards chatKey={chatKey} editComposer={edit => edit()} /> : undefined}
      dictation
      textareaRef={textareaRef}
      draft={draft}
      onChange={updateDraft}
      onSubmit={submit}
      onStop={() => {}}
      disabled={!!heldModel}
      running={false}
      placeholder={heldModel && heldSentence ? heldSentence : t('agent:composer.placeholder.empty')}
      images={images}
      onAddImage={addImage}
      onRemoveImage={(index) => setImages((current) => current.filter((_, i) => i !== index))}
      files={files}
      onRemoveFile={(index) => setFiles(current => current.filter((_, i) => i !== index))}
      fileError={fileError}
      contextChips={composerContextChips(draft, contextAttachments, { standalone: true })}
      onRemoveContextChip={(key) => setContextAttachments((current) => detachAttachment(current, key))}
      onPaste={handlePaste}
      onDrop={handleDrop}
      thinkingLevel={thinkingLevel}
      onPickThinkingLevel={setThinkingLevel}
      promptMode={promptMode}
      onPromptModeChange={setPromptMode}
      promptModeStatus={promptModeStatus}
      promptModeDetails={promptModeDetails}
      autoCompactionEnabled={autoCompactionEnabled}
      onToggleAutoCompaction={() => setAutoCompactionEnabled((value) => !value)}
      models={models}
      selectedModel={heldModel ?? previewDefaultModel(defaultModel, models)}
      onModelMenuOpen={refreshModels}
      onPickModel={(model) => saveDefaultModel({ provider: model.provider, model: model.model })}
      onManageModels={() => useUIStore.getState().openSettings({ screen: 'global', section: 'connections', anchor: 'ai-models' })}
      worktrees={worktrees}
      selectedWorktreeId={targetId}
      onPickWorktree={reading?.details === 'hidden' ? undefined : setTargetId}
      rootPath={rootPath}
      onCreateWorktree={onCreateWorktree}
      onCheckoutPr={onCheckoutPr}
    />
    </div>
    </>
  )
}
