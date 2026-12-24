// =============================================================================
// ChatComposer — the one composer both chat surfaces render: the Cate Agent
// sidebar and the agent panel's bottom-of-thread input.
//
// Shape (from the Cate Agent sidebar): a stacked card. The main card holds the
// textarea with a control row beneath it — model picker on the left, the run
// controls on the right, so the send button always sits at the bottom-right,
// never floating mid-height. A second card tucks under the main one and sticks
// out below: the worktree selector. Menus choose above or below at runtime
// because the composer can live either in an empty-state centre or at the
// panel's bottom edge.
//
// Capabilities (from the agent panel composer): image attachments, thinking
// level, prompt modes, context compaction, the slash-command
// popup and file drag-and-drop.
//
// PRESENTATIONAL ONLY — no stores, no IPC, no persistence. Every value and
// every action comes in through props; the two call sites own their data. The
// only local state is transient UI (menu open, drag-over, slash index).
// =============================================================================

import type { ModelOption } from '../../shared/modelOption'
import { useT } from '../i18n'
import { ComposerDictation } from './ComposerDictation'
import React from 'react'
import { createPortal } from 'react-dom'
import {
  CaretDown,
  Stop,
  Check,
  ArrowUp,
  Plus,
  ClipboardText,
  BoundingBox,
  GitBranch,
  PuzzlePiece,
  X,
  Spinner,
  ArrowsClockwise,
} from '@phosphor-icons/react'
import { useAutoGrowingTextarea } from '../lib/hooks/useAutoGrowingTextarea'
import { Tooltip } from '../ui/Tooltip'
import { CreateWorktreeForm, type PrListItem } from '../sidebar/CreateWorktreeForm'
import { ModelPickerDropdown, ModelLabel } from '../../agent/renderer/ModelPicker'
import {
  ImageAttachButton,
  ImageChips,
  ThinkingLevelPicker,
  NodePopover,
  useNodePopover,
  useViewportPopoverPosition,
  verticalPopoverPosition,
  type ViewportPopoverPosition,
  COMPOSER_POPOVER_SURFACE,
} from '../../agent/renderer/AgentPanelChrome'
import type { JoinedWorktree } from '../stores/useWorktrees'
import type { ComposerContextChip } from '../../agent/renderer/contextAttachments'
import type {
  CodingImageAttachment,
  CateAgentModelRef,
  CodingSessionStats,
  CodingSlashCommand,
  CodingThinkingLevel,
} from '../../shared/types'

const MAX_HEIGHT = 160

export type ComposerPromptMode = 'plan' | 'canvas' | 'orchestrate' | 'extension'

/** The slash command behind Build an extension mode (Extensions REQ-004.5). */
export const BUILD_EXTENSION_COMMAND = 'extension'

/** What follows `/extension` in a draft: '' when it stands alone, the request
 *  when it leads one, null when the draft is anything else (`/extensions`, a
 *  plain message). */
export function typedBuildExtensionRequest(draft: string): string | null {
  const match = /^\/extension(?:\s+([\s\S]*))?$/.exec(draft.trim())
  return match ? (match[1] ?? '').trim() : null
}

const worktreeLabel = (wt: JoinedWorktree | undefined, unnamed: string): string =>
  wt?.label || wt?.branch || (wt?.isPrimary ? 'main' : unnamed)

// --- a portal menu anchored on the roomier side of a trigger -------------------
const AnchoredMenu: React.FC<{
  pos: ViewportPopoverPosition
  width: number
  onClose: () => void
  triggerRef?: React.RefObject<HTMLElement | null>
  children: React.ReactNode
}> = ({
  pos,
  width,
  onClose,
  triggerRef,
  children,
}) => {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (ref.current?.contains(target)) return
      if (triggerRef?.current?.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    // Let the selector's own click toggle run before outside dismissal. Using
    // mousedown here closes first, so the later click immediately reopens it.
    window.addEventListener('click', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose, triggerRef])
  return createPortal(
    <div
      ref={ref}
      role="listbox"
      className={`fixed z-[9999] max-h-[340px] overflow-y-auto no-scrollbar p-1.5 ${COMPOSER_POPOVER_SURFACE}`}
      data-placement={pos.placement}
      style={{
        top: pos.top,
        left: pos.left,
        width,
        transform: pos.placement === 'above' ? 'translateY(-100%)' : undefined,
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

const MenuRow: React.FC<{ selected: boolean; onClick: () => void; children: React.ReactNode }> = ({ selected, onClick, children }) => (
  <button
    type="button"
    role="option"
    aria-selected={selected}
    onClick={onClick}
    className={`flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-left text-[12px] transition-colors ${
      selected ? 'text-primary bg-hover' : 'text-secondary hover:text-primary hover:bg-hover'
    }`}
  >
    {children}
    {selected && <Check size={12} className="flex-shrink-0 text-secondary" />}
  </button>
)

// A small pill trigger for the control row / worktree bar.
const PillButton = React.forwardRef<HTMLButtonElement, { onClick: () => void; open: boolean; picker: 'model' | 'worktree'; title: string; children: React.ReactNode; className?: string }>(
  ({ onClick, open, picker, title, children, className = 'max-w-[180px]' }, ref) => (
    <Tooltip label={title}>
      <button
        ref={ref}
        data-testid={`composer-${picker}`}
        type="button"
        onClick={onClick}
        className={`flex items-center gap-1.5 h-6 px-2 rounded-md text-[11px] text-secondary hover:text-primary hover:bg-hover transition-colors ${className}`}
      >
        {children}
        <CaretDown size={10} className={`flex-shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
    </Tooltip>
  ),
)
PillButton.displayName = 'PillButton'

export interface ChatComposerProps {
  hasMessages?: boolean
  compact?: boolean
  // core — always rendered
  draft: string
  onChange: (s: string) => void
  onSubmit: () => void
  onStop: () => void
  disabled: boolean
  running: boolean
  stopping?: boolean
  placeholder?: string
  /** Falls back to an internal ref when the parent doesn't need one. */
  textareaRef?: React.RefObject<HTMLTextAreaElement>
  /** Enable the Pi prompt dictation control. */
  dictation?: boolean

  // model pill — rendered iff onPickModel is supplied
  models?: ModelOption[]
  selectedModel?: CateAgentModelRef | null
  onPickModel?: (m: ModelOption) => void | boolean | Promise<void | boolean>
  onManageModels?: () => void
  /** Fired when the model menu opens, so the call site can refresh the list. */
  onModelMenuOpen?: () => void
  /** Optional controlled open state, so a call site can open the menu itself
   *  (the agent panel's readiness banner points at it). Uncontrolled if unset. */
  modelMenuOpen?: boolean
  onModelMenuOpenChange?: (open: boolean) => void
  modelTitle?: string
  /** Whether sending mid-run steers the agent. False folds Stop out into its own
   *  control and keeps the send button labelled "Send". Default true. */
  canSteer?: boolean

  // worktree card — rendered iff onPickWorktree is supplied
  worktrees?: JoinedWorktree[]
  selectedWorktreeId?: string | null
  onPickWorktree?: (id: string) => void
  worktreeMenuHeading?: string
  worktreeTitle?: string
  /** Repo root, for the create-worktree form. Falls back to the primary worktree. */
  rootPath?: string
  /** Returns the new worktree's id, which becomes the selection. */
  /** `baseRef` stays undefined when unset — an empty string would slip past
   *  vcs.ts's `baseRef ?? 'HEAD'` default and reach git as a real ref. */
  onCreateWorktree?: (name: string, baseRef?: string) => Promise<string | null>
  onCheckoutPr?: (pr: PrListItem) => Promise<string | null>

  // optional capabilities — each rendered iff its handler is supplied
  images?: CodingImageAttachment[]
  onAddImage?: (img: CodingImageAttachment) => void
  onRemoveImage?: (idx: number) => void
  files?: string[]
  onRemoveFile?: (idx: number) => void
  fileError?: string | null
  /** Context Service (REQ-035): pasted context references, shown as chips in
   *  the image strip; the textarea itself stays a plain textarea. */
  contextChips?: ComposerContextChip[]
  onRemoveContextChip?: (key: string) => void
  /** Voice view (Build Spec C-13): a capture offered by ⌘⌃X waits here as a
   *  clickable chip, above the attachment strip. */
  attachmentSlot?: React.ReactNode
  /** Smart Agent Replies: the queued reply cards, above the prompt line. */
  replySlot?: React.ReactNode
  /** How many reply cards are queued; they can be sent with an empty prompt. */
  replyCount?: number
  onPaste?: (e: React.ClipboardEvent) => void
  onDrop?: (e: React.DragEvent) => void
  commands?: CodingSlashCommand[]
  /** Fired when the slash-command popup opens (draft starts a `/command`), so the
   *  parent can refresh the command list — picks up newly-installed skills
   *  without reopening the panel. */
  onSlashOpen?: () => void
  availableThinkingLevels?: CodingThinkingLevel[]
  thinkingLevel?: CodingThinkingLevel | null
  onPickThinkingLevel?: (level: CodingThinkingLevel) => void
  promptMode?: ComposerPromptMode | null
  onPromptModeChange?: (mode: ComposerPromptMode | null) => void | Promise<void>
  promptModeStatus?: string
  promptModeDetails?: React.ReactNode
  autoCompactionEnabled?: boolean
  onManualCompact?: () => void
  onToggleAutoCompaction?: () => void
  compactionActive?: boolean
  stats?: CodingSessionStats | null
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  hasMessages,
  compact,
  draft,
  onChange,
  onSubmit,
  onStop,
  disabled,
  running,
  stopping = false,
  placeholder: placeholderOverride,
  textareaRef,
  dictation = false,
  models = [],
  selectedModel = null,
  onPickModel,
  onManageModels,
  onModelMenuOpen,
  modelMenuOpen,
  onModelMenuOpenChange,
  modelTitle,
  canSteer = true,
  worktrees = [],
  selectedWorktreeId = null,
  onPickWorktree,
  worktreeMenuHeading,
  worktreeTitle,
  rootPath: rootPathProp,
  onCreateWorktree,
  onCheckoutPr,
  images = [],
  onAddImage,
  onRemoveImage,
  files = [],
  onRemoveFile,
  fileError,
  contextChips,
  onRemoveContextChip,
  attachmentSlot,
  replySlot,
  replyCount = 0,
  onPaste,
  onDrop,
  commands = [],
  onSlashOpen,
  thinkingLevel = null,
  availableThinkingLevels,
  onPickThinkingLevel,
  promptMode = null,
  onPromptModeChange,
  promptModeStatus,
  promptModeDetails,
  autoCompactionEnabled = false,
  onManualCompact,
  onToggleAutoCompaction,
  compactionActive = false,
}) => {
  const t = useT()
  const innerRef = React.useRef<HTMLTextAreaElement>(null)
  const taRef = textareaRef ?? innerRef
  const resize = useAutoGrowingTextarea(taRef, draft, { maxHeight: MAX_HEIGHT, observeWidth: true })
  React.useEffect(() => {
    resize()
  }, [resize])

  // Uncontrolled by default; a call site that passes `modelMenuOpen` drives it.
  const [innerModelOpen, setInnerModelOpen] = React.useState(false)
  const modelOpen = modelMenuOpen ?? innerModelOpen
  const setModelOpen = (open: boolean): void => {
    setInnerModelOpen(open)
    onModelMenuOpenChange?.(open)
  }
  const modelPillRef = React.useRef<HTMLButtonElement>(null)
  const { pos: modelPos, portalTarget: modelPortalTarget } = useViewportPopoverPosition(
    modelPillRef,
    modelOpen,
    (rect) => ({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 288)),
      gap: 8,
      height: 320,
    }),
  )
  const [wtAnchor, setWtAnchor] = React.useState<DOMRect | null>(null)
  const [creating, setCreating] = React.useState(false)
  const wtBtn = React.useRef<HTMLButtonElement>(null)
  const [dragOver, setDragOver] = React.useState(false)
  const promptModeBtn = React.useRef<HTMLButtonElement>(null)
  const {
    open: promptModeOpen,
    setOpen: setPromptModeOpen,
    popoverRef: promptModeMenu,
    pos: promptModePos,
    portalTarget: promptModePortalTarget,
  } = useNodePopover(
    promptModeBtn,
    (rect) => ({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 228)),
      gap: 8,
    }),
  )
  const promptModeDetailsBtn = React.useRef<HTMLButtonElement>(null)
  const {
    open: promptModeDetailsOpen,
    setOpen: setPromptModeDetailsOpen,
    popoverRef: promptModeDetailsPopover,
    pos: promptModeDetailsPos,
    portalTarget: promptModeDetailsPortalTarget,
  } = useNodePopover(
    promptModeDetailsBtn,
    (rect) => ({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 228)),
      gap: 6,
      height: 190,
    }),
  )
  React.useEffect(() => {
    setPromptModeDetailsOpen(false)
  }, [promptMode, setPromptModeDetailsOpen])
  const composerCardRef = React.useRef<HTMLDivElement>(null)

  // Slash popup is active when the draft starts with "/" and has no spaces
  // before the cursor — i.e. the user is still picking a command name.
  const slashMatch = React.useMemo(() => {
    if (!draft.startsWith('/')) return null
    if (draft.includes(' ') || draft.includes('\n')) return null
    return draft.slice(1).toLowerCase()
  }, [draft])

  // On the leading edge of a slash command (the user just typed "/"), ask the
  // parent to refresh the command list so freshly-installed skills/prompts show
  // up without reopening the panel. Fires once per open, not per keystroke.
  const slashWasOpen = React.useRef(false)
  React.useEffect(() => {
    const open = slashMatch != null
    if (open && !slashWasOpen.current) onSlashOpen?.()
    slashWasOpen.current = open
  }, [slashMatch, onSlashOpen])

  // Build an extension is listed by its mode name wherever the mode can be turned
  // on, whether or not the agent has reported its command list yet.
  const buildExtensionLabel = t('agent:composer.promptMode.extension.label')
  const listedCommands = React.useMemo(() => {
    if (!onPromptModeChange) return commands
    const entry: CodingSlashCommand = { name: BUILD_EXTENSION_COMMAND, description: buildExtensionLabel, source: 'extension' }
    return commands.some((c) => c.name === BUILD_EXTENSION_COMMAND)
      ? commands.map((c) => c.name === BUILD_EXTENSION_COMMAND ? { ...c, description: buildExtensionLabel } : c)
      : [...commands, entry]
  }, [commands, onPromptModeChange, buildExtensionLabel])

  const filteredCommands = React.useMemo(() => {
    if (slashMatch == null) return []
    return listedCommands.filter((c) => c.name.toLowerCase().startsWith(slashMatch))
  }, [slashMatch, listedCommands])

  const popupOpen = slashMatch != null && filteredCommands.length > 0
  const [selectedIdx, setSelectedIdx] = React.useState(0)
  React.useEffect(() => { setSelectedIdx(0) }, [slashMatch])

  const acceptCommand = (cmd: CodingSlashCommand): void => {
    // Insert "/<name> " so the user can immediately type the argument.
    onChange(`/${cmd.name} `)
    // Refocus textarea so they can keep typing.
    queueMicrotask(() => taRef.current?.focus())
  }

  const hasContent = draft.trim().length > 0 || images.length > 0 || files.length > 0
    || replyCount > 0 || contextChips?.some(chip => chip.attached)
  const canSend = !disabled && !stopping && hasContent

  // `/extension` typed here turns Build an extension mode on, as the menu does,
  // and is never sent as a message. A request typed after it is sent once the
  // mode is on: `ready` waits for the mode change, the effect for the render
  // that carries the new draft and mode to `onSubmit`.
  const [typedRequest, setTypedRequest] = React.useState<{ request: string; ready: boolean } | null>(null)
  const submit = (): void => {
    const request = onPromptModeChange ? typedBuildExtensionRequest(draft) : null
    if (request === null || !onPromptModeChange) { onSubmit(); return }
    onChange(request)
    const turnedOn = promptMode === 'extension' ? undefined : onPromptModeChange('extension')
    if (request) {
      setTypedRequest({ request, ready: false })
      void Promise.resolve(turnedOn).catch(() => undefined).then(() => setTypedRequest((current) => current && { ...current, ready: true }))
    }
    taRef.current?.focus()
  }
  React.useEffect(() => {
    if (!typedRequest?.ready) return
    setTypedRequest(null)
    // If the mode did not come on, the request stays in the composer unsent.
    if (promptMode === 'extension' && draft.trim() === typedRequest.request) onSubmit()
  }, [typedRequest, promptMode, draft, onSubmit])

  // Accept either an internal file drag (cate-files / cate-file) or external
  // image files. Returning true tells the dragover handler to claim the event
  // so that ancestor drop zones (e.g. the canvas) don't also process it.
  const acceptsDrag = (e: React.DragEvent): boolean => {
    const types = e.dataTransfer?.types
    if (!types) return false
    return (
      types.includes('application/cate-files') ||
      types.includes('application/cate-file') ||
      types.includes('Files')
    )
  }

  const modelLabel = !models.length
    ? t('agent:modelPicker.connectModel')
    // A chosen model no longer listed keeps its name (Always-On Server Fixes REQ-006 AC5).
    : models.find((m) => m.provider === selectedModel?.provider && m.model === selectedModel?.model)?.label ?? selectedModel?.model ?? t('agent:composer.model.pick')

  // Unpicked falls back to the checked-out worktree — the same default the land
  // step uses — so the pill always shows where the work will actually go.
  const current = worktrees.find((w) => w.isCurrent) ?? worktrees.find((w) => w.isPrimary)
  const target = worktrees.find((w) => w.id === selectedWorktreeId) ?? current
  // The create form needs the repo root. Both call sites already have it, so it
  // comes in as a prop; the primary worktree's path is the same thing and only
  // serves as a fallback.
  const rootPath = rootPathProp ?? worktrees.find((w) => w.isPrimary)?.path ?? ''

  const pickWorktree = (id: string): void => {
    onPickWorktree?.(id)
    setWtAnchor(null)
  }

  const closeWorktreeMenu = (): void => {
    setWtAnchor(null)
    setCreating(false)
  }

  return (
    <div className="flex flex-col">
      {/* Main composer card */}
      <div
        ref={composerCardRef}
        onDragEnter={
          onDrop
            ? (e) => {
                if (!acceptsDrag(e)) return
                e.preventDefault()
                e.stopPropagation()
                setDragOver(true)
              }
            : undefined
        }
        onDragOver={
          onDrop
            ? (e) => {
                if (!acceptsDrag(e)) return
                e.preventDefault()
                e.stopPropagation()
                e.dataTransfer.dropEffect = 'copy'
              }
            : undefined
        }
        onDragLeave={
          onDrop
            ? (e) => {
                // Only clear when leaving the wrapper itself, not when moving between
                // children (relatedTarget would still be inside).
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
                setDragOver(false)
              }
            : undefined
        }
        onDrop={
          onDrop
            ? (e) => {
                if (!acceptsDrag(e)) return
                e.stopPropagation()
                setDragOver(false)
                onDrop(e)
              }
            : undefined
        }
        // Dictation rings this box, not the bare textarea inside it.
        data-dictation-ring-host=""
        className={`group/composer relative z-10 rounded-2xl border bg-surface-2 shadow-[0_6px_20px_-8px_var(--shadow-node)] transition-colors ${
          dragOver ? 'border-agent-light ring-2 ring-agent-light/40' : 'border-subtle'
        }`}
      >
        {popupOpen && (
          <SlashPopup
            commands={filteredCommands}
            selectedIdx={selectedIdx}
            onPick={acceptCommand}
            onHover={setSelectedIdx}
            placement={
              composerCardRef.current
                ? verticalPopoverPosition(composerCardRef.current.getBoundingClientRect(), 6, 240).placement
                : 'above'
            }
          />
        )}
        {replySlot}
        {attachmentSlot}
        {files.length > 0 && <div className="flex flex-wrap gap-1.5 px-2 pt-2" data-testid="file-attachments">{files.map((file, index) => <div key={`${file}-${index}`} className="flex items-center gap-1 pl-2 pr-1.5 py-0.5 rounded-md bg-agent/15 text-primary text-[10px]" title={`Original file: ${file}`}><span className="truncate max-w-[180px]">{file.split(/[\\/]/).pop()}</span><button type="button" aria-label={`Remove ${file.split(/[\\/]/).pop()}`} onClick={() => onRemoveFile?.(index)}><X size={9} /></button></div>)}</div>}
        {fileError && <div role="alert" className="px-3 pt-2 text-xs text-red-500">{fileError}</div>}
        {(onRemoveImage || contextChips) && (
          <ImageChips images={images} onRemove={onRemoveImage ?? (() => {})} contextChips={contextChips} onRemoveContext={onRemoveContextChip} />
        )}
        <div className="flex items-start gap-2 px-3 pt-2.5 pb-1">
          {promptMode && promptMode !== 'extension' && onPromptModeChange && promptModeDetails ? (
            <div className="inline-flex h-5 flex-shrink-0 items-center rounded-md bg-hover text-[10px] text-secondary">
              <Tooltip label={t(`agent:composer.promptMode.${promptMode}.settingsTooltip`)}>
                <button
                  ref={promptModeDetailsBtn}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPromptModeDetailsOpen((open) => !open)}
                  className="flex h-full items-center gap-1 px-1.5 hover:text-primary"
                  aria-label={t(`agent:composer.promptMode.${promptMode}.openSettings`)}
                  aria-expanded={promptModeDetailsOpen}
                >
                  {promptMode === 'plan'
                    ? <ClipboardText size={11} />
                    : promptMode === 'canvas'
                      ? <BoundingBox size={11} />
                      : <GitBranch size={11} />}
                  <span>{t(`agent:composer.promptMode.${promptMode}.label`)}</span>
                  {promptModeStatus && (
                    <span className="text-muted">· {promptModeStatus}</span>
                  )}
                </button>
              </Tooltip>
              <Tooltip label={t('agent:composer.promptMode.removeTooltip')}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPromptModeDetailsOpen(false)
                    void onPromptModeChange(null)
                    taRef.current?.focus()
                  }}
                  className="flex h-full items-center px-1.5 text-muted hover:text-primary"
                  aria-label={t(`agent:composer.promptMode.${promptMode}.remove`)}
                >
                  <X size={9} />
                </button>
              </Tooltip>
              {promptModeDetailsOpen && (
                <NodePopover
                  popoverRef={promptModeDetailsPopover}
                  pos={promptModeDetailsPos}
                  portalTarget={promptModeDetailsPortalTarget}
                  width={220}
                  bodyClassName="p-3"
                >
                  {promptModeDetails}
                </NodePopover>
              )}
            </div>
          ) : promptMode && onPromptModeChange ? (
            <Tooltip label={t('agent:composer.promptMode.removeTooltip')}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  void onPromptModeChange(null)
                  taRef.current?.focus()
                }}
                className="flex h-6 flex-shrink-0 items-center gap-1.5 rounded-md bg-hover px-2 text-[11px] text-secondary hover:bg-hover-strong hover:text-primary"
                aria-label={t(`agent:composer.promptMode.${promptMode}.remove`)}
              >
                {promptMode === 'plan'
                  ? <ClipboardText size={12} />
                  : promptMode === 'canvas'
                    ? <BoundingBox size={12} />
                    : promptMode === 'extension'
                      ? <PuzzlePiece size={12} />
                      : <GitBranch size={12} />}
                <span>{t(`agent:composer.promptMode.${promptMode}.label`)}</span>
                <X size={10} className="text-muted" />
              </button>
            </Tooltip>
          ) : null}
          <textarea
            ref={taRef}
            data-chat-composer-input
            data-testid="chat-composer-input"
            rows={1}
            value={draft}
            onChange={(e) => onChange(e.target.value)}
            onPaste={onPaste}
            onKeyDown={(e) => {
              const isEnter = e.key === 'Enter' || e.code === 'NumpadEnter'
              if (isEnter && (e.defaultPrevented || e.nativeEvent.isComposing)) return
              if (isEnter && e.shiftKey) {
                e.preventDefault()
                const input = e.currentTarget
                // Insert through Chromium's editor so the newline is undoable.
                if (!input.ownerDocument.execCommand?.('insertText', false, '\n')) {
                  input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end')
                  onChange(input.value)
                }
                return
              }
              if (popupOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setSelectedIdx((i) => Math.min(i + 1, filteredCommands.length - 1))
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setSelectedIdx((i) => Math.max(i - 1, 0))
                  return
                }
                if (isEnter || e.key === 'Tab') {
                  e.preventDefault()
                  acceptCommand(filteredCommands[selectedIdx])
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  onChange('')
                  return
                }
              }
              if (isEnter) {
                e.preventDefault()
                if (canSend) submit()
              } else if (e.key === 'Escape') {
                // With no slash popup open, Escape releases focus — the sidebar
                // composer holds focus across the whole view, so there has to be a
                // way out that isn't a mouse click.
                taRef.current?.blur()
              }
            }}
            disabled={disabled || compactionActive}
            placeholder={
              compactionActive
                ? t('agent:composer.compact.active')
                : replyCount > 0
                  ? t('chat:replies.anythingElse')
                  : placeholderOverride ?? (running ? t('agent:composer.placeholder.steer') : t('agent:composer.placeholder.message'))
            }
            className="block min-w-0 flex-1 resize-none bg-transparent p-0 text-sm leading-snug text-primary outline-none placeholder:text-muted disabled:opacity-50 no-scrollbar"
            style={{ maxHeight: MAX_HEIGHT }}
          />
        </div>
        <div className={`relative flex items-center gap-1 px-1.5 pb-1.5${compact ? ' flex-wrap' : ''}`}>
          {onPickModel && (
            <>
              <PillButton
                picker="model"
                ref={modelPillRef}
                open={modelOpen}
                // Room for "<model> · <how it's paid>" in full; the name truncates first when the row is narrow.
                className={`min-w-0 max-w-[340px] transition-opacity duration-150 ${hasMessages && !modelOpen ? 'opacity-0 group-hover/composer:opacity-100 group-focus-within/composer:opacity-100' : ''}`}
                title={modelTitle ?? t('agent:composer.model.title')}
                onClick={() => {
                  // Refresh on open, not on mount: a provider signed in since the
                  // composer mounted should show up without reopening the panel.
                  if (!modelOpen) onModelMenuOpen?.()
                  setModelOpen(!modelOpen)
                }}
              >
                <ModelLabel model={selectedModel ? models.find(m=>m.provider===selectedModel.provider&&m.model===selectedModel.model) : undefined} fallback={modelLabel} hidePayment={compact}/>
              </PillButton>
              {modelOpen && modelPos && modelPortalTarget && createPortal(
                <ModelPickerDropdown
                  models={models}
                  selected={selectedModel}
                  triggerRef={modelPillRef}
                  className="w-[280px] max-h-[320px]"
                  style={{
                    position: 'fixed',
                    top: modelPos.top,
                    left: modelPos.left,
                    width: 280,
                    transform: modelPos.placement === 'above' ? 'translateY(-100%)' : undefined,
                    zIndex: 9999,
                  }}
                  onPick={(m) => {
                    onPickModel(m)
                    setModelOpen(false)
                  }}
                  onClose={() => setModelOpen(false)}
                  onManage={
                    onManageModels
                      ? () => {
                          setModelOpen(false)
                          onManageModels()
                        }
                      : undefined
                  }
                />,
                modelPortalTarget,
              )}
            </>
          )}
          {onAddImage && <ImageAttachButton onPick={onAddImage} />}
          {onPickThinkingLevel && <ThinkingLevelPicker levels={availableThinkingLevels} level={thinkingLevel} onChange={onPickThinkingLevel} />}
          {onPromptModeChange && (
            <div className="relative flex items-center">
              <Tooltip label={t('agent:composer.promptMode.addTooltip')} placement="top">
                <button
                  ref={promptModeBtn}
                  type="button"
                  onClick={() => setPromptModeOpen((open) => !open)}
                  className={`p-1.5 rounded-md transition-colors ${
                    promptModeOpen ? 'bg-hover text-primary' : 'text-primary/80 hover:bg-hover'
                  }`}
                  aria-label={t('agent:composer.promptMode.add')}
                  aria-expanded={promptModeOpen}
                >
                  <Plus size={13} />
                </button>
              </Tooltip>
              {promptModeOpen && (
                <NodePopover
                  popoverRef={promptModeMenu}
                  pos={promptModePos}
                  portalTarget={promptModePortalTarget}
                  width={220}
                  bodyClassName="max-h-[340px] overflow-y-auto no-scrollbar p-1.5"
                >
                  <div role="listbox">
                    <div className="px-2 pt-1 pb-1.5 text-[10px] leading-tight text-muted">{t('agent:composer.promptMode.heading')}</div>
                    <MenuRow
                      selected={promptMode === 'plan'}
                      onClick={() => {
                        void onPromptModeChange(promptMode === 'plan' ? null : 'plan')
                        setPromptModeOpen(false)
                      }}
                    >
                      <ClipboardText size={13} className="flex-shrink-0 text-muted" />
                      <span className="flex-1">
                        <span className="block text-[12px]">{t('agent:composer.promptMode.plan.label')}</span>
                        <span className="block text-[10px] text-muted">{t('agent:composer.promptMode.plan.description')}</span>
                      </span>
                    </MenuRow>
                    <MenuRow
                      selected={promptMode === 'canvas'}
                      onClick={() => {
                        void onPromptModeChange(promptMode === 'canvas' ? null : 'canvas')
                        setPromptModeOpen(false)
                      }}
                    >
                      <BoundingBox size={13} className="flex-shrink-0 text-muted" />
                      <span className="flex-1">
                        <span className="block text-[12px]">{t('agent:composer.promptMode.canvas.label')}</span>
                        <span className="block text-[10px] text-muted">{t('agent:composer.promptMode.canvas.description')}</span>
                      </span>
                    </MenuRow>
                    <MenuRow
                      selected={promptMode === 'orchestrate'}
                      onClick={() => {
                        void onPromptModeChange(promptMode === 'orchestrate' ? null : 'orchestrate')
                        setPromptModeOpen(false)
                      }}
                    >
                      <GitBranch size={13} className="flex-shrink-0 text-muted" />
                      <span className="flex-1">
                        <span className="block text-[12px]">{t('agent:composer.promptMode.orchestrate.label')}</span>
                        <span className="block text-[10px] text-muted">{t('agent:composer.promptMode.orchestrate.description')}</span>
                      </span>
                    </MenuRow>
                    <MenuRow
                      selected={promptMode === 'extension'}
                      onClick={() => {
                        void onPromptModeChange(promptMode === 'extension' ? null : 'extension')
                        setPromptModeOpen(false)
                      }}
                    >
                      <PuzzlePiece size={13} className="flex-shrink-0 text-muted" />
                      <span className="flex-1">
                        <span className="block text-[12px]">{t('agent:composer.promptMode.extension.label')}</span>
                        <span className="block text-[10px] text-muted">{t('agent:composer.promptMode.extension.description')}</span>
                      </span>
                    </MenuRow>
                  </div>
                </NodePopover>
              )}
            </div>
          )}
          {onManualCompact && onToggleAutoCompaction && (
            <CompactButton
              onManualCompact={onManualCompact}
              onToggleAutoCompaction={onToggleAutoCompaction}
              autoCompactionEnabled={autoCompactionEnabled}
              compactionActive={compactionActive}
            />
          )}
          <div className="flex-1" />
          {dictation && <ComposerDictation textareaRef={taRef} disabled={disabled} />}
          {compactionActive && !stopping ? (
            <div
              title={t('agent:composer.compact.active')}
              className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full border border-strong text-secondary opacity-60"
            >
              <Spinner size={15} weight="bold" className="animate-spin" />
            </div>
          ) : (
            <>
              {/* Steerable surfaces fold Stop into the send button: with a draft
                  typed, sending steers the running agent, so Stop only appears
                  when there is nothing to send. Surfaces that cannot steer show
                  Stop as its own control, otherwise a run with a half-typed
                  message would be unstoppable. */}
              {running && (stopping || !canSteer || !canSend) && (
                <Tooltip label={stopping ? t('agent:composer.run.stopping') : t('agent:composer.run.stopTooltip')}>
                  <button
                    type="button"
                    onClick={onStop}
                    disabled={stopping}
                    aria-label={stopping ? t('agent:composer.run.stopping') : t('agent:composer.run.stop')}
                    className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full border border-strong bg-transparent text-secondary hover:text-red-400 hover:bg-hover-strong active:scale-[0.92] transition-all duration-100"
                  >
                    {stopping ? <Spinner size={13} className="animate-spin" /> : <Stop size={13} weight="fill" />}
                  </button>
                </Tooltip>
              )}
              {!stopping && (!running || !canSteer || canSend) && (
                <Tooltip label={running && canSteer ? t('agent:composer.run.steer') : t('agent:composer.run.send')}>
                  <button
                    type="button"
                    onClick={submit}
                    disabled={!canSend}
                    aria-label={running && canSteer ? t('agent:composer.run.steer') : t('agent:composer.run.send')}
                    className={`${replyCount > 0 ? 'h-8 gap-1.5 pl-3.5 pr-3 text-[12px] font-semibold text-primary' : 'w-8 h-8 justify-center text-secondary'} flex-shrink-0 flex items-center rounded-full border border-strong bg-transparent hover:text-primary hover:bg-hover-strong active:scale-[0.92] transition-all duration-100 disabled:opacity-30`}
                  >
                    {replyCount > 0 && <span>{t('chat:replies.send', { count: replyCount })}</span>}
                    <ArrowUp size={15} />
                  </button>
                </Tooltip>
              )}
            </>
          )}
        </div>
      </div>

      {/* Worktree selector: a lower card tucked under the composer, sticking out
          below. The run branches off this worktree and lands back into it. */}
      {onPickWorktree && (
        <div className="relative z-0 mx-2 -mt-3 rounded-b-xl border border-t-0 border-subtle bg-surface-1 px-2 pt-5 pb-1.5">
          <PillButton
            picker="worktree"
            ref={wtBtn}
            open={!!wtAnchor}
            title={worktreeTitle ?? t('agent:composer.worktree.title')}
            onClick={() => (wtAnchor ? closeWorktreeMenu() : setWtAnchor(wtBtn.current?.getBoundingClientRect() ?? null))}
          >
            <span
              className="w-2 h-2 flex-shrink-0 rounded-full"
              style={{ backgroundColor: target?.color || 'var(--text-muted)' }}
            />
            <span className="truncate">{worktreeLabel(target, t('agent:composer.worktree.unnamed'))}</span>
          </PillButton>
        </div>
      )}

      {onPickWorktree && wtAnchor && (
        <AnchoredMenu
          pos={{
            left: Math.max(8, Math.min(wtAnchor.left, window.innerWidth - 268)),
            ...verticalPopoverPosition(wtAnchor, 6, 340),
          }}
          width={260}
          onClose={closeWorktreeMenu}
          triggerRef={wtBtn}
        >
          {creating && onCreateWorktree ? (
            <CreateWorktreeForm
              defaultBaseBranch={current?.branch ?? ''}
              rootPath={rootPath}
              inlinePicker
              flat
              onSubmit={async (name, baseRef) => {
                const id = await onCreateWorktree(name, baseRef || undefined)
                if (id) pickWorktree(id)
                closeWorktreeMenu()
              }}
              onCheckoutPr={async (pr: PrListItem) => {
                const id = await onCheckoutPr?.(pr)
                if (id) pickWorktree(id)
                closeWorktreeMenu()
              }}
              onCancel={() => setCreating(false)}
            />
          ) : (
            <>
              <div className="px-2 pt-1 pb-1.5 text-[10px] leading-tight text-muted">{worktreeMenuHeading ?? t('agent:composer.worktree.menuHeading')}</div>
              {worktrees.length === 0 && <div className="px-2 py-3 text-center text-[11px] text-muted">{t('agent:composer.worktree.empty')}</div>}
              {worktrees.map((w) => (
                <MenuRow key={w.id} selected={w.id === target?.id} onClick={() => pickWorktree(w.id)}>
                  <span
                    className="w-2 h-2 flex-shrink-0 rounded-full"
                    style={{ backgroundColor: w.color || 'var(--text-muted)' }}
                  />
                  <span className="flex-1 truncate">{worktreeLabel(w, t('agent:composer.worktree.unnamed'))}</span>
                  {w.isPrimary && <span className="text-[10px] text-muted">{t('agent:composer.worktree.base')}</span>}
                </MenuRow>
              ))}
              {onCreateWorktree && (
                <>
                  <div className="my-1 h-px bg-surface-5 mx-1" />
                  <MenuRow selected={false} onClick={() => setCreating(true)}>
                    <Plus size={12} className="flex-shrink-0 text-muted" />
                    <span className="flex-1 truncate">{t('agent:composer.worktree.create')}</span>
                  </MenuRow>
                </>
              )}
            </>
          )}
        </AnchoredMenu>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Compact button — popover with confirm + auto-compact toggle.
// -----------------------------------------------------------------------------

function CompactButton({
  onManualCompact,
  onToggleAutoCompaction,
  autoCompactionEnabled,
  compactionActive,
}: {
  onManualCompact: () => void
  onToggleAutoCompaction: () => void
  autoCompactionEnabled: boolean
  compactionActive: boolean
}) {
  const t = useT()
  const btnRef = React.useRef<HTMLButtonElement>(null)
  const { open, setOpen, popoverRef, pos, portalTarget } = useNodePopover(
    btnRef,
    (r) => {
      const popW = 200
      let left = r.left
      if (left + popW > window.innerWidth - 8) left = window.innerWidth - popW - 8
      return { left, gap: 6 }
    },
  )
  return (
    <>
      <Tooltip label={t('agent:composer.compact.label')} placement="top">
        <button
          ref={btnRef}
          onClick={() => setOpen((v) => !v)}
          disabled={compactionActive}
          className={`p-1.5 rounded-md hover:bg-hover disabled:opacity-50 ${
            autoCompactionEnabled ? 'text-primary/80' : 'text-muted/50'
          }`}
          aria-label={t('agent:composer.compact.label')}
        >
          <ArrowsClockwise size={12} className={compactionActive ? 'animate-spin' : ''} />
        </button>
      </Tooltip>
      {open && (
        <NodePopover
          popoverRef={popoverRef}
          pos={pos}
          portalTarget={portalTarget}
          width={200}
          bodyClassName="overflow-hidden"
        >
          <button
            onClick={() => { setOpen(false); onManualCompact() }}
            disabled={compactionActive}
            className="w-full text-left px-3 py-2 text-[12px] text-primary hover:bg-hover disabled:opacity-50"
          >
            {t('agent:composer.compact.now')}
          </button>
          <div className="border-t border-subtle">
            <button
              onClick={() => onToggleAutoCompaction()}
              className="w-full flex items-center justify-between px-3 py-2 text-[12px] text-primary hover:bg-hover"
            >
              <span>{t('agent:composer.compact.auto')}</span>
              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                autoCompactionEnabled ? 'bg-agent/20 text-agent-light' : 'bg-hover text-muted'
              }`}>
                {autoCompactionEnabled ? t('agent:composer.compact.on') : t('agent:composer.compact.off')}
              </span>
            </button>
          </div>
        </NodePopover>
      )}
    </>
  )
}

// -----------------------------------------------------------------------------
// Slash command popup
// -----------------------------------------------------------------------------

const SOURCE_COLOR: Record<CodingSlashCommand['source'], string> = {
  skill: 'text-agent-light bg-agent/10',
  prompt: 'text-muted bg-hover',
  extension: 'text-muted bg-hover',
}

function SlashPopup({
  commands,
  selectedIdx,
  onPick,
  onHover,
  placement,
}: {
  commands: CodingSlashCommand[]
  selectedIdx: number
  onPick: (cmd: CodingSlashCommand) => void
  onHover: (idx: number) => void
  placement: 'above' | 'below'
}) {
  const t = useT()
  return (
    <div
      data-placement={placement}
      className={`absolute left-0 right-0 max-h-[240px] overflow-y-auto rounded-xl border border-strong bg-surface-4/98 backdrop-blur-xl shadow-[0_12px_32px_var(--shadow-node)] z-20 ${
        placement === 'above' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
      }`}
    >
      {commands.map((cmd, i) => {
        const active = i === selectedIdx
        return (
          <button
            key={`${cmd.source}-${cmd.name}`}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => { e.preventDefault(); onPick(cmd) }}
            className={`w-full text-left px-3 py-2 flex items-start gap-2 ${
              active ? 'bg-hover-strong' : 'hover:bg-hover'
            }`}
          >
            <span className={`shrink-0 mt-[1px] px-1.5 py-[1px] rounded text-[9px] uppercase tracking-wider font-semibold ${SOURCE_COLOR[cmd.source]}`}>
              {t(`agent:composer.slash.source.${cmd.source}`)}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-[12.5px] text-primary font-mono truncate">/{cmd.name}</div>
              {cmd.description && (
                <div className="text-[11px] text-muted truncate">{cmd.description}</div>
              )}
            </div>
          </button>
        )
      })}
    </div>
  )
}
