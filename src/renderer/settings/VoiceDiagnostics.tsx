import { CaretRight } from '@phosphor-icons/react'
import { useT } from '../i18n'
import type { AppKey } from '../../shared/i18n'
import { useEffect, useState } from 'react'
import type {
  SpeechChainEntry,
  SpeechKeyStatus,
  VoiceDiagnostics as DiagnosticReport,
} from '../../shared/voice'
import { speechEntryKey, speechEntryProblem, speechServiceName } from '../../shared/voice'
import { SecondaryButton } from './SettingsComponents'
import { speechChoices, speechEntryLabel, speechEntryParts, speechSlotName } from './SpeechChain'

// Resource keys, resolved at render.
const adviceKeys = {
  auth: 'settings:voice.diagnostics.advice.auth',
  'rate-limit': 'settings:voice.diagnostics.advice.rateLimit',
  network: 'settings:voice.diagnostics.advice.network',
  timeout: 'settings:voice.diagnostics.advice.timeout',
  service: 'settings:voice.diagnostics.advice.service',
  'mic-blocked': 'settings:voice.diagnostics.advice.micBlocked',
  'not-set-up': 'settings:voice.diagnostics.advice.notSetUp',
} as const satisfies Record<string, AppKey>
type Attempt = DiagnosticReport['attempts'][number]
/** Deepgram and Groq say whether their key is there; an endpoint, whether it can be used
 *  (it needs no key). */
function statusKey(entry: SpeechChainEntry, missing: boolean, latest: Attempt | undefined): AppKey {
  if (entry.service === 'speech-server') {
    const outcome = !latest ? 'NotTested' : latest.outcome === 'success' ? 'Succeeded' : 'Failed'
    return `settings:voice.diagnostics.status.${missing ? 'skipped' : 'ready'}${outcome}`
  }
  if (missing) {
    return !latest
      ? 'settings:voice.diagnostics.status.noKeyNotTested'
      : latest.outcome === 'success'
        ? 'settings:voice.diagnostics.status.noKeySucceeded'
        : 'settings:voice.diagnostics.status.noKeyFailed'
  }
  return !latest
    ? 'settings:voice.diagnostics.status.keyNotTested'
    : latest.outcome === 'success'
      ? 'settings:voice.diagnostics.status.keySucceeded'
      : 'settings:voice.diagnostics.status.keyFailed'
}
/** Whether an attempt was made with this entry's service and model. */
function attemptOf(attempt: Attempt, entry: SpeechChainEntry, keys: SpeechKeyStatus): boolean {
  if (attempt.service !== entry.service) return false
  if (entry.service !== 'speech-server') return true
  return (
    attempt.serviceLabel === speechEntryParts(entry, keys).service &&
    (attempt.model === undefined || attempt.model === entry.model)
  )
}

/** Every speech service to show: the chain's entries in order, each with its slot, then every
 *  service set up that isn't in the chain (Voice Models Plan §7, Decision 7a). */
export function troubleshootingServices(
  chain: readonly SpeechChainEntry[],
  keys: SpeechKeyStatus
): Array<{ entry: SpeechChainEntry; slot?: string }> {
  const inChain = new Set(chain.map(speechEntryKey))
  return [
    ...chain.map((entry, index) => ({ entry, slot: speechSlotName(index) })),
    ...speechChoices(keys)
      .flatMap((group) => group.entries)
      .filter((entry) => !inChain.has(speechEntryKey(entry)))
      .map((entry) => ({ entry })),
  ]
}

/** Troubleshooting: every speech service set up, and the chain's slots, each with its latest
 *  request and a test. */
export function VoiceDiagnostics({
  keys,
  chain,
  running,
  test,
}: {
  keys: SpeechKeyStatus
  chain: SpeechChainEntry[]
  running: boolean
  test(entry: SpeechChainEntry): void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [report, setReport] = useState<DiagnosticReport>({ appVersion: '', attempts: [] })
  const [copyStatus, setCopyStatus] = useState('')
  const services = troubleshootingServices(chain, keys)
  const serviceName = (entry: SpeechChainEntry) =>
    entry.service === 'speech-server'
      ? speechEntryLabel(entry, keys)
      : speechEntryParts(entry, keys).service
  useEffect(() => {
    if (!open) return
    let disposed = false
    const refresh = () => {
      void window.electronAPI
        .voiceDiagnostics?.()
        .then((value) => {
          if (!disposed) setReport(value)
        })
        .catch(() => {
          if (!disposed) setCopyStatus(t('settings:voice.diagnostics.loadFailed'))
        })
    }
    refresh()
    const off = window.electronAPI.onVoiceDiagnosticsChanged?.(refresh)
    return () => {
      disposed = true
      off?.()
    }
  }, [open, t])
  const copy = async () => {
    try {
      const latest = await window.electronAPI.voiceDiagnostics()
      await window.electronAPI.terminalClipboardWrite(
        JSON.stringify(
          {
            appVersion: latest.appVersion,
            chain,
            // Every service shown, with its slot when it's in the chain.
            services: services.map(({ entry, slot }) => ({
              ...entry,
              name: serviceName(entry),
              slot: slot ?? null,
              usable: speechEntryProblem(entry, keys) === null,
            })),
            credentials: keys,
            attempts: latest.attempts,
          },
          null,
          2
        )
      )
      setCopyStatus(t('settings:voice.diagnostics.copied'))
    } catch {
      setCopyStatus(t('settings:voice.diagnostics.copyFailed'))
    }
  }
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="py-4 border-b border-subtle text-[13px] leading-[19.5px]"
      data-voice-diagnostics
    >
      <summary className="list-none flex items-center gap-2 cursor-pointer text-primary text-sm font-medium">
        <CaretRight
          size={12}
          className="text-muted"
          style={{ transform: open ? 'rotate(90deg)' : undefined }}
        />
        {t('settings:voice.diagnostics.title')}
      </summary>
      <p className="mt-2.5 mb-3 text-muted">{t('settings:voice.diagnostics.intro')}</p>
      {services.map(({ entry, slot }) => {
        const latest = report.attempts.find(
          (attempt) => attemptOf(attempt, entry, keys) && attempt.outcome !== 'cancelled'
        )
        const missing = speechEntryProblem(entry, keys) !== null
        const name = serviceName(entry)
        return (
          <div
            key={speechEntryKey(entry)}
            className="flex items-center gap-[14px] py-2.5 border-t border-subtle"
            data-voice-diagnostics-service={entry.service}
            data-voice-diagnostics-slot={slot}
          >
            <span className="min-w-[90px] font-medium text-primary">
              {name}
              {slot && (
                <span className="ml-2 font-normal text-muted" data-voice-diagnostics-slot-name>
                  {slot}
                </span>
              )}
            </span>
            <span className="flex-1 min-w-0 text-secondary">
              {t(statusKey(entry, missing, latest), {
                time: latest ? new Date(latest.at).toLocaleTimeString() : '',
              })}
            </span>
            <SecondaryButton
              disabled={running || missing}
              aria-label={t('settings:voice.diagnostics.test', { service: name })}
              onClick={() => test(entry)}
            >
              {t('settings:voice.diagnostics.testButton')}
            </SecondaryButton>
          </div>
        )
      })}
      <SecondaryButton onClick={() => void copy()}>
        {t('settings:voice.diagnostics.copy')}
      </SecondaryButton>
      <span role="status" className="ml-2">
        {copyStatus}
      </span>
      {!report.attempts.length && (
        <p className="my-2 text-muted">{t('settings:voice.diagnostics.empty')}</p>
      )}
      {report.attempts.map((attempt) => (
        <details key={attempt.id} className="my-2 rounded border border-subtle p-2">
          <summary className="cursor-pointer">
            {t('settings:voice.diagnostics.attempt', {
              service: speechServiceName(attempt.service, attempt.serviceLabel) ?? '',
              time: new Date(attempt.at).toLocaleTimeString(),
              stage: attempt.stage,
              duration: attempt.durationMs,
              outcome: attempt.outcome,
            })}
          </summary>
          {attempt.failure && <p className="my-1">{t(adviceKeys[attempt.failure])}</p>}
          <div className="text-muted">
            {attempt.httpStatus !== undefined && (
              <div>
                {t('settings:voice.diagnostics.httpStatus', { status: attempt.httpStatus })}
              </div>
            )}
            {attempt.closeCode !== undefined && (
              <div>{t('settings:voice.diagnostics.closeCode', { code: attempt.closeCode })}</div>
            )}
            {attempt.networkCode && (
              <div>
                {t('settings:voice.diagnostics.networkCode', { code: attempt.networkCode })}
              </div>
            )}
            {attempt.requestId && (
              <div>{t('settings:voice.diagnostics.requestId', { id: attempt.requestId })}</div>
            )}
          </div>
        </details>
      ))}
    </details>
  )
}
