// Build Spec C-20 — the conversation card (REQ-035). One component for the
// stack and the deck's front card; only where it is changes it.
import type { KeyboardEvent, ReactNode } from 'react'
import { CaretDown, Check, Clock, Target, Timer, WarningCircle } from '@phosphor-icons/react'
import { formatAgentDuration } from '../../../shared/agentFormat'
import { useT } from '../../../renderer/i18n'
import { NeedsYouPill } from '../../../renderer/panels/NeedsYouPill'
import { formatTime } from '../chatShared'
import { ActivityGlyph } from '../header/AgentHeader'
import { FOCUS_RING } from '../header/focusRing'
import { StatusChip } from '../status/StatusChip'
import type { CardModel } from './conversationCards'
import type { VoiceDisplay } from './voiceStatus'
import './voice.css'

export type CardPlace = 'stack' | 'deck'

const LIVE: VoiceDisplay[] = ['working', 'waiting-on-sub-agents', 'needs-input']
function StatusMark({ display, onOpen }: { display: VoiceDisplay; onOpen: () => void }) {
  if (display === 'needs-input') return <NeedsYouPill onClick={(event) => { event.stopPropagation(); onOpen() }} />
  return (
    <span data-voice-card-status={display} className="inline-flex flex-shrink-0">
      {display === 'finished' ? <StatusChip status="idle" display="finished" />
        : <StatusChip status={display === 'closed' ? 'closed' : display} />}
    </span>
  )
}

export function ConversationCard({ model, place, now, behind, fresh = false, onOpen, onClear }: {
  model: CardModel
  place: CardPlace
  /** The wall clock, for time in state. */
  now: number
  /** Deck only: how many cards are behind this one. */
  behind?: number
  /** Deck only: it came to the front, asking, while the deck was folded. */
  fresh?: boolean
  onOpen: () => void
  /** ✓ — open stack cards only, and only finished or failed ones. */
  onClear?: () => void
}) {
  const t = useT()
  const { display, enteredAt } = model.conversation
  const live = LIVE.includes(display)
  const clearable = place === 'stack' && !!onClear && (display === 'finished' || display === 'failed')
  const line = place === 'stack' ? model.line : null
  let time: ReactNode
  if (live) {
    time = <><Timer size={10} aria-hidden="true" /><span data-voice-card-elapsed>{formatAgentDuration(now - enteredAt)}</span></>
  } else {
    time = <><Clock size={10} aria-hidden="true" /><span data-voice-card-clock>{formatTime(enteredAt)}</span></>
  }
  const open = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onOpen()
  }
  return (
    <div
      className={`voice-card ${FOCUS_RING}`} role="button" tabIndex={0}
      data-voice-conversation-card={model.chat.id} data-status={display} data-place={place}
      data-fresh={fresh ? 'true' : undefined}
      onMouseDown={event => event.preventDefault()} onClick={onOpen} onKeyDown={open}
    >
      <div className="voice-card-top">
        <StatusMark display={display} onOpen={onOpen} />
        <span className="voice-card-time" data-voice-card-time={live ? 'elapsed' : 'clock'}>{time}</span>
        {place === 'deck' && behind !== undefined && behind > 0 && (
          <span className="voice-deck-more" data-voice-deck-more>+{behind}<CaretDown size={11} aria-hidden="true" /></span>
        )}
        {clearable && (
          <button type="button" className={`voice-card-clear ${FOCUS_RING}`} data-voice-card-clear aria-label={t('voice:card.clear')}
            onMouseDown={event => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onClear() }}>
            <Check size={11} weight="bold" aria-hidden="true" />
          </button>
        )}
      </div>
      {model.title && (
        <div className="voice-card-goal" data-voice-card-goal>
          <Target size={13} aria-hidden="true" />
          <span>{model.title}</span>
        </div>
      )}
      {line && (
        <div className="voice-card-line" data-voice-card-line={line.kind}>
          {/* The activity's own tool glyph; a question and a failure reason
              carry the mark the concept draws before them (§8). */}
          {line.kind === 'activity' ? <ActivityGlyph kind={line.glyph} /> : <WarningCircle data-voice-card-line-mark size={12} aria-hidden="true" />}
          <span>{line.text}</span>
        </div>
      )}
    </div>
  )
}
