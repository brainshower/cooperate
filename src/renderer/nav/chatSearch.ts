// What the nav's Search matches a chat by: a case-insensitive substring of its
// shown title, and for a voice conversation also of its one-line summary, which
// is searched but never shown (Voice Chats in Nav REQ-005).
export interface SearchableChat {
  title?: string | null
  /** The voice model's one-line summary; never shown. */
  summary?: string | null
}

export function matchesSearch(item: SearchableChat, query: string): boolean {
  const wanted = query.trim().toLowerCase()
  if (!wanted) return true
  return [item.title, item.summary].some(text => !!text && text.toLowerCase().includes(wanted))
}
