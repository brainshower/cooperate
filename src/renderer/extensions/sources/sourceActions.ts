import type { ItemSourceRow } from '../../../shared/extensionData'
import { isRefusal } from '../../../shared/extensionData'
import { t } from '../../../shared/i18n'
import { showTransientNotice } from '../../ui/transientNoticeStore'
import { shownText } from '../../../shared/i18n/messageError'

export type SourceTarget = { workspaceId: string; itemId: string }
export type SourceAccess = ItemSourceRow['access']
export const fileName = (path: string) => path.split(/[/\\]/).at(-1) ?? path

/** A cancelled native dialog performs no operation. Main rechecks grants, formats and the contract. */
export async function connectSource(target: SourceTarget, row: ItemSourceRow, access: SourceAccess, options: {
  mode?: 'open' | 'create'; path?: string; suggestion?: boolean; extensionName?: string
}): Promise<string | undefined> {
  try {
    const formats = options.mode === 'create' ? row.formats.filter(format => !['ods', 'numbers'].includes(format)) : row.formats
    const path = options.path ?? await window.electronAPI.chooseSourceFile(row.kind === 'folder' ? 'folder' : options.mode ?? 'open', formats)
    if (!path) return
    const reply = await window.electronAPI.extensionItemAction({
      ...target, action: options.suggestion ? 'acceptSourceSuggestion' : 'connectSource',
      sourceId: row.id, path, access: options.mode === 'create' ? 'read-write' : access, ...(options.mode === 'create' ? { create: true } : {}),
    })
    if (isRefusal(reply)) return shownText(reply.message)
    if (options.mode === 'open' && /\.ods$/i.test(path)) {
      const text = t('context:sourceFile.ods', { file: fileName(path) })
      showTransientNotice({ state: 'success', lead: text, text })
    } else if (options.extensionName) {
      const text = t(access === 'read' ? 'extensions:sources.confirmedRead' : 'extensions:sources.confirmedWrite', {
        extension: options.extensionName, file: fileName(path),
      })
      showTransientNotice({ state: 'success', lead: text, text })
    }
  } catch (error) { return shownText(error instanceof Error ? error.message : String(error)) }
}

export async function disconnectSource(target: SourceTarget, id: string): Promise<string | undefined> {
  try {
    const reply = await window.electronAPI.extensionItemAction({ ...target, action: 'disconnectSource', sourceId: id })
    if (isRefusal(reply)) return shownText(reply.message)
  } catch (error) { return shownText(error instanceof Error ? error.message : String(error)) }
}
