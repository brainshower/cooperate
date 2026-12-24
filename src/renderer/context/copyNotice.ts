// =============================================================================
// copyNotice — the three copy-confirmation texts (REQ-034 AC2, AC4, AC5).
// Pure builders over the envelope; the host renders whatever is shown.
// =============================================================================

import { contextKindText, displayLabelFor, focusOf, type ContextEnvelope } from '../../shared/contextCapture'
import type { TransientNotice } from '../ui/transientNoticeStore'
import { t } from '../../shared/i18n'
import { noticeText } from '../ui/noticeText'

export const NOTICE_LABEL_MAX = 40

/** The display label cut at 40 characters (code points) with an ellipsis. */
export function noticeLabel(label: string): string {
  const points = Array.from(label)
  return points.length > NOTICE_LABEL_MAX ? `${points.slice(0, NOTICE_LABEL_MAX).join('')}…` : label
}

export function copiedNotice(envelope: ContextEnvelope): Omit<TransientNotice, 'id'> {
  const kind = contextKindText(focusOf(envelope).kind, envelope)
  const what = noticeLabel(displayLabelFor(envelope))
  return { state: 'success', lead: t('context:readout.copyNotice.copied.lead'), kind, what, text: t('context:readout.copyNotice.copied.text', { kind, what }) }
}

export function readoutFocusedNotice(): Omit<TransientNotice, 'id'> {
  const lead = t('context:readout.copyNotice.readoutFocused.lead')
  const what = t('context:readout.copyNotice.readoutFocused.reason')
  return { state: 'warning', lead, what, text: noticeText(lead, what) }
}

export function copyFailedNotice(): Omit<TransientNotice, 'id'> {
  return { state: 'error', lead: t('context:readout.copyNotice.failed.lead'), text: t('context:readout.copyNotice.failed.text') }
}
