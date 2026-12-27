// =============================================================================
// A chooser step's header (Build Spec C-30, B.4 rule 1): Back, top left, which
// is the step's Cancel, then the step's title. Every step but the list and
// first launch has one.
// =============================================================================

import { forwardRef } from 'react'
import { CaretLeft } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn } from '../ui/Modal'

export const ChooserStepHeader = forwardRef<HTMLButtonElement, { title: string; onBack: () => void }>(function ChooserStepHeader({ title, onBack }, ref) {
  const t = useT()
  return (
    <div className="chooser-step-header flex items-center gap-[10px] px-6 pb-2 pt-5">
      <button ref={ref} type="button" data-chooser-back data-testid="chooser-back" aria-label={t('workspace:chooser.back')} className={`${btn.secondary} w-8 flex-none !px-0`} onClick={onBack}>
        <CaretLeft size={16} className="flex-none" />
      </button>
      <h1 className="min-w-0 text-[18px] font-semibold leading-[26px] tracking-[-0.1px] text-primary">{title}</h1>
    </div>
  )
})
