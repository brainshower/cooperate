// =============================================================================
// noticeText — the accessible name of a transient notice (REQ-034). A notice
// with a reason reads its lead, then the reason sentence; one without reads
// its lead alone. The join comes from the translation files.
// =============================================================================

import { t } from '../../shared/i18n'

export function noticeText(lead: string, what?: string): string {
  return what === undefined ? lead : t('common:format.notice', { lead, what })
}
