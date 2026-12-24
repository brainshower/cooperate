// =============================================================================
// One step of the chooser's card (Build Spec C-30): the header with Back and the
// step's title, the body, and the footer's buttons, right-aligned. Esc is Back
// (the step's Cancel), unless a menu or dialog over the step answers it first.
// A step that doesn't place focus itself gets it on its enabled primary, else on
// Back, so keyboard use never falls out of the card.
// =============================================================================

import { useEffect, useRef, type ReactNode } from 'react'
import { ChooserStepHeader } from './ChooserStepHeader'

export function ChooserStepFrame({ step, title, onBack, children, footer, bodyClassName = 'gap-4' }: {
  /** `data-chooser-step`. */
  step: string
  title: string
  onBack: () => void
  children: ReactNode
  footer: ReactNode
  bodyClassName?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  // This runs before the step's own mount focus (the step is this frame's parent, and a
  // parent's effects run after its children's), which then takes over where it has one.
  useEffect(() => {
    const root = ref.current
    if (!root || root.contains(document.activeElement)) return
    const primary = root.querySelector<HTMLButtonElement>('[data-chooser-actions] button.bg-primary-fill:not(:disabled)')
    ;(primary ?? root.querySelector<HTMLButtonElement>('[data-chooser-back]'))?.focus({ preventScroll: true })
  }, [])
  return (
    <div
      ref={ref}
      data-chooser-step={step}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          onBack()
        }
      }}
    >
      <ChooserStepHeader title={title} onBack={onBack} />
      <div className={`flex flex-col px-6 pt-3 ${bodyClassName}`}>{children}</div>
      <div data-chooser-actions className="chooser-step-footer flex flex-wrap items-center justify-end gap-2 p-6">{footer}</div>
    </div>
  )
}
