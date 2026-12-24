import { useRef, useState } from 'react'
import { CaretLeft } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { GALLERY } from '../../shared/externalTools/gallery'
import type { ToolHealth, ToolRecord } from '../../shared/externalTools/types'
import { GalleryCard } from './GalleryCard'
import { PasteTool } from './PasteTool'
import { AddToolForm } from './AddToolForm'
import { GoogleWorkspaceSetup } from './GoogleWorkspaceSetup'

const ADD_TABS = ['tab', 'paste', 'form'] as const

export function AddTool({ tools, onBack, onOpen, onGuide, onBuiltIn }: {
  tools: ToolRecord[]
  onBack: () => void
  onOpen: (toolId: string) => void
  onGuide: () => void
  onBuiltIn: (id: string) => void
}) {
  const t = useT()
  const [tab, setTab] = useState<'tab' | 'paste' | 'form'>('tab')
  const [registration, setRegistration] = useState<{ name: string; url?: string }>()
  const [google, setGoogle] = useState(false)
  const [busy, setBusy] = useState<string[]>([])
  const inFlight = useRef(new Set<string>())
  const [failures, setFailures] = useState<Record<string, ToolHealth>>({})

  async function connect(id: string) {
    if (inFlight.current.has(id)) return
    inFlight.current.add(id)
    setBusy(current => [...current, id])
    setFailures(current => {
      const { [id]: _previous, ...remaining } = current
      return remaining
    })
    try {
      const result = await window.electronAPI.externalTools.connectGallery(id)
      if (result.health.status !== 'connected') setFailures(current => ({ ...current, [id]: result.health }))
    } catch {
      setFailures(current => ({ ...current, [id]: { status: 'not-working', reason: { key: 'externalTools:errors.saveFailed' } } }))
    } finally {
      inFlight.current.delete(id)
      setBusy(current => current.filter(entry => entry !== id))
    }
  }

  return (
    <div className="external-tools-add" data-external-tools-page>
      {google ? (
        <GoogleWorkspaceSetup entry={GALLERY[0]} onBack={() => setGoogle(false)} onAdded={() => setGoogle(false)} onGuide={onGuide} />
      ) : <>
        <button type="button" className="external-tools-back" onClick={onBack}>
          <CaretLeft size={13} /> {t('externalTools:gallery.back')}
        </button>
        <header>
          <h2 className="external-tools-title">{t('externalTools:gallery.title')}</h2>
          <p className="external-tools-intro">{t('externalTools:gallery.intro')}</p>
        </header>
        <div className="external-tools-tabs" role="tablist" aria-label={t('externalTools:gallery.title')}>
          {ADD_TABS.map(id => <button key={id} role="tab" aria-selected={tab === id}
            type="button" onClick={() => { setRegistration(undefined); setTab(id) }}>{t(`externalTools:gallery.${id}`)}</button>)}
        </div>
        {tab === 'paste' ? <PasteTool records={tools} onAdded={onOpen} onCancel={onBack} onBuiltIn={onBuiltIn} />
          : tab === 'form' ? <AddToolForm tools={tools} registered={registration} onDone={tool => onOpen(tool.id)} onCancel={onBack} />
          : <>
        <div className="external-tools-gallery">
          {GALLERY.map(entry => {
            const added = tools.find(tool => tool.galleryId === entry.id)
            return <GalleryCard key={entry.id} entry={entry} busy={busy.includes(entry.id)} added={!!added}
              failure={failures[entry.id]} onRegistration={() => { setRegistration({ name: t(entry.name), url: entry.url }); setTab('form') }} onPress={() => {
                if (added) onOpen(added.id)
                else if (entry.setup) setGoogle(true)
                else void connect(entry.id)
              }} />
          })}
        </div>
        <p className="external-tools-gallery-footer">{t('externalTools:gallery.footer')}</p>
          </>}
      </>}
    </div>
  )
}
