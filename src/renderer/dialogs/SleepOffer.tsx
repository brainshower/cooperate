// =============================================================================
// SleepOffer — the once-only offer to change the machine's own sleep setting
// (Always-On Server REQ-011; Build Spec C-10).
//
// The ConfirmDialog shell with a non-destructive pair: "Leave it as it is"
// (focused) and "Turn off sleep". Escape closes it WITHOUT an answer, so a stray
// key never declines for good; only the button records "no". It shows only at
// the server's own window: a joining screen never shows it (REQ-011 AC5, Matt,
// 2026-12-08).
// =============================================================================

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import { Modal, btn } from '../ui/Modal'
import { CONFIRM_SURFACE } from '../ui/ConfirmDialog'
import { useHostWindow } from '../lib/hostWindow'
import { showTransientNotice } from '../ui/transientNoticeStore'
import type { SleepOfferAnswer } from '../../shared/sleepSetting'

export interface SleepOfferProps {
  onAnswer: (answer: SleepOfferAnswer) => void
}

export function SleepOffer({ onAnswer }: SleepOfferProps) {
  const t = useT()
  const titleId = useId()
  const { doc } = useHostWindow()
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      onAnswer('dismissed')
    }
    doc.addEventListener('keydown', key, true)
    return () => doc.removeEventListener('keydown', key, true)
  }, [doc, onAnswer])
  const decline = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { decline.current?.focus() }, [])
  return (
    <Modal ariaLabelledBy={titleId} onClose={() => onAnswer('dismissed')} width={460} zClassName="z-[100010]" bodyClassName="p-6" surfaceClassName={CONFIRM_SURFACE} closeOnEscape={false}>
      <div
        data-sleep-offer="here"
        onKeyDown={event => {
          if (event.key !== 'Tab') return
          const buttons = event.currentTarget.querySelectorAll('button')
          const atEdge = event.shiftKey ? event.target === buttons[0] : event.target === buttons[buttons.length - 1]
          if (atEdge) {
            event.preventDefault()
            buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus()
          }
        }}
      >
        <h3 id={titleId} className="text-base font-semibold text-primary mb-2.5">
          {t('server:sleepOffer.titleHere')}
        </h3>
        <div className="text-[13.5px] text-secondary leading-[20.25px]">
          <p className="mb-2.5">{t('server:sleepOffer.bodyHere')}</p>
          <p className="mb-2.5">{t('server:sleepOffer.changeHere')}</p>
        </div>
        <div className="mt-5 flex justify-end gap-2.5">
          <button
            ref={decline}
            data-focus-default
            className={`${btn.secondary} focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-[var(--border-focus)]`}
            onClick={() => onAnswer('no')}
          >{t('server:sleepOffer.decline')}</button>
          <button className={btn.primary} onClick={() => onAnswer('yes')}>{t('server:sleepOffer.accept')}</button>
        </div>
      </div>
    </Modal>
  )
}

/** Shows the offer when main asks this window (the server's own window), and
 *  reports a change that didn't go through with the transient notice. */
export function SleepOfferHost() {
  const t = useT()
  const [request, setRequest] = useState<number | null>(null)
  useEffect(() => {
    let active = true
    const stop = window.electronAPI.onSleepOffer(setRequest)
    // An offer asked for before this window was listening (it just opened).
    void window.electronAPI.pendingSleepOffer?.().then(id => { if (active && id !== null) setRequest(id) })
    return () => { active = false; stop() }
  }, [])
  if (request === null) return null
  const answer = (choice: SleepOfferAnswer) => {
    // The dialog closes at once: after a yes the system's own prompt follows.
    setRequest(null)
    void window.electronAPI.answerSleepOffer(request, choice).then(result => {
      if (!result.ok) {
        const text = t('server:sleepOffer.failed')
        showTransientNotice({ state: 'error', lead: text, text })
      }
    })
  }
  return <SleepOffer onAnswer={answer} />
}
