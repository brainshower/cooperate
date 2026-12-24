// =============================================================================
// The window choice (Build Spec C-38; REQ-026 AC2, REQ-027 AC6): "Add to this
// window" / "New window", mid-session only, on the shipped segmented control.
// The choice lives in the chooser's store, so the list and the New workspace
// step share it within one opening.
// =============================================================================

import { useT } from '../i18n'
import { SEGMENT } from '../ui/Modal'
import { useChooserStore } from './chooserStore'

export function WindowChoice({ className = '' }: { className?: string }) {
  const t = useT()
  const target = useChooserStore(state => state.target)
  const setTarget = useChooserStore(state => state.setTarget)
  return (
    <div role="radiogroup" data-chooser-window-choice className={`${SEGMENT.group} ${className}`}>
      <button type="button" role="radio" aria-checked={target === 'this-window'} className={SEGMENT.seg(target === 'this-window')} onClick={() => setTarget('this-window')}>
        {t('workspace:chooser.window.add')}
      </button>
      <button type="button" role="radio" aria-checked={target === 'new-window'} className={SEGMENT.seg(target === 'new-window')} onClick={() => setTarget('new-window')}>
        {t('workspace:chooser.window.new')}
      </button>
    </div>
  )
}
