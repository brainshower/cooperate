import type { ItemSourceRow } from '../../../shared/extensionData'
import { deliverToBuildChat, type BuildChatTarget } from '../askAgentToFixExtension'
import { t } from '../../../shared/i18n'

export function askAgentToFixSource(target: BuildChatTarget, source: ItemSourceRow, row?: { id: string; problem: string; error?: string }) {
  const detail = row ? t('extensions:sources.fixRow', { row: row.id, problem: row.problem, error: row.error ?? row.problem })
    : source.issue?.message ?? ''
  return deliverToBuildChat(target, t('extensions:sources.fixRequest', {
    name: target.name, source: source.title, detail, contract: source.contract ?? '',
  }))
}
