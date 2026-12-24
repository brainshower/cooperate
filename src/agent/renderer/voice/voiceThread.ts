// The Pi chat thread as the Voice view shows it (Build Spec C-14, C-16).
// Rows are the chat's own; three display-only voice rows are placed:
//   • a skip stands in its blocked call's place, and that call's error row is
//     not shown (REQ-029 c4)
//   • "+ context" marks the message that carried the capture (REQ-023 c3)
//   • a sent recording reads "Transcribing…" until its words arrive (REQ-024 c1)
import { encodePromptedText, buildContextToken, type ContextEnvelope } from '../../../shared/contextCapture'
import type { CodingMessage, UserMessage } from '../codingStore'
import { t } from '../../../shared/i18n'
import { hasSelection } from './voiceCapture'

export const TRANSCRIBING_ID = 'voice-transcribing'
/** What a sent recording reads until its words arrive. Display only. */
export function transcribingText(): string {
  return t('voice:thread.transcribing')
}

export function voiceThread(messages: readonly CodingMessage[], transcribing?: { capture: ContextEnvelope | null; at: number } | null): CodingMessage[] {
  const skips = new Map<string, CodingMessage>()
  for (const message of messages) {
    if (message.type === 'event' && message.event.kind === 'voice-skip') skips.set(message.event.toolCallId, message)
  }
  const placed = new Set<string>()
  const rows: CodingMessage[] = []
  for (const message of messages) {
    if (message.type === 'tool' && skips.has(message.toolCallId)) {
      rows.push(skips.get(message.toolCallId)!)
      placed.add(message.toolCallId)
      continue
    }
    if (message.type === 'event' && message.event.kind === 'voice-skip') {
      // Its call's row follows or never arrived: hold the line where it is
      // only when there is no row to stand in for.
      if (!messages.some(row => row.type === 'tool' && message.event.kind === 'voice-skip' && row.toolCallId === message.event.toolCallId)) rows.push(message)
      continue
    }
    if (message.type === 'event' && message.event.kind === 'voice-context') {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index]
        if (row.type !== 'user') continue
        rows[index] = { ...row, voiceContext: true }
        break
      }
      continue
    }
    rows.push(message)
  }
  if (transcribing) {
    const text = hasSelection(transcribing.capture)
      ? encodePromptedText(`${buildContextToken(transcribing.capture)} ${transcribingText()}`, [transcribing.capture])
      : transcribingText()
    const row: UserMessage = { type: 'user', id: TRANSCRIBING_ID, text, createdAt: transcribing.at, transcribing: true }
    rows.push(row)
  }
  return rows
}
