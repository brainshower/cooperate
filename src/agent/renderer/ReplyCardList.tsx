import { Tooltip } from '../../renderer/ui/Tooltip'
// =============================================================================
// ReplyCards — the queued replies inside the Pi composer (Smart Agent Replies).
//
// One card per quote: number, quote, the user's answer, ↑ back to the passage
// and ✕ to remove. One card is edited at a time; only that card shows the mic,
// which drives the ordinary dictation flow (record, Stop inserts at the cursor,
// Esc cancels). Moving to another field while recording cancels the recording.
// =============================================================================

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUp, CircleNotch, Microphone, Stop, X } from '@phosphor-icons/react'
import { useT } from '../../renderer/i18n'
import { useAutoGrowingTextarea } from '../../renderer/lib/hooks/useAutoGrowingTextarea'
import { runVoiceAction, usePendingDictation, voiceController } from '../../renderer/voice/voiceRuntime'
import { captureTruncated, sourceLabel, type ReplyCard } from './replyCards'
import { ContextChip, PanelGlyph } from './ContextChip'
import { composerContextChips, contextPayloadsFromPaste } from './contextAttachments'
import { resolvePanelById, revealPanel } from '../../renderer/lib/workspace/panelReveal'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { useReplyCards, useReplyCardsStore } from './replyCardsStore'

const QUOTE_CLAMP_CHARS = 220

function useDictationTarget(): HTMLElement | null {
  const state = useSyncExternalStore(voiceController.subscribe, voiceController.getSnapshot)
  if (state.kind !== 'recording' || state.mode !== 'dictate') return null
  const target = state.target?.target
  return target && 'element' in target ? target.element : null
}

/** The source label of a pasted card: opens its panel, or shows it closed. */
export function SourceLabel({ source }: { source: ContextEnvelope }) {
  const t = useT()
  const panel = source.rendering.panel
  const open = !!panel && !!resolvePanelById(panel.id)
  const label = sourceLabel(source)
  const content = (
    <>
      <PanelGlyph panelType={panel?.type ?? null} size={11} envelope={source} />
      <span className="truncate">{label}</span>
    </>
  )
  const base = 'self-start max-w-full inline-flex items-center gap-1.5 h-5 px-1.5 rounded-md bg-hover text-[11px] text-secondary'
  if (!open) return <span className={`${base} line-through text-muted`} title={t('chat:replies.sourceClosed')}>{content}</span>
  return (
    <Tooltip label={t('chat:replies.openSource', { label })}>
      <button type="button" className={`${base} hover:bg-hover-strong hover:text-primary`}
        onClick={() => { void revealPanel(source.path[0]?.id ?? '', panel!.id) }}>
        {content}
      </button>
    </Tooltip>
  )
}

const iconButton = 'w-[22px] h-[22px] flex-shrink-0 flex items-center justify-center rounded-md text-secondary hover:text-primary hover:bg-hover'

type EditComposer = (edit: () => void) => void | Promise<boolean>

function ReplyCardView({ chatKey, card, index, editing, editComposer }: {
  chatKey: string
  card: ReplyCard
  index: number
  editing: boolean
  editComposer: EditComposer
}) {
  const t = useT()
  const store = useReplyCardsStore.getState()
  const cardRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [expanded, setExpanded] = useState(false)
  const dictationTarget = useDictationTarget()
  const recording = !!dictationTarget && dictationTarget === textareaRef.current
  const pendingForField = usePendingDictation(textareaRef)
  const pending = pendingForField && !recording
  const dictationLabel = t(recording ? 'chat:replies.stopDictation' : pending ? 'context:dictation.pill.transcribing' : 'chat:replies.dictate')
  useAutoGrowingTextarea(textareaRef, card.reply, { maxHeight: 120 })

  useEffect(() => {
    if (!editing) return
    const element = textareaRef.current
    if (element && document.activeElement !== element) {
      element.focus({ preventScroll: true })
      element.setSelectionRange(element.value.length, element.value.length)
    }

    const cardElement = cardRef.current
    const list = cardElement?.parentElement
    if (!cardElement || !list) return
    // The list is the card's offset parent, so these offsets also work at canvas zoom.
    const top = cardElement.offsetTop
    const height = cardElement.offsetHeight
    const bottom = top + height
    if (height > list.clientHeight || bottom > list.scrollTop + list.clientHeight) {
      // Keep the editor and microphone visible even when the quote is too tall.
      list.scrollTop = bottom - list.clientHeight
    } else if (top < list.scrollTop) {
      list.scrollTop = top
    }
  }, [editing])

  const long = card.quote.length > QUOTE_CLAMP_CHARS || card.quote.split('\n').length > 3
  const truncated = !!card.source && captureTruncated(card.source)
  const mono = card.source?.rendering.panel?.type === 'editor' || card.source?.rendering.panel?.type === 'terminal'
  const chips = composerContextChips('', card.attachments ?? [], { standalone: true })
  return (
    <div
      ref={cardRef}
      data-reply-card={card.id}
      className={`rounded-[10px] bg-surface-3 px-2.5 py-2 flex flex-col gap-1.5 ${editing ? 'ring-1 ring-agent/60' : ''}`} data-testid={card.id == null ? undefined : 'reply-card'}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 w-[15px] h-[15px] flex-shrink-0 flex items-center justify-center rounded-full bg-agent text-[var(--text-on-accent)] text-[9px] font-bold">
          {index + 1}
        </span>
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          {card.source && <SourceLabel source={card.source} />}
          {card.quote && (
            <div className={`border-l-2 border-agent pl-2 leading-snug text-secondary whitespace-pre-wrap break-words ${mono ? 'font-mono text-[11px]' : 'text-[12px]'} ${long && !expanded ? 'line-clamp-3' : ''}`}>
              {card.quote}
            </div>
          )}
          {(long || truncated) && (
            <div className="flex items-center gap-2 text-[11px] text-secondary">
              {long && (
                <button type="button" onClick={() => setExpanded((value) => !value)} className="text-[var(--link)] hover:underline">
                  {expanded ? t('chat:replies.showLess') : t('chat:replies.showAll')}
                </button>
              )}
              {truncated && <span>{t('chat:replies.truncated')}</span>}
            </div>
          )}
        </div>
        {card.sourceMessageId && (
          <Tooltip label={t('chat:replies.jump', { n: index + 1 })}>
            <button type="button" className={iconButton} aria-label={t('chat:replies.jump', { n: index + 1 })}
              onClick={() => store.requestJump(chatKey, card.id)}>
              <ArrowUp size={12} weight="bold" />
            </button>
          </Tooltip>
        )}
        <Tooltip label={t('chat:replies.remove', { n: index + 1 })}>
          <button type="button" className={iconButton} aria-label={t('chat:replies.remove', { n: index + 1 })}
            onClick={() => { if (recording) void voiceController.cancel(); store.remove(chatKey, card.id) }}>
            <X size={12} weight="bold" />
          </button>
        </Tooltip>
      </div>
      {chips.length > 0 && (
        <div className="pl-[23px] flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <ContextChip key={chip.key} chip={chip}
              onRemove={(key) => { void editComposer(() => store.removeContext(chatKey, card.id, key)) }} />
          ))}
        </div>
      )}
      <div className="pl-[23px] flex items-start gap-2">
        {editing ? (
          <>
            <textarea
              ref={textareaRef}
              rows={1}
              value={card.reply}
              aria-label={t('chat:replies.replyLabel', { n: index + 1 })}
              placeholder={t('chat:replies.placeholder')}
              onChange={(event) => store.setReply(chatKey, card.id, event.target.value)}
              onPaste={(event) => {
                const envelopes = contextPayloadsFromPaste(event.clipboardData)
                if (envelopes.length === 0) return
                event.preventDefault()
                void editComposer(() => store.attachContext(chatKey, card.id, envelopes))
              }}
              onBlur={(event) => {
                // Leaving the window keeps editing (and any recording); moving
                // to another field in the app ends both.
                if (!event.relatedTarget) return
                if (recording) void voiceController.cancel()
                store.setEditing(chatKey, null)
              }}
              className={`flex-1 min-w-0 resize-none bg-transparent p-0 text-[13px] leading-snug text-primary outline-none placeholder:text-muted no-scrollbar ${recording ? 'cate-dictation-field rounded-sm' : ''}`}
            />
            <Tooltip label={dictationLabel} action={recording || pending ? undefined : 'dictate'}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { textareaRef.current?.focus({ preventScroll: true }); void runVoiceAction('dictate') }}
                aria-label={dictationLabel}
                disabled={pending}
                className={recording
                  ? 'w-[26px] h-[26px] flex-shrink-0 flex items-center justify-center rounded-md border border-strong text-primary bg-hover-strong'
                  : 'w-[26px] h-[26px] flex-shrink-0 flex items-center justify-center rounded-md text-secondary hover:text-primary hover:bg-hover'}
              >
                {recording ? <Stop size={12} weight="fill" /> : pending ? <CircleNotch size={14} className="motion-safe:animate-spin" aria-hidden /> : <Microphone size={14} />}
              </button>
            </Tooltip>
          </>
        ) : (
          <button
            type="button"
            onClick={() => store.setEditing(chatKey, card.id)}
            className={`flex-1 min-w-0 text-left text-[13px] leading-snug whitespace-pre-wrap break-words ${card.reply ? 'text-primary' : 'text-muted'}`}
          >
            {card.reply || t('chat:replies.placeholder')}
          </button>
        )}
      </div>
    </div>
  )
}

export function ReplyCards({ chatKey, editComposer }: { chatKey: string; editComposer: EditComposer }) {
  const t = useT()
  const cards = useReplyCards(chatKey)
  const editing = useReplyCardsStore((state) => state.editing[chatKey] ?? null)
  const focusRequest = useReplyCardsStore((state) => state.focusRequest)
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    if (!focusRequest || focusRequest.chatKey !== chatKey || focusRequest !== useReplyCardsStore.getState().focusRequest) return
    setCollapsed(false)
    useReplyCardsStore.getState().setEditing(chatKey, focusRequest.cardId)
    useReplyCardsStore.setState({ focusRequest: null })
  }, [chatKey, focusRequest])

  if (cards.length === 0) return null
  return (
    <div className="flex flex-col" data-reply-cards>
      <div className="flex items-center justify-between px-3 pt-2 pb-1 text-[11px] text-secondary">
        <span>{t('chat:replies.count', { count: cards.length })}</span>
        <button type="button" onClick={() => setCollapsed((value) => !value)} className="px-1 hover:text-primary">
          {collapsed ? t('chat:replies.expand') : t('chat:replies.collapse')}
        </button>
      </div>
      {!collapsed && (
        <div className="relative flex flex-col gap-1.5 px-2 max-h-[300px] overflow-y-auto no-scrollbar">
          {cards.map((card, index) => (
            <ReplyCardView key={card.id} chatKey={chatKey} card={card} index={index} editing={editing === card.id} editComposer={editComposer} />
          ))}
        </div>
      )}
      <div className="mx-3 mt-2 h-px bg-[var(--border-subtle)]" />
    </div>
  )
}
