const DEFAULT_RATIO = 1 / 3
const CHAT_MIN = 280
const SOURCE_MIN = 200

export function attachedChatSize(availableWidth: number, ratio = DEFAULT_RATIO) {
  const scale = Math.min(1, availableWidth / (CHAT_MIN + SOURCE_MIN))
  const min = CHAT_MIN * scale
  const max = Math.max(min, availableWidth - SOURCE_MIN * scale)
  return { min, max, width: Math.max(min, Math.min(max, availableWidth * ratio)) }
}
