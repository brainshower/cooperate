import "./flagNoteBox.css"

import { Flag, X } from '@phosphor-icons/react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ComposerDictation } from '../../chat/ComposerDictation'
import { COMPOSER_POPOVER_SURFACE } from '../../../agent/renderer/AgentPanelChrome'
import { useAppStore } from '../../stores/appStore'
import { useServedSettings } from '../../settings/SideMark'
import type { CaptureOverview } from '../../../shared/optimizationCapture'
import { useT } from '../../i18n'
import { IS_MAC } from '../../lib/platform'
import { MAC_CHROME_HEIGHT } from '../../shells/MacWindowChrome'
import { showTransientNotice } from '../../ui/transientNoticeStore'
import { btn } from '../../ui/Modal'
import { voiceController } from '../../voice/voiceRuntime'
import { crumbsFor } from '../readoutModel'
import { flagUnavailableNotice } from './flagAction'
import { flagPlacement } from './flagPlacement'
import { useFlagStore, type FlagDraft } from './flagStore'

export function FlagNoteBoxHost() {
  const draft = useFlagStore(state => state.draft)
  const workspaceId = useAppStore(state => state.selectedWorkspaceId)
  const served = useServedSettings()
  useEffect(() => {
    let current = true
    const stop = window.electronAPI.onCaptureStatusChanged?.(status => {
      current = false
      useFlagStore.setState({ localStatus: status })
    })
    void window.electronAPI.captureGet?.().then(view => {
      if (current && view) useFlagStore.setState({ localStatus: view.status })
    }).catch(() => {})
    return () => { current = false; stop?.() }
  }, [])
  useEffect(() => {
    useFlagStore.setState({ server: null })
    if (!served?.reachable || served.workspaceId !== workspaceId) return
    let active = true
    const refresh = () => {
      void window.electronAPI.captureServer(workspaceId, 'get', []).then(result => {
        if (active) useFlagStore.setState({ server: result as CaptureOverview | null })
      }).catch(() => {})
    }
    refresh()
    const stop = window.electronAPI.onCaptureServerChanged?.(changed => { if (changed === workspaceId) refresh() })
    const timer = setInterval(refresh, 1500)
    return () => { active = false; clearInterval(timer); stop?.() }
  }, [served?.reachable, served?.workspaceId, workspaceId])
  return draft ? createPortal(<FlagNoteBox draft={draft} />, document.body) : null
}

function FlagNoteBox({ draft }: { draft: FlagDraft }) {
  const t = useT()
  const title = useId()
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const focusRequest = useFlagStore(state => state.focusRequest)
  const working = useRef(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState(false)
  const [placed, setPlaced] = useState<{ left: number; top: number }>()
  useLayoutEffect(() => {
    const surface = box.current
    if (!surface) return
    const position = () => {
      const next = flagPlacement({
        width: window.innerWidth, height: window.innerHeight, title: IS_MAC ? MAC_CHROME_HEIGHT : 28
      }, draft.panel, surface.offsetHeight)
      setPlaced(current => current?.left === next.left && current.top === next.top ? current : next)
    }
    position()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position)
    resize?.observe(surface)
    window.addEventListener('resize', position)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [draft])
  const visible = placed !== undefined
  useLayoutEffect(() => {
    if (visible) field.current?.focus({ preventScroll: true })
  }, [visible, focusRequest])
  useLayoutEffect(() => {
    if (!field.current) return
    field.current.style.height = '0'
    field.current.style.height = Math.min(200, Math.max(96, field.current.scrollHeight + 2)) + 'px'
  }, [note])

  const close = () => {
    useFlagStore.setState({ draft: null })
    draft.focus?.focus({ preventScroll: true })
  }
  const save = async () => {
    if (working.current) return
    working.current = true
    setError(false)
    try {
      const outcome = await window.electronAPI.captureFlag(field.current?.value ?? note, draft.envelope, draft.workspaceId)
      if (useFlagStore.getState().draft !== draft) return
      if (outcome === 'unavailable') { flagUnavailableNotice(draft.server); return }
      if (outcome !== 'written') { setError(true); return }
      close()
      const saved = t('context:flag.saved')
      showTransientNotice({ state: 'success', icon: 'check', lead: saved, text: saved })
    } catch { setError(true) }
    finally { working.current = false }
  }

  return <div ref={box} data-flag-note-box className={`flag-note-box ${COMPOSER_POPOVER_SURFACE}`} role="dialog" aria-labelledby={title}
    style={{ ...placed, visibility: placed ? undefined : 'hidden' }}
    onKeyDown={event => {
      if (voiceController.getSnapshot().kind === 'recording') return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
      if (event.key === 'Enter' && !event.shiftKey && event.target === field.current) {
        event.preventDefault(); event.stopPropagation(); void save()
      }
    }}>
    <div className="flex items-center gap-2">
      <Flag size={16} className="text-[var(--activity-orange)]" aria-hidden />
      <h3 id={title} className="flex-1 text-sm font-semibold text-primary">{t('context:flag.title')}</h3>
      <button type="button" className="grid size-6 place-items-center rounded-lg text-secondary hover:bg-hover hover:text-primary" onClick={close} aria-label={t('common:actions.cancel')}>
        <X size={14} aria-hidden />
      </button>
    </div>
    <div className="cx-crumbs flag-note-crumbs">
      {crumbsFor(draft.envelope).map((crumb, i) => <span key={i} className="cx-crumb" data-focus={crumb.focus ? '' : undefined}>
        <span className="cx-crumb-kind">{crumb.kind}</span>
        <span className="cx-crumb-label">{crumb.label}</span>
      </span>)}
    </div>
    <div className="relative mt-3">
      <textarea ref={field} rows={3} className="flag-note-field" value={note} maxLength={60000}
        onInput={event => setNote(event.currentTarget.value)} onChange={event => setNote(event.target.value)}
        aria-label={t('context:flag.fieldLabel')} placeholder={t('context:flag.placeholder')} />
      <div className="absolute right-[5px] top-[5px]"><ComposerDictation textareaRef={field} disabled={false} /></div>
    </div>
    {error && <p className="mt-2 text-[13px] text-status-failed" role="alert">{t('context:flag.failed')}</p>}
    <div className="mt-3.5 flex justify-end gap-2.5">
      <button type="button" className={btn.secondary} onClick={close}>{t('common:actions.cancel')}</button>
      <button type="button" className={btn.primary} onClick={() => void save()}>{t('context:flag.save')}</button>
    </div>
  </div>
}
