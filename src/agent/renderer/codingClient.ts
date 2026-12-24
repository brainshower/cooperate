import type { ContextEnvelope } from '../../shared/contextCapture'
import type {
  CodingCreateOptions,
  CodingImageAttachment,
} from '../../shared/types'

/** Renderer-side client for the common agent session lifecycle. */
export const codingClient = {
  create(options: CodingCreateOptions) {
    return window.electronAPI.agentCreate(options)
  },
  prompt(panelId: string, text: string, images?: CodingImageAttachment[], files?: string[], voiceContext?: ContextEnvelope[]) {
    if (voiceContext?.length) return window.electronAPI.agentPrompt(panelId, text, images, files, voiceContext)
    return files?.length ? window.electronAPI.agentPrompt(panelId, text, images, files) : window.electronAPI.agentPrompt(panelId, text, images)
  },
  steer(panelId: string, text: string, images?: CodingImageAttachment[], messageId?: string, files?: string[], voiceContext?: ContextEnvelope[]) {
    if (voiceContext?.length) return window.electronAPI.agentSteer(panelId, text, images, messageId, files, voiceContext)
    return files?.length ? window.electronAPI.agentSteer(panelId, text, images, messageId, files) : window.electronAPI.agentSteer(panelId, text, images, messageId)
  },
  stop(panelId: string, cause?: 'close') {
    return cause ? window.electronAPI.agentStop(panelId, cause) : window.electronAPI.agentStop(panelId)
  },
  dispose(panelId: string, options?: { stopCodingAgents?: boolean; workspaceId?: string; cause?: import('../../shared/chatEvents').SessionDisposalCause }) {
    return window.electronAPI.agentDispose(panelId, options)
  },
} as const
