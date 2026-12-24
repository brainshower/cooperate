// =============================================================================
// Forget a server (Build Spec C-44; Remote Works Like Local REQ-031, REQ-018's
// screen): the … at the server's heading in the list (F1), the confirm (F2), and
// when the server can't be reached, the second confirm (F3): forgotten on this
// computer only, its key left on the server, where its list of computers can
// remove it. Nothing on the server is deleted.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { DotsThree } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn } from '../ui/Modal'
import { ChooserMenu } from './ChooserMenu'
import { ChooserStepFrame } from './ChooserStepFrame'

/** F1: the heading's … with its one item. */
export function ServerHeadingMore({ server, onForget }: { server: string; onForget: () => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={ref}
        type="button"
        data-chooser-server-more
        aria-label={t('workspace:chooser.moreServer', { server })}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`ml-auto mr-[10px] h-4 w-4 flex-none items-center justify-center text-muted ${open ? 'inline-flex' : 'inline-flex opacity-0 group-hover/server:opacity-100 focus-visible:opacity-100'}`}
      >
        <DotsThree size={16} weight="bold" />
      </button>
      {open && ref.current && (
        <ChooserMenu
          use="server-more"
          anchor={ref.current}
          width={202}
          align="right"
          // 1 px below the heading row, its right edge 18 px left of the … (C-32's table).
          below={ref.current.closest<HTMLElement>('[data-chooser-group]')}
          offset={1}
          dx={-20}
          onClose={() => setOpen(false)}
          items={[{ key: 'forget', label: t('workspace:chooser.forget.item'), danger: true, onChoose: onForget }]}
        />
      )}
    </>
  )
}

/** F2, then F3 when the server can't be reached. */
export function ForgetServerStep({ server, recordId, onDone, onBack }: {
  server: string
  recordId: string
  /** Forgotten here (its key removed there, or left when it couldn't be reached). */
  onDone: () => void
  onBack: () => void
}) {
  const t = useT()
  /** F3: the server wasn't reached. */
  const [unreachable, setUnreachable] = useState(false)
  const [asking, setAsking] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // Cancel is focused on F2 and again on F3.
  useEffect(() => { cancelRef.current?.focus() }, [unreachable])

  const forget = async () => {
    setAsking(true)
    const result = await window.electronAPI.serverForget(recordId, unreachable ? { evenIfUnreachable: true } : undefined).catch(() => null)
    setAsking(false)
    if (result?.forgotten) { onDone(); return }
    // Not reached (or not answered): the second confirm.
    setUnreachable(true)
  }

  return (
    <ChooserStepFrame
      key={unreachable ? 'f3' : 'f2'}
      step={unreachable ? 'forget-server-f3' : 'forget-server-f2'}
      title={t('workspace:chooser.forget.title', { server })}
      onBack={onBack}
      footer={<>
        <button ref={cancelRef} type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>
        <button type="button" data-chooser-forget className={btn.dangerOutline} disabled={asking} onClick={() => { void forget() }}>
          {t('workspace:chooser.forget.confirm')}
        </button>
      </>}
    >
      <p className="text-[14px] leading-[21px] text-secondary">
        {unreachable ? t('workspace:chooser.forget.unreachableBody', { server }) : t('workspace:chooser.forget.body', { server })}
      </p>
    </ChooserStepFrame>
  )
}
