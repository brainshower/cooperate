import { cooperateLinkTarget } from '../../../shared/cooperateLinks'
import { t } from '../../../shared/i18n'
import { showTransientNotice } from '../../ui/transientNoticeStore'
import { openChatAt } from '../../workspaceSearch/openChatHit'
import { openRecordAt } from '../../workspaceSearch/openExtensionHit'
import { showResource } from '../../shared/showResource'
import { openArtifact } from '../../artifacts/openArtifact'

function warn(text: string) {
  showTransientNotice({ state: 'warning', lead: text, text })
}

export async function openInAppLink(workspaceId: string, href: string, from?: string,
  missing = (path: string) => warn(t('panels:editor.preview.linkMissing', { path }))) {
  const target = cooperateLinkTarget(href)
  if (target.kind === 'show') {
    const { kind, id, itemId } = target.show
    if (kind === 'chat') {
      const result = await openChatAt(id, itemId ? { chatId: id, role: 'assistant', entryId: itemId, text: '' } : undefined,
        { workspaceId, query: '', onMessageMissing: notice => {
          window.electronAPI.captureChat?.(workspaceId, { kind: 'missing', reason: 'entry-missing' })
          warn(notice)
        } })
      if (result.notice) {
        window.electronAPI.captureChat?.(workspaceId, { kind: 'missing', reason: 'chat-deleted' })
        warn(result.notice)
      }
      return !result.notice
    }
    if (kind === 'extension' ? await openRecordAt({ workspaceId }, id, itemId)
      : kind === 'artifact' ? await openArtifact(workspaceId, id, from)
      : (await showResource(workspaceId, kind, id, itemId))?.targetShown) return true
  }
  missing(href)
  return false
}
