// =============================================================================
// Reply cards store — the cards each Pi chat has queued, plus the two jump
// signals between the thread and the composer.
//
// Cards are saved to localStorage on every change (one key per chat), so they
// survive leaving the panel, switching chats, reloading and quitting.
// =============================================================================

import { create } from 'zustand'
import { isContextEnvelope, type ContextEnvelope } from '../../shared/contextCapture'
import { attachPasted, detachAttachment } from './contextAttachments'
import type { ReplyCard } from './replyCards'

const storageKey = (chatKey: string): string => `cate.replyCards.${chatKey}`
const EMPTY: ReplyCard[] = []

function load(chatKey: string): ReplyCard[] {
  try {
    const raw = localStorage.getItem(storageKey(chatKey))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return EMPTY
    return parsed.filter((card): card is ReplyCard =>
      !!card && typeof card.id === 'string' && typeof card.quote === 'string' && typeof card.reply === 'string')
      .map((card) => ({
        ...card,
        sourceMessageId: typeof card.sourceMessageId === 'string' ? card.sourceMessageId : null,
        attachments: Array.isArray(card.attachments)
          ? attachPasted([], card.attachments.map((attachment) => attachment?.envelope).filter(isContextEnvelope))
          : undefined,
      }))
  } catch {
    return EMPTY
  }
}

function save(chatKey: string, cards: ReplyCard[]): void {
  try {
    if (cards.length > 0) localStorage.setItem(storageKey(chatKey), JSON.stringify(cards))
    else localStorage.removeItem(storageKey(chatKey))
  } catch {
    // Best effort, like the composer draft.
  }
}

/** A one-shot request; `n` changes on every request so a repeat still fires. */
export interface ReplySignal { chatKey: string; cardId: string; n: number }

interface ReplyCardsState {
  byChat: Record<string, ReplyCard[]>
  /** The card whose reply is being edited, per chat. One at a time. */
  editing: Record<string, string | null>
  /** Open the composer list and focus this card's reply. */
  focusRequest: ReplySignal | null
  /** Composer → thread: scroll to this card's quoted passage. */
  jumpRequest: ReplySignal | null
  cards: (chatKey: string) => ReplyCard[]
  add: (chatKey: string, card: Omit<ReplyCard, 'id' | 'reply' | 'attachments'>) => string
  setReply: (chatKey: string, cardId: string, reply: string) => void
  attachContext: (chatKey: string, cardId: string, envelopes: readonly ContextEnvelope[]) => void
  removeContext: (chatKey: string, cardId: string, key: string) => void
  remove: (chatKey: string, cardId: string) => void
  clear: (chatKey: string) => void
  setEditing: (chatKey: string, cardId: string | null) => void
  requestFocus: (chatKey: string, cardId: string) => void
  requestJump: (chatKey: string, cardId: string) => void
}

let signal = 0

export const useReplyCardsStore = create<ReplyCardsState>((set, get) => {
  const write = (chatKey: string, cards: ReplyCard[]) => {
    save(chatKey, cards)
    set((state) => ({ byChat: { ...state.byChat, [chatKey]: cards } }))
  }
  const updateCard = (chatKey: string, cardId: string, update: (card: ReplyCard) => ReplyCard) => {
    write(chatKey, get().cards(chatKey).map((card) => card.id === cardId ? update(card) : card))
  }
  return {
    byChat: {},
    editing: {},
    focusRequest: null,
    jumpRequest: null,
    cards(chatKey) {
      const cached = get().byChat[chatKey]
      if (cached) return cached
      const loaded = load(chatKey)
      // Cache without notifying: this runs during render.
      get().byChat[chatKey] = loaded
      return loaded
    },
    add(chatKey, card) {
      const id = crypto.randomUUID()
      write(chatKey, [...get().cards(chatKey), { ...card, id, reply: '' }])
      set((state) => ({
        editing: { ...state.editing, [chatKey]: id },
        focusRequest: { chatKey, cardId: id, n: ++signal },
      }))
      return id
    },
    setReply(chatKey, cardId, reply) {
      updateCard(chatKey, cardId, (card) => ({ ...card, reply }))
    },
    attachContext(chatKey, cardId, envelopes) {
      updateCard(chatKey, cardId, (card) => ({ ...card, attachments: attachPasted(card.attachments ?? [], envelopes) }))
    },
    removeContext(chatKey, cardId, key) {
      updateCard(chatKey, cardId, (card) => ({ ...card, attachments: detachAttachment(card.attachments ?? [], key) }))
    },
    remove(chatKey, cardId) {
      write(chatKey, get().cards(chatKey).filter((card) => card.id !== cardId))
      if (get().editing[chatKey] === cardId) get().setEditing(chatKey, null)
    },
    clear(chatKey) {
      write(chatKey, EMPTY)
      get().setEditing(chatKey, null)
    },
    setEditing(chatKey, cardId) {
      if (get().editing[chatKey] === cardId) return
      set((state) => ({ editing: { ...state.editing, [chatKey]: cardId } }))
    },
    requestFocus(chatKey, cardId) {
      set({ focusRequest: { chatKey, cardId, n: ++signal } })
    },
    requestJump(chatKey, cardId) {
      set({ jumpRequest: { chatKey, cardId, n: ++signal } })
    },
  }
})

/** The chat's cards, loading them from storage the first time. */
export function useReplyCards(chatKey: string | null | undefined): ReplyCard[] {
  return useReplyCardsStore((state) => (chatKey ? state.byChat[chatKey] ?? state.cards(chatKey) : EMPTY))
}
