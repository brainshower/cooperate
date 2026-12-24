// Build Spec C-21 — the stack (REQ-034, REQ-037): the other conversations that
// need attention, above the watched one, the most urgent nearest to it. It
// takes at most 40% of the view and scrolls from the bottom; with two or more
// cards it folds into the deck (C-22).
import { useLayoutEffect, useRef, useState } from 'react'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useNow } from '../header/agentHeaderHooks'
import { ConversationCard } from './ConversationCard'
import { useConversationCards, type CardModel } from './conversationCards'
import { Deck, DeckHandle } from './Deck'
import { clearConversation, openConversation, setDeckFolded } from './stackActions'
import { canFold, freshFront, frontKey, stackOrder } from './stackModel'
import './voice.css'

/** The open stack. `cards` is from the bottom up: the most urgent first. */
export function ConversationStack({ cards, now, onOpen, onClear, onFold }: {
  cards: CardModel[]
  now: number
  onOpen: (chatId: string) => void
  onClear: (chatId: string) => void
  /** Present with two or more cards: the handle that folds the stack. */
  onFold?: () => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [over, setOver] = useState(false)
  const shape = cards.map(card => `${card.chat.id}:${card.conversation.display}:${card.line?.text ?? ''}:${card.title ?? ''}`).join('|')
  // Kept at the bottom, where the most urgent cards are (REQ-037 c1).
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const settle = () => {
      setOver(element.scrollHeight - element.clientHeight > 1)
      element.scrollTop = element.scrollHeight
    }
    settle()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(settle)
    observer.observe(element)
    return () => observer.disconnect()
  }, [shape])
  if (cards.length === 0) return null
  return (
    <>
      <div className="voice-stack" data-voice-stack data-over={over ? 'true' : 'false'} data-foldable={onFold ? 'true' : 'false'}>
        <div className="voice-stack-cards" data-voice-stack-cards ref={scroller}>
          {[...cards].reverse().map(card => (
            <ConversationCard key={card.chat.id} model={card} place="stack" now={now}
              onOpen={() => onOpen(card.chat.id)} onClear={() => onClear(card.chat.id)} />
          ))}
        </div>
      </div>
      {onFold && <DeckHandle onFold={onFold} />}
    </>
  )
}

/** The stack of one workspace, open or folded, wired to the user's hand. */
export function VoiceStack({ wsId, rootPath, watchedId }: { wsId: string; rootPath: string; watchedId: string | null }) {
  const all = useConversationCards(wsId, rootPath)
  const folded = useSettingsStore(state => state.voiceDeckFolded)
  const now = useNow()
  const byId = new Map(all.map(card => [card.chat.id, card]))
  const order = stackOrder(all.map(card => card.conversation), watchedId)
  const cards = order.map(item => byId.get(item.chatId)!)
  // REQ-038 c3: what came to the front while folded is marked, never opened.
  const front = useRef<{ key: string | null; fresh: string | null }>({ key: null, fresh: null })
  const fresh = freshFront(front.current, order, folded)
  front.current = { key: frontKey(order, folded), fresh }
  if (cards.length === 0) return null
  if (folded && canFold(order)) return <Deck cards={cards} now={now} fresh={fresh !== null} onUnfold={() => setDeckFolded(false)} />
  return (
    <ConversationStack cards={cards} now={now}
      onOpen={chatId => openConversation(wsId, rootPath, chatId, 'card')}
      onClear={chatId => clearConversation(rootPath, chatId)}
      onFold={canFold(order) ? () => setDeckFolded(true) : undefined} />
  )
}
