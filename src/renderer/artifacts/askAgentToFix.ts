// "Ask the agent to fix" (REQ-006.3): a plain user message naming the artifact
// and quoting the error, as if the user typed it. Where it goes (the creator
// chat, reopened or replaced as needed) is creatorChat.ts.
import { t } from '../../shared/i18n'

export function fixMessage(label: string, error: { message: string; line?: number }): string {
  const firstLine = error.message.split('\n')[0].trim().replace(/[.\s]+$/, '')
  return error.line !== undefined
    ? t('panels:artifact.broken.fixMessageLine', { label, error: firstLine, line: error.line })
    : t('panels:artifact.broken.fixMessage', { label, error: firstLine })
}
