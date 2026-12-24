import { t } from '../../shared/i18n'
import { encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import { panelLabel } from '../../shared/i18n/labels'
import { capture } from '../../renderer/context/capture'
import { liveReads } from '../../renderer/context/liveReads'
import { panelRowLabel } from '../../renderer/lib/panelTitle'
import { sourceNotes } from './replySourceNotes'

export async function attachedChatContext(workspaceId: string, panelId: string) {
  const reads = liveReads({ workspaceId, panelId })
  const panel = reads.activePanel()
  const { envelope } = await capture('live', reads)
  const notes = [
    t('canvas:attachedChat.promptSubject'),
    ...(panel?.type === 'extension' ? [t('canvas:attachedChat.extensionAccess')] : []),
    ...(panel ? [t('canvas:attachedChat.promptIdentity', {
      name: panelRowLabel(panel), type: panelLabel(panel.type), id: panel.id,
    })] : []),
  ]
  return { envelope, notes }
}

export function encodeChatTurn(
  text: string, sources: ContextEnvelope[], actorId: string,
  subject?: Awaited<ReturnType<typeof attachedChatContext>>,
) {
  return encodePromptedText(text, subject ? [subject.envelope, ...sources] : sources,
    envelope => [...(envelope === subject?.envelope ? subject.notes : []), ...sourceNotes(envelope, actorId)])
}
