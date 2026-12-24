import type { ItemSourceRow } from '../../../shared/extensionData'
import { t } from '../../../shared/i18n'
import { fileName } from './sourceActions'

export function disconnectText(item: string, row: ItemSourceRow) {
  return {
    title: t('extensions:sources.confirmTitle', { title: row.server?.dataName ?? row.title }),
    body: row.kind === 'mcp' ? t('extensions:sources.disconnectServer', { item, server: row.server?.serverName, meaning: row.meaning }) : t('extensions:sources.confirmFile', { file: fileName(row.path ?? ''), item, meaning: row.meaning }),
  }
}
