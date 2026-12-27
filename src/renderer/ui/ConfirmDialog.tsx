import { useHostWindow } from '../lib/hostWindow'
import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { useT } from '../i18n'
import { Modal, btn } from './Modal'
/** One strong edge over the settings frame: no outer ring. */
export const CONFIRM_SURFACE = 'rounded-xl bg-surface-1 border border-strong shadow-[0_24px_64px_-12px_var(--shadow-node)]'
interface ConfirmDialogProps {
  title: string
  children: React.ReactNode
  confirmLabel: string
  onCancel: () => void
  onConfirm: () => void
  variant?: 'primary' | 'danger'
}

export function ConfirmDialog({ title, children, confirmLabel, onCancel, onConfirm, variant = 'danger' }: ConfirmDialogProps) {
  const t = useT()
  const titleId = useId()
  const { doc } = useHostWindow()
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onCancel() } }
    doc.addEventListener('keydown', key, true)
    return () => doc.removeEventListener('keydown', key, true)
  }, [doc, onCancel])
  const cancel = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { cancel.current?.focus() }, [])
  return <Modal ariaLabelledBy={titleId} onClose={onCancel} width={460} zClassName="z-[100010]" bodyClassName="p-6" surfaceClassName={CONFIRM_SURFACE} closeOnEscape={false}>
    <div data-settings-confirm data-confirm-dialog data-testid="confirm-dialog" onKeyDown={event => {
      if (event.key === 'Tab') {
        const buttons = event.currentTarget.querySelectorAll('button')
        const atEdge = event.shiftKey
          ? event.target === buttons[0]
          : event.target === buttons[buttons.length - 1]
        if (atEdge) {
          event.preventDefault()
          buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus()
        }
      }
    }}>
      <h3 data-testid="confirm-title" id={titleId} className="text-base font-semibold text-primary mb-2.5">{title}</h3>
      <div data-testid="confirm-body" className="text-[13.5px] text-secondary leading-[20.25px]">{children}</div>
      <div className="mt-5 flex justify-end gap-2.5">
        <button
          ref={cancel} data-testid="confirm-cancel"
          data-focus-default
          className={`${btn.secondary} focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-[var(--border-focus)]`}
          onClick={onCancel}
        >{t('common:actions.cancel')}</button>
        <button data-testid="confirm-action" className={variant === 'primary' ? btn.primary : btn.dangerOutline} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </div>
  </Modal>
}
