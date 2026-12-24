import React, { useEffect, useState } from 'react'
import { Pulse } from '@phosphor-icons/react'
import { NOTICE_FADE_MS, NOTICE_MS, useShowRelatedStore } from '../../stores/showRelatedStore'
import { useT } from '../../i18n'

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Item 6 (I-4): "Agent activity on/off" just above the toolbar, for 1.5 s, after
 *  the hotkey, palette or menu changes the mode on this canvas. */
export function ActivityNotice({ canvasPanelId }: { canvasPanelId: string }): JSX.Element | null {
  const t = useT()
  const notice = useShowRelatedStore(s => s.notice?.canvasPanelId === canvasPanelId ? s.notice : null)
  const [fading, setFading] = useState(false)
  useEffect(() => {
    setFading(false)
    if (!notice) return
    const timer = setTimeout(() => setFading(true), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])
  if (!notice) return null
  const still = reducedMotion()
  if (fading && still) return null
  return (
    <div className="absolute inset-x-0 bottom-[72px] z-50 flex justify-center pointer-events-none">
      <div
        role="status"
        data-activity-notice={notice.on ? 'on' : 'off'}
        style={{ opacity: fading ? 0 : 1, transition: still ? 'none' : `opacity ${NOTICE_FADE_MS}ms ease-out` }}
        className="flex items-center gap-2 px-3.5 py-2 rounded-full border border-subtle bg-surface-0 shadow-[0_8px_24px_-6px_var(--shadow-node)] text-[13px] font-medium text-primary"
      >
        <Pulse size={15} weight="bold" className={notice.on ? 'text-accent' : 'text-secondary'} aria-hidden="true" />
        {t(notice.on ? 'canvas:toolbar.activityOn' : 'canvas:toolbar.activityOff')}
      </div>
    </div>
  )
}
