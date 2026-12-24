import { useRef, useState, type ReactNode } from 'react'
import { useT } from '../i18n'
import { btn } from './Modal'
import { useInlineConfirmation } from './useInlineConfirmation'
import { useHostWindow } from '../lib/hostWindow'
export function TwoStepButton({ children, confirmLabel, message, onConfirm, disabled }: {
  children: ReactNode
  confirmLabel: string
  message: string
  onConfirm: () => void | Promise<void>
  disabled?: boolean
}) {
  const t = useT()
  const { win } = useHostWindow()
  const [confirming, setConfirming] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const dismiss = () => { setConfirming(false); win.requestAnimationFrame(() => trigger.current?.focus()) }
  const {root,cancel,onBlur}=useInlineConfirmation({open:confirming,onCancel:dismiss,onLeave:()=>setConfirming(false)})
  return <div role="group" aria-label={confirming ? message : undefined} ref={root} onBlur={onBlur} data-settings-confirm={confirming || undefined}>
    {confirming ? <div className="flex items-center gap-2.5 text-[13px] text-secondary">
      <button
        ref={cancel}
        data-focus-default
        className={`${btn.secondary} focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-[var(--border-focus)]`}
        onClick={dismiss}
      >{t('common:actions.cancel')}</button>
      <button className={`${btn.dangerOutline} whitespace-nowrap`} onClick={() => { setConfirming(false); void onConfirm() }}>{confirmLabel}</button>
    </div> : <button ref={trigger} className={btn.secondary} disabled={disabled} onClick={() => setConfirming(true)}>{children}</button>}
  </div>
}
