/** Public read-only Pi conversation projection. No model thinking or binary content. */
export interface PanelMessage {
  id: string
  role: 'user' | 'assistant' | 'tool_call' | 'tool_result'
  text: string
  timestamp?: string | number
  name?: string
  toolCallId?: string
  isError?: boolean
  attachments?: Array<{ type: string; mimeType?: string; name?: string }>
  /** Large messages are split losslessly into bounded parts. */
  part?: number
  parts?: number
}

export interface PanelMessagesOptions {
  chatId?: string
  cursor?: string
  limit?: number
  includeTools?: boolean
}

export interface PanelMessagesResult {
  ok: true
  panelId: string
  chatId: string
  title: string
  actorId?: string
  state: string
  source: 'transcript' | 'live'
  includeTools: boolean
  messages: PanelMessage[]
  hasMore: boolean
  nextCursor?: string
}
