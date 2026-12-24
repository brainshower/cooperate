// PPTX Presentations REQ-013: a deck the user opens goes to the default app
// (PowerPoint, Keynote), not the text editor. A remote workspace can't hand a
// file to a local app, so it says so instead.
import { isLocalLocator, parseLocator } from '../../../shared/runtimeLocator'
import { isPresentationPath } from '../../../shared/presentationFiles'
import { t } from '../../../shared/i18n'
import { showTransientNotice } from '../../ui/transientNoticeStore'
import { noticeText } from '../../ui/noticeText'

export function isPresentationFile(path: string): boolean {
  return isPresentationPath(parseLocator(path).path)
}

function fileName(path: string): string {
  return parseLocator(path).path.split(/[\\/]/).pop() ?? path
}

export interface PresentationOpenDeps {
  openPath(path: string, workspaceId: string): Promise<void>
  notice: typeof showTransientNotice
}

const defaultDeps: PresentationOpenDeps = {
  openPath: (path, workspaceId) => window.electronAPI.shellOpenPath(path, workspaceId, true),
  notice: showTransientNotice,
}

export async function openPresentationFile(path: string, workspaceId: string, deps: PresentationOpenDeps = defaultDeps): Promise<void> {
  const name = fileName(path)
  if (!isLocalLocator(path)) {
    const lead = t('panels:presentation.remote.lead', { name })
    const what = t('panels:presentation.remote.what')
    deps.notice({ state: 'warning', lead, what, text: noticeText(lead, what) })
    return
  }
  try {
    await deps.openPath(path, workspaceId)
  } catch (error) {
    const lead = t('panels:presentation.openFailed.lead', { name })
    const what = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)
    deps.notice({ state: 'error', lead, what, text: noticeText(lead, what) })
  }
}
