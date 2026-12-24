import { useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, CaretLeft } from '@phosphor-icons/react'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { GOOGLE_SERVICES, GOOGLE_SETUP_DOCS, type GalleryEntry, type GoogleServiceId } from '../../shared/externalTools/gallery'
import type { GoogleSetupResult } from '../../shared/externalTools/types'
import { messageText } from '../../shared/i18n'
import { PreviewTag, ServiceMark } from './GalleryCard'

const services = Object.keys(GOOGLE_SERVICES) as GoogleServiceId[]
const consoleLibrary = 'https://console.cloud.google.com/apis/library/'
const serviceApis = {
  gmail: { host: 'gmail.googleapis.com', app: 'externalTools:google.gmailApi', mcp: 'externalTools:google.gmailMcpApi' },
  'google-calendar': { host: 'calendar-json.googleapis.com', app: 'externalTools:google.calendarApi', mcp: 'externalTools:google.calendarMcpApi' },
  'google-drive': { host: 'drive.googleapis.com', app: 'externalTools:google.driveApi', mcp: 'externalTools:google.driveMcpApi' },
} as const

function GoogleSetupLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} onClick={event => {
    event.preventDefault()
    window.electronAPI.openExternalUrl(href)
  }}>{children} <ArrowUpRight size={13} aria-hidden="true" /></a>
}

function SetupStep({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return <div className="external-tools-google-step">
    <span aria-hidden="true" className="external-tools-step-number">{number}</span>
    <div><h3>{title}</h3>{children}</div>
  </div>
}

export function GoogleWorkspaceSetup({ entry, onBack, onAdded, onGuide }: {
  entry: GalleryEntry
  onBack: () => void
  onAdded: () => void
  onGuide: () => void
}) {
  const t = useT()
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [selected, setSelected] = useState<GoogleServiceId[]>([...services])
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<GoogleSetupResult>()
  const adminError = result?.error?.step === 'admin' ? result.error.reason : undefined
  const clientError = result?.error?.step === 'client' ? result.error.reason : undefined
  const failedServices = result?.failed.map(({ service }) => t(GOOGLE_SERVICES[service].name)) ?? []

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !clientId.trim() || !clientSecret.trim() || !selected.length) return
    setBusy(true)
    setResult(undefined)
    try {
      const next = await window.electronAPI.externalTools.googleSetup({ clientId, clientSecret, services: selected })
      setResult(next)
      if (next.added.length) setClientSecret('')
      if (next.added.length && !next.failed.length) onAdded()
    } catch {
      setResult({ added: [], failed: [], error: { step: 'client', reason: { key: 'externalTools:errors.saveFailed' } } })
    } finally {
      setBusy(false)
    }
  }

  function back() {
    if (busy) void window.electronAPI.externalTools.cancelSignIn('google-workspace')
    onBack()
  }

  return (
    <form className="external-tools-google" onSubmit={event => void submit(event)} aria-labelledby="google-workspace-title">
      <button className="external-tools-back" type="button" onClick={back}><CaretLeft size={13} /> {t('externalTools:gallery.tab')}</button>
      <header className="external-tools-google-heading">
        <ServiceMark entry={entry} />
        <div><h2 id="google-workspace-title">{t('externalTools:google.title')} <PreviewTag /></h2>
          <p>{t('externalTools:google.services')}</p></div>
      </header>
      <p className="external-tools-intro">{t('externalTools:google.intro')}</p>
      <div className="external-tools-google-steps">
        <SetupStep number={1} title={t('externalTools:google.follow')}>
          <p><Trans ns="externalTools" i18nKey="google.setup" /></p>
          <p><Trans ns="externalTools" i18nKey="google.enableApis" /></p>
          <table className="external-tools-google-apis">
            <thead><tr>
              <th scope="col">{t('externalTools:google.apiApp')}</th>
              <th scope="col">{t('externalTools:google.apiProduct')}</th>
              <th scope="col">{t('externalTools:google.apiMcp')}</th>
            </tr></thead>
            <tbody>{services.map(service => {
              const { name, url } = GOOGLE_SERVICES[service]
              const { host, app, mcp } = serviceApis[service]
              return <tr key={service}>
                <th scope="row">{t(name)}</th>
                <td><GoogleSetupLink href={consoleLibrary + host}>{t(app)}</GoogleSetupLink></td>
                <td><GoogleSetupLink href={consoleLibrary + new URL(url).hostname}>{t(mcp)}</GoogleSetupLink></td>
              </tr>
            })}</tbody>
          </table>
          <small>{t('externalTools:google.consent')}</small>
          <small>{t('externalTools:google.admin')}</small>
          <GoogleSetupLink href={GOOGLE_SETUP_DOCS}>{t('externalTools:google.docs')}</GoogleSetupLink>
          {adminError && <p className="external-tools-field-error" role="alert">{messageText(adminError)}</p>}
        </SetupStep>
        <SetupStep number={2} title={t('externalTools:google.paste')}>
          <label className="external-tools-field">
            {t('externalTools:google.clientId')}
            <input required value={clientId} disabled={busy} onChange={event => setClientId(event.target.value)} autoComplete="off" />
          </label>
          <div className="external-tools-field">
            <label htmlFor="google-workspace-client-secret">{t('externalTools:google.clientSecret')}</label>
            <input id="google-workspace-client-secret" required value={clientSecret} disabled={busy}
              type="password" autoComplete="new-password" aria-describedby="google-workspace-secret-help"
              aria-invalid={!!clientError} onChange={event => setClientSecret(event.target.value)} />
            <small id="google-workspace-secret-help">{t('externalTools:google.secretHelp')}</small>
            {clientError && <p className="external-tools-field-error" role="alert">{messageText(clientError)}</p>}
          </div>
        </SetupStep>
        <SetupStep number={3} title={t('externalTools:google.choose')}>
          {services.map(service => (
            <label className="external-tools-check" key={service}>
              <input type="checkbox" checked={selected.includes(service)} disabled={busy || (selected.length === 1 && selected.includes(service))}
                onChange={event => setSelected(current => event.target.checked ? [...current, service] : current.filter(id => id !== service))} />
              {t(GOOGLE_SERVICES[service].name)}
            </label>
          ))}
          <small>{t('externalTools:google.chooseHelp')}</small>
          {result?.failed.map(({ service, health }) => <p key={service} role="alert" className="external-tools-field-error">
            {t('externalTools:google.failedService', { service: t(GOOGLE_SERVICES[service].name), reason: health.reason ? messageText(health.reason) : t('externalTools:health.notWorking') })}
          </p>)}
          {failedServices.length > 0 && <small>{t('externalTools:google.failedServiceHelp', {
            services: new Intl.ListFormat(undefined, { type: 'conjunction' }).format(failedServices),
          })}</small>}
        </SetupStep>
      </div>
      <div className="external-tools-button-row">
        <button className="external-tools-button" data-primary type="submit" disabled={busy || !clientId.trim() || !clientSecret.trim()}>
          {t(busy ? 'externalTools:health.connecting' : 'externalTools:google.signIn')}
        </button>
        <button className="external-tools-button" type="button" onClick={busy ? back : onGuide}>
          {t(busy ? 'externalTools:gallery.cancel' : 'externalTools:google.walkthrough')}
        </button>
      </div>
    </form>
  )
}
