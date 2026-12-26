import { SetupCardRow } from './SetupCard'
import { ToolApprovalCard } from './ToolApprovalCard'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { SnapshotCard } from './cards/SnapshotCard'
import { GoalEvent } from './cards/GoalEvent'
import { ReturnCard } from './cards/ReturnCard'
import { CloseLine } from './cards/CloseLine'
import { SpawnCard } from './cards/SpawnCard'
import { FinishedRow } from './voice/FinishedRow'
import { SkippedLine } from './voice/SkippedLine'
// =============================================================================
// ChatMessageRow — renders a single chat message (user / assistant / system /
// tool). Dispatches tool messages to the right card (subagent, plan, generic).
//
// Wrapped in React.memo: ChatThread re-renders on every streaming token, but
// only the streaming assistant row (and any trailing shimmer rows) actually
// change identity — memo lets the rest skip re-rendering.
// =============================================================================

import { ChatErrorCard } from './ChatErrorCard'
import { agentErrorCode, agentErrorText, showsFailureCard } from '../../shared/agentErrorMessage'
import React, { createContext, memo, useContext, useMemo, useState } from 'react'
import { Copy } from '@phosphor-icons/react'
import { Tooltip } from '../../renderer/ui/Tooltip'
import {
  blockForToken,
  CONTEXT_TOKEN_PATTERN,
  parseContextToken,
  parsePromptedText,
  type ContextBlock,
  type ContextEnvelope,
  contextKindText,
} from '../../shared/contextCapture'
import { ContextPill } from './ContextChip'
import { useRenderCount } from '../../renderer/lib/perf/perfClient'
import type { CodingMessage, UserMessage } from './codingStore'
import { Markdown, CursorBlink } from './ChatMarkdown'
import { quoteParts, splitQuoteBlocks } from './replyCards'
import { QUOTE_JUMP_EVENT } from './ReplyThreadMarks'
import { SourceLabel } from './ReplyCardList'
import { ToolCard, AskUserToolView } from './ChatToolCard'
import { WorkspaceToolCard, WORKSPACE_TOOL_CARD_NAMES } from './ChatWorkspaceToolCard'
import { WebSearchCard } from './ChatWebSearchCard'
import { CanvasToolCard } from './ChatCanvasCard'
import { isCanvasTool } from './canvasActivity'
import { PanelToolCard, isPanelCardTool } from './ChatPanelToolCard'
import { webSearchCall, workspaceSearchCall } from './searchActivity'
import { SubagentCard } from './ChatSubagentCard'
import { PlanReadyCard } from './ChatPlanCard'
import { ExtensionInstallCard } from './ExtensionInstallCard'
import { opensIntoReadyCard, EXTENSION_ITEM_CARD_TOOLS } from './ExtensionItemLinkCard'
import { ShowTargetCard } from './ShowTargetCard'
import { CodingAgentCard } from './ChatCodingAgentCard'
import {
  ORCHESTRATION_TOOL_NAMES,
  OrchestrationToolCard,
} from './ChatOrchestrationToolCard'
import { formatTime } from './chatShared'
import { ActivityRow } from './ActivityRow'
import { MediaFramesRow } from './MediaFramesRow'
import { SlideImagesRow } from './SlideImagesRow'
import { FrameThumbnail } from './FrameThumbnail'
import { openActivityFile, useActivityContext } from './activityNavigation'
import type { AppKey } from '../../shared/i18n'
import { useT } from '../../renderer/i18n'

interface MessageRowProps {
  msg: CodingMessage
  shimmer?: boolean
  onEditResend?: (text: string) => void
  onImplementPlan?: () => void
  onRefinePlan?: (text: string) => void
  onClearAndImplement?: () => void
  isLast?: boolean
  showModelTag?: boolean
  isCurrentTurn?: boolean
  agentRunning?: boolean
  /** The thought already shows in the work run above this message. */
  hideThinking?: boolean
}

export const MessageRow = memo(function MessageRow({
  msg,
  shimmer,
  onImplementPlan,
  onRefinePlan,
  onClearAndImplement,
  isLast,
  showModelTag,
  isCurrentTurn,
  agentRunning,
  hideThinking,
}: MessageRowProps) {
  useRenderCount('MessageRow')
  const t = useT()
  const hostPanel = useContext(ThreadPanelContext)
  const approval = useInterruptStore(state => msg.type === 'tool' && !!msg.toolCallId && !msg.externalTool
    ? state.pending.find(record => record.state === 'pending' && 'toolApproval' in record.payload
      && record.payload.toolApproval.callId === msg.toolCallId && (!hostPanel || record.askerPanelId === hostPanel || record.surfaceId === hostPanel))
    : undefined)
  if (approval) return <ToolApprovalCard record={approval} />
  if (msg.type === 'event') {
    if (msg.event.kind === 'spawn') return null
    if (msg.event.kind === 'goal') return <GoalEvent event={msg.event} />
    if (msg.event.kind === 'return') return <ReturnCard event={msg.event} />
    if (msg.event.kind === 'close') return <CloseLine event={msg.event} />
    // Voice view rows (Voice Build Spec C-16, C-17). "+ context" is a mark on
    // its message, not a row of its own.
    if (msg.event.kind === 'voice-skip') return <SkippedLine toolName={msg.event.toolName} />
    if (msg.event.kind === 'voice-finished') return <FinishedRow durationMs={msg.event.durationMs} />
    if (msg.event.kind === 'voice-context') return null
    if (msg.event.kind === 'image-paths') return null
    if (msg.event.kind === 'failure') return null
    return <SnapshotCard event={msg.event} />
  }
  if (msg.type === 'user') {
    return <UserRow id={msg.id} text={msg.text} createdAt={msg.createdAt} voiceContext={msg.voiceContext} transcribing={msg.transcribing} delivery={msg.delivery} images={msg.images} />
  }
  if (msg.type === 'assistant') {
    return (
      <div className={`text-[13.5px] text-primary leading-relaxed space-y-1.5 cate-fade-in ${shimmer && !msg.thinking ? 'cate-notif-pulse' : ''}`}>
        {msg.thinking && !hideThinking && <ThinkingBlock text={msg.thinking} streaming={msg.streaming && !msg.text} />}
        <div>
          <Markdown text={msg.text} streaming={msg.streaming} />
          {msg.streaming && !msg.text && msg.thinking ? null : msg.streaming && <CursorBlink />}
        </div>
        {!msg.streaming && showModelTag && msg.stopReason === 'stop' && !(agentRunning && isCurrentTurn) && (
          <div className="flex items-center gap-0.5 text-muted">
            <Tooltip label={t('chat:message.copy')}>
              <button
                onClick={() => { void navigator.clipboard.writeText(msg.text) }}
                aria-label={t('chat:message.copy')}
                className="p-1 rounded-md hover:text-primary hover:bg-hover-strong"
              >
                <Copy size={11} />
              </button>
            </Tooltip>
            {(msg.model || msg.createdAt) && (
              <span className="text-[10.5px] text-muted ml-1">
                {msg.model}
                {msg.model && msg.createdAt ? ' · ' : ''}
                {msg.createdAt ? formatTime(msg.createdAt) : ''}
              </span>
            )}
          </div>
        )}
      </div>
    )
  }
  if (msg.type === 'system') {
    if (msg.kind === 'error') return <ErrorNotice text={msg.text} id={msg.id} model={msg.failingModel} failureCode={msg.failureCode} place={msg.failurePlace} />
    const tone = msg.kind === 'warning' ? 'text-warning' : 'text-muted'
    return <div className={`text-center text-[11px] italic whitespace-pre-wrap break-words select-text cursor-text ${tone}`}>{msg.text}</div>
  }
  if (msg.type === 'tool' && msg.name === 'external_tools_propose') {
    const proposal = (msg.args as { proposal?: { name?: unknown } } | undefined)?.proposal
    return <SetupCardRow key={msg.toolCallId} callId={msg.toolCallId} result={msg.result}
      awaitingResult={agentRunning && (msg.status === 'pending' || msg.status === 'running')}
      service={typeof proposal?.name === 'string' ? proposal.name : undefined} />
  }
  if (msg.type === 'tool' && msg.name === 'spawn_agent') return <SpawnCard msg={msg} />
  if (msg.type === 'tool' && msg.name === 'subagent') {
    return <SubagentCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && msg.name === 'ask_user') {
    return <AskUserToolView msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && msg.name === 'plan_complete') {
    return (
      <PlanReadyCard
        msg={msg}
        onImplement={onImplementPlan}
        onRefine={onRefinePlan}
        onClearAndImplement={onClearAndImplement}
        stale={!isLast}
      />
    )
  }
  if (msg.type === 'tool' && msg.name === 'create_coding_agent') {
    return <CodingAgentCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && ORCHESTRATION_TOOL_NAMES.has(msg.name)) {
    return <OrchestrationToolCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && msg.name === 'extension_add') {
    return <ExtensionInstallCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && (EXTENSION_ITEM_CARD_TOOLS.has(msg.name) || (msg.name === 'show_target' && !!msg.args && typeof msg.args === 'object' && 'kind' in msg.args && msg.args.kind === 'extension'))) {
    return opensIntoReadyCard(msg) ? null : <ToolCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && msg.name === 'show_target') return <ShowTargetCard msg={msg} shimmer={shimmer} />
  // Video Support REQ-025: the agent's frames show as thumbnails under their row.
  if (msg.type === 'tool' && msg.name === 'media_frame') return <MediaFramesRow msg={msg} shimmer={shimmer} />
  // PPTX Presentations REQ-017: the agent's rendered slides show as thumbnails under their row.
  if (msg.type === 'tool' && msg.name === 'pptx_render') return <SlideImagesRow msg={msg} shimmer={shimmer} />
  if (msg.type === 'tool' && isCanvasTool(msg.name)) {
    return <CanvasToolCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && isPanelCardTool(msg.name)) {
    return <PanelToolCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && webSearchCall(msg.name, msg.args)) {
    return <WebSearchCard msg={msg} shimmer={shimmer} />
  }
  if (msg.type === 'tool' && (WORKSPACE_TOOL_CARD_NAMES.has(msg.name) || workspaceSearchCall(msg.name, msg.args))) {
    return <WorkspaceToolCard msg={msg} shimmer={shimmer} />
  }
  return <ToolCard msg={msg} shimmer={shimmer} />
})

/**
 * A sent user message (REQ-037). The stored text is the prompted text — the
 * typed text followed by any context blocks — so the row strips every
 * trailing block and renders each token as a pill: attached when a block
 * matches it, "text only" otherwise. This holds live and after a reload,
 * because both paths carry the same string. Copy message copies the typed
 * text (tokens as text), never the blocks (AC5).
 */
const STEERING_DELIVERY_KEYS: Record<NonNullable<UserMessage['delivery']>, { label: AppKey; hint: AppKey }> = {
  sending: { label: 'chat:message.delivery.sending.label', hint: 'chat:message.delivery.sending.hint' },
  queued: { label: 'chat:message.delivery.queued.label', hint: 'chat:message.delivery.queued.hint' },
  delivered: { label: 'chat:message.delivery.delivered.label', hint: 'chat:message.delivery.delivered.hint' },
  cancelled: { label: 'chat:message.delivery.cancelled.label', hint: 'chat:message.delivery.cancelled.hint' },
  failed: { label: 'chat:message.delivery.failed.label', hint: 'chat:message.delivery.failed.hint' },
}

/** A frame's time from its file name (`… 0-14-32.png`, or a numbered copy). */
export function frameTimeFromName(path: string | undefined): string | undefined {
  const match = path && /(\d+)-(\d{2})-(\d{2})(?: \d+)?\.png$/i.exec(path)
  // One time format everywhere (DGAP-017): m:ss, with hours only when there are any.
  if (!match) return undefined
  return Number(match[1]) > 0 ? `${Number(match[1])}:${match[2]}:${match[3]}` : `${Number(match[2])}:${match[3]}`
}

/** Video Support REQ-028 (Build Spec C-14): the images sent with a message, as
 *  132 px thumbnails under the bubble. One with a file opens it; one without
 *  is a plain picture; data that won't decode is left out. */
function SentImages({ images }: { images: NonNullable<UserMessage['images']> }) {
  const t = useT()
  const context = useActivityContext()
  const shown = images.filter(image => image.data && image.mimeType.startsWith('image/'))
  if (!shown.length) return null
  return (
    <div data-sent-images className="flex flex-wrap items-start justify-end gap-[6px]" style={{ marginTop: 2 }}>
      {shown.map((image, index) => {
        const path = image.path
        return (
          <FrameThumbnail
            key={`${index}:${path ?? image.data.slice(0, 32)}`}
            source={{ dataUrl: `data:${image.mimeType};base64,${image.data}` }}
            width={132}
            timeLabel={frameTimeFromName(path)}
            label={image.fileName ?? t('chat:message.sentImage')}
            onOpen={path && context ? () => { void openActivityFile(context, path).catch(() => undefined) } : undefined}
          />
        )
      })}
    </div>
  )
}

function UserRow({ id, text, createdAt, voiceContext, transcribing, delivery, images }: Pick<UserMessage, 'id' | 'text' | 'createdAt' | 'voiceContext' | 'transcribing' | 'delivery' | 'images'>) {
  const t = useT()
  const { typed, blocks } = useMemo(() => parsePromptedText(text), [text])
  const hostPanelId = useContext(ThreadPanelContext)
  const content = useMemo(() => renderWithQuotes(id, typed, blocks, t('chat:replies.quoteLink'), t('chat:replies.generalComments'), hostPanelId), [id, typed, blocks, t, hostPanelId])
  return (
    <div className="flex flex-col items-end gap-1">
      <div className={`max-w-[85%] px-3.5 py-2 rounded-2xl rounded-br-md bg-hover-strong ${transcribing ? 'voice-transcribing' : 'text-primary'} text-[13px] whitespace-pre-wrap break-words select-text cursor-text`} data-testid="user-message-text" data-voice-transcribing={transcribing ? '' : undefined}>
        {content}
      </div>
      {images && images.length > 0 && <SentImages images={images} />}
      {!transcribing && <div data-testid="user-message-meta" className="flex items-center gap-0.5 text-muted">
        {delivery && <Tooltip label={t(STEERING_DELIVERY_KEYS[delivery].hint)} wrap>
          <span role="status" aria-live="polite" aria-atomic="true" data-steering-delivery={delivery}
            className="text-[10.5px] text-muted mr-1 rounded-full border border-subtle px-1.5 py-0.5"
            title={t(STEERING_DELIVERY_KEYS[delivery].hint)}>
            {t(STEERING_DELIVERY_KEYS[delivery].label)}
          </span>
        </Tooltip>}
        {voiceContext && <span className="voice-context-marker mr-1" data-voice-context-marker>{t('chat:message.voiceContext')}</span>}
        <Tooltip label={t('chat:message.copy')}>
          <button
            onClick={() => { void navigator.clipboard.writeText(typed) }}
            aria-label={t('chat:message.copy')}
            className="p-1 rounded-md hover:text-primary hover:bg-hover-strong"
          >
            <Copy size={11} />
          </button>
        </Tooltip>
        {createdAt && (
          <span className="text-[10.5px] text-muted/70 ml-1">{formatTime(createdAt)}</span>
        )}
      </div>}
    </div>
  )
}

/** The Pi panel a thread is shown in, so a sent quote of this same chat
 *  shows as a plain Pi quote rather than as a source from another window. */
export const ThreadPanelContext = createContext<string | undefined>(undefined)

const QUOTE_BADGE = 'w-[15px] h-[15px] flex-shrink-0 flex items-center justify-center rounded-full bg-agent text-[var(--text-on-accent)] text-[9px] font-bold'
const QUOTE_TEXT = 'border-l-2 border-strong pl-2 text-[12px] leading-snug text-secondary whitespace-pre-wrap break-words'

/** Smart Agent Replies: `>` quote blocks show as numbered quotes. A Pi quote
 *  jumps to its passage; a quote from another window shows its source label,
 *  which opens that panel. The rest renders as before. */
function renderWithQuotes(messageId: string, typed: string, blocks: ContextBlock[], linkLabel: string, generalCommentsLabel: string, hostPanelId?: string): React.ReactNode {
  const segments = splitQuoteBlocks(typed)
  if (segments.every((segment) => segment.kind === 'text')) return renderWithPills(typed, blocks)
  return (
    <div className="flex flex-col gap-2 whitespace-normal">
      {segments.map((segment, i) => {
        if (segment.kind === 'text') return <div key={i} className="whitespace-pre-wrap">{renderWithPills(segment.text, blocks)}</div>
        if (segment.kind === 'generalComments') return (
          <div key={i} className="flex flex-col gap-1.5">
            <hr className="m-0 w-full border-0 border-t border-strong" />
            <span className="text-[11px] font-medium text-secondary">{generalCommentsLabel}</span>
          </div>
        )
        const { body, attribution } = quoteParts(segment.text)
        const found = attribution ? sourceOfQuote(attribution, blocks) : null
        const panel = found?.rendering.panel
        const source = panel?.type === 'cateAgent' && panel.id === hostPanelId ? null : found
        if (source) {
          return (
            <div key={i} data-reply-quote={segment.index} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 min-w-0">
                <span className={QUOTE_BADGE}>{segment.index}</span>
                <SourceLabel source={source} />
              </div>
              {body && <div className={source.rendering.panel?.type === 'editor' || source.rendering.panel?.type === 'terminal' ? `${QUOTE_TEXT} font-mono !text-[11px]` : QUOTE_TEXT}>{body}</div>}
            </div>
          )
        }
        return (
          <Tooltip key={i} label={linkLabel}>
            <button  type="button" aria-label={linkLabel} data-reply-quote={segment.index}
              onClick={(event) => event.currentTarget.dispatchEvent(new CustomEvent(QUOTE_JUMP_EVENT, { bubbles: true, detail: { text: body, messageId } }))}
              className="flex items-start gap-2 text-left cursor-pointer select-text">
              <span className={`mt-0.5 ${QUOTE_BADGE}`}>{segment.index}</span>
              <span className="flex-1 min-w-0 flex flex-col items-start gap-1">
                <span className={`${QUOTE_TEXT} hover:text-primary`}>{body}</span>
                {attribution && !found && <span className="text-[11px]">{renderWithPills(attribution, blocks)}</span>}
              </span>
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}

function sourceOfQuote(text: string, blocks: ContextBlock[]): ContextEnvelope | null {
  for (const match of text.matchAll(CONTEXT_TOKEN_PATTERN)) {
    const parsed = parseContextToken(match[0])
    const block = parsed ? blockForToken(parsed, blocks) : null
    if (block) return block.envelope
  }
  return null
}

/** The typed text with every well-formed token replaced by a pill. Text that
 *  merely resembles a token but does not parse stays as typed (AC6). */
function renderWithPills(typed: string, blocks: ContextBlock[]): React.ReactNode {
  if (!typed.includes('@context[')) return typed
  const parts: React.ReactNode[] = []
  let last = 0
  for (const match of typed.matchAll(CONTEXT_TOKEN_PATTERN)) {
    const parsed = parseContextToken(match[0])
    if (!parsed) continue
    const index = match.index ?? 0
    if (index > last) parts.push(typed.slice(last, index))
    const block = blockForToken(parsed, blocks)
    parts.push(<ContextPill key={`${index}:${match[0]}`} envelope={block?.envelope ?? null} kind={contextKindText(parsed.kind, block?.envelope)} label={parsed.label} />)
    last = index + match[0].length
  }
  if (parts.length === 0) return typed
  if (last < typed.length) parts.push(typed.slice(last))
  return parts
}

/** An error from the agent or the app: one summary line, raw text on expand. */
function ErrorNotice({ text, id, model, failureCode, place }: {
  text: string
  id: string
  model?: import('../../shared/types').CateAgentModelRef
  failureCode?: import('../../shared/agentErrorMessage').AgentErrorCode
  place?: import('../../shared/modelServerPlace').FailurePlace
}) {
  const code = failureCode && failureCode !== 'generic' ? failureCode : agentErrorCode(text)
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const summary = code === 'generic' ? t('agent:failureNotice.unknown') : agentErrorText(code)
  if (showsFailureCard(code, !!model)) return <>
    <ChatErrorCard code={code} id={id} model={model} place={place} />
    {code !== 'connectionDropped' && text && text !== agentErrorText(code) && <details className="mt-1 text-[11px] text-muted">
      <summary className="cursor-pointer">{t('agent:failureNotice.technicalDetails')}</summary>
      <pre className="activity-detail whitespace-pre-wrap break-words select-text max-h-[280px] overflow-auto">{text}</pre>
    </details>}
  </>
  return (
    <div className="text-[12px] cate-fade-in">
      <ActivityRow family="error" verb={t('chat:message.error')} subject={t('agent:failureNotice.summary')} failed
        expanded={expanded} onToggle={() => setExpanded(value => !value)} />
      <p className="mt-1 pl-4 text-primary/80">{summary}</p>
      {code === 'unrecoverableToolCall' && <p className="mt-1 pl-4 text-primary/80">{t('agent:failureNotice.toolCallGuidance')}</p>}
      {expanded && (
        <pre data-testid="activity-error-details" className="activity-detail text-[11px] text-danger whitespace-pre-wrap break-words font-mono leading-snug max-h-[280px] overflow-auto select-text cursor-text">
          {text}
        </pre>
      )}
    </div>
  )
}

export function ThinkingBlock({ text, streaming }: { text: string; streaming: boolean }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  return (
    <div className="text-[12px] cate-fade-in">
      <ActivityRow family="thinking" verb={streaming ? t('chat:message.thinking') : t('chat:message.thought')} running={streaming} sweep={streaming}
        expanded={expanded} onToggle={() => setExpanded(value => !value)} />
      {expanded && (
        <pre className="mt-1 pl-4 text-[11px] text-primary/70 whitespace-pre-wrap break-words font-mono leading-snug max-h-[280px] overflow-auto select-text cursor-text">
          {text}
        </pre>
      )}
    </div>
  )
}
