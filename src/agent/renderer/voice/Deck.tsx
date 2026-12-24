// Build Spec C-22 — the deck and the handle (REQ-037 c2–c5). The folded stack:
// the most urgent card in front, up to three edges behind it in their own
// status colours, and a count. It never unfolds by itself (REQ-038 c3).
import type { CSSProperties, MouseEvent } from 'react'
import { CaretUp } from '@phosphor-icons/react'
import { useT } from '../../../renderer/i18n'
import { FOCUS_RING } from '../header/focusRing'
import { ConversationCard } from './ConversationCard'
import type { CardModel } from './conversationCards'
import { DECK_EDGES } from './stackModel'
import './voice.css'

export function Deck({ cards, now, fresh = false, onUnfold }: {
  /** The stack from the bottom up: the most urgent first. Two or more. */
  cards: CardModel[]
  now: number
  fresh?: boolean
  onUnfold: () => void
}) {
  const [front, ...rest] = cards
  if (!front || rest.length === 0) return null
  const edges = rest.slice(0, DECK_EDGES)
  // The whole deck opens the stack. The front card answers its own clicks
  // and keys; the rest of the deck (the edges, the padding) answers here.
  const click = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target as Element).closest('[data-voice-conversation-card]')) onUnfold()
  }
  return (
    <div className="voice-deck" data-voice-deck data-fresh={fresh ? 'true' : undefined} style={{ '--voice-deck-edges': edges.length } as CSSProperties}
      onMouseDown={event => event.preventDefault()} onClick={click}>
      {edges.map((card, index) => (
        <span key={card.chat.id} className="voice-deck-edge" data-voice-deck-edge={card.chat.id} data-status={card.conversation.display}
          style={{ '--voice-deck-edge': index + 1 } as CSSProperties} aria-hidden="true" />
      ))}
      <ConversationCard model={front} place="deck" now={now} behind={rest.length} fresh={fresh} onOpen={onUnfold} />
    </div>
  )
}

/** Under the open stack: folds it. */
export function DeckHandle({ onFold }: { onFold: () => void }) {
  const t = useT()
  return (
    <div className="voice-deck-handle" data-voice-deck-handle>
      <button type="button" className={`voice-deck-handle-pill ${FOCUS_RING}`} aria-label={t('voice:deck.fold')} data-voice-deck-fold
        onMouseDown={event => event.preventDefault()} onClick={onFold}>
        <CaretUp size={11} aria-hidden="true" />
      </button>
    </div>
  )
}
