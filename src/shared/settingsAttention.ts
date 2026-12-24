import type { MessageRef } from './i18n'

export interface SettingsAttentionItem {
  id: string
  section: string
  item: string
  reason: 'new-actions' | 'needs-sign-in' | 'needs-key' | 'not-working'
  message: MessageRef
}
