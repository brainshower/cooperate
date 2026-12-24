import { useEffect, useRef, useState } from 'react'
import { ArrowClockwise } from '@phosphor-icons/react'
import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { TitleControlPopup } from '../panelHeader/TitleControlPopup'
import { useT } from '../i18n'
import { usePanelReload } from './panelReload'

interface Props {
  panelId?: string
  filePath: string | undefined
  diffMode: 'working' | 'staged' | undefined
  /** Resolves false when the editor has no text to reload into yet. */
  onReload: (confirmDiscard: () => Promise<boolean>) => Promise<void | boolean>
  isReloading: boolean
  message: string | null
  error: string | null
}

export default function EditorReloadControl({ panelId, filePath, diffMode, onReload, isReloading, message, error }: Props) {
  const t = useT()
  const [confirming, setConfirming] = useState(false)
  const [visibleMessage, setVisibleMessage] = useState<string | null>(null)
  const resolveRef = useRef<((approved: boolean) => void) | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (confirming) cancelRef.current?.focus()
  }, [confirming])
  useEffect(() => {
    setVisibleMessage(message)
    if (!message) return
    const timer = window.setTimeout(() => setVisibleMessage(null), 4000)
    return () => window.clearTimeout(timer)
  }, [message])
  useEffect(() => {
    setConfirming(false)
    return () => { resolveRef.current?.(false); resolveRef.current = null }
  }, [filePath])
  const finish = (approved: boolean) => {
    resolveRef.current?.(approved)
    resolveRef.current = null
    setConfirming(false)
  }
  const reload = () => onReload(() => new Promise<boolean>((resolve) => { resolveRef.current = resolve; setConfirming(true) }))
  usePanelReload(panelId, filePath && !diffMode ? async () => isReloading || reload() : null)
  if (!filePath || diffMode) return null
  return <span className="relative inline-flex">
    <HeaderIconButton ref={trigger} label={error || visibleMessage || t('panels:editor.reload.button')} disabled={isReloading}
      onClick={() => { void reload() }}>
      <ArrowClockwise size={13} className={isReloading ? 'animate-spin' : ''} />
    </HeaderIconButton>
    {(error || visibleMessage) && <span className="sr-only" role={error ? 'alert' : 'status'}>{error || visibleMessage}</span>}
    {confirming && <TitleControlPopup trigger={trigger} width={250}><div data-title-menu-ignore role="alertdialog" aria-modal="true" aria-label={t('panels:editor.reload.confirmLabel')}
      className="whitespace-normal w-[250px] max-w-[calc(100vw-2rem)] p-3 rounded-[10px] bg-surface-2 border border-strong shadow-[0_18px_40px_var(--shadow-node)]"
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') finish(false)
        if (event.key === 'Tab') {
          event.preventDefault()
          const buttons = event.currentTarget.querySelectorAll('button')
          const next = document.activeElement === buttons[0] ? buttons[1] : buttons[0]
          next?.focus()
        }
      }}>
      <p className="text-[12px] text-primary mb-3">{t('panels:editor.reload.confirmMessage')}</p>
      <div className="flex gap-2 justify-end">
        <button type="button" ref={cancelRef} onClick={() => finish(false)} className="h-6 px-2 rounded text-secondary text-[11px]">{t('panels:editor.reload.cancel')}</button>
        <button type="button" onClick={() => finish(true)} className="h-6 px-2 rounded bg-surface-4 text-primary text-[11px]">{t('panels:editor.reload.confirm')}</button>
      </div>
    </div></TitleControlPopup>}
  </span>
}
