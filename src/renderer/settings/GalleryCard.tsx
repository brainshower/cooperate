import { Check } from '@phosphor-icons/react'
import { ExternalToolMark } from '../ui/ExternalToolMark'
import { useT } from '../i18n'
import type { GalleryEntry } from '../../shared/externalTools/gallery'
import type { ToolHealth } from '../../shared/externalTools/types'
import { messageText } from '../../shared/i18n'

export function ServiceMark({ entry }: { entry: GalleryEntry }) {
  const t = useT()
  return <ExternalToolMark toolId={entry.id} galleryId={entry.id} service={t(entry.name)} />
}

export function PreviewTag() {
  const t = useT()
  return <span className="external-tools-preview">{t('externalTools:gallery.preview')}</span>
}

interface GalleryCardProps {
  entry: GalleryEntry
  busy: boolean
  added: boolean
  failure?: ToolHealth
  onPress: () => void
  onRegistration?: () => void
}

export function GalleryCard({ entry, busy, added, failure, onPress, onRegistration }: GalleryCardProps) {
  const t = useT()
  const label = busy ? 'externalTools:health.connecting' : added ? 'externalTools:gallery.added'
    : entry.setup ? 'externalTools:gallery.setUp' : failure ? 'externalTools:health.retry' : 'externalTools:gallery.connect'
  const service = t(entry.name)
  return (
    <article className="external-tools-gallery-card" aria-label={service}>
      <ServiceMark entry={entry} />
      <div className="external-tools-gallery-card-text">
        <h3>{service}{entry.preview && <PreviewTag />}</h3>
        <p>{t(entry.cardLine)}</p>
        {failure?.reason ? <p role="alert" className="external-tools-gallery-error">{messageText(failure.reason)}</p>
          : busy && entry.signIn === 'browser' ? <p className="external-tools-gallery-waiting">{t('externalTools:gallery.waiting')}</p>
          : entry.needsLine && <p className="external-tools-gallery-need">{t(entry.needsLine)}</p>}
        {failure?.reason?.key === 'externalTools:health.oauthUnconfigured' && onRegistration &&
          <button className="external-tools-back" type="button" onClick={onRegistration}>{t('externalTools:form.registeredClient')}</button>}
      </div>
      <button type="button" className="external-tools-button" data-primary={entry.setup && !added || undefined}
        disabled={busy} aria-label={added ? t('externalTools:gallery.added') : undefined} onClick={onPress}>
        {added ? <>{t('externalTools:gallery.addedText')} <Check size={13} aria-hidden="true" /></> : t(label)}
      </button>
    </article>
  )
}
