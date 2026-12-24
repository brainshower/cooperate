import { useEffect, useLayoutEffect, useRef, type FocusEvent } from 'react'
import { useHostWindow } from '../lib/hostWindow'

/** Non-modal confirmation: safe initial focus, menu-first Escape and leaving
 * dismisses it. Enter/Space retain native focused-button activation. */
export function useInlineConfirmation({
  open,
  onCancel,
  onLeave = onCancel,
}: {
  open: boolean
  onCancel: () => void
  onLeave?: () => void
}) {
  const { win, doc } = useHostWindow()
  const root = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (open) cancel.current?.focus()
  }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onLeave()
    }
    const key = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        doc.querySelector('[role="menu"], [data-model-picker]')
      )
        return
      event.preventDefault()
      event.stopImmediatePropagation()
      onCancel()
    }
    doc.addEventListener('pointerdown', outside, true)
    win.addEventListener('keydown', key, true)
    return () => {
      doc.removeEventListener('pointerdown', outside, true)
      win.removeEventListener('keydown', key, true)
    }
  }, [open, onCancel, onLeave, win, doc])
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (
      open &&
      event.relatedTarget &&
      !event.currentTarget.contains(event.relatedTarget as Node) &&
      !(event.relatedTarget as Element).closest?.('[role="menu"], [data-model-picker]')
    )
      onLeave()
  }
  return { root, cancel, onBlur }
}
