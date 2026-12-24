// =============================================================================
// EditorUpdatingStrip — shown above a reopened file's old copy while its current
// text is read (Always-On Server REQ-017, Build Spec C-13). The conflict
// banner's box, in its place, with a spinner and one line.
// =============================================================================

import { CircleNotch } from '@phosphor-icons/react'
import { useT } from '../i18n'

export default function EditorUpdatingStrip() {
  const t = useT()
  return (
    <div
      data-editor-updating
      role="status"
      className="flex items-center gap-2 shrink-0 px-2 py-1 border-b border-subtle"
      style={{ backgroundColor: 'var(--node-chrome-bg, var(--surface-1))' }}
    >
      <CircleNotch size={12} className="text-muted shrink-0 motion-safe:animate-spin" aria-hidden />
      <span className="text-[11px] text-secondary leading-tight flex-1 min-w-0 truncate">
        {t('panels:editor.updating.label')}
      </span>
    </div>
  )
}
