import { Trans } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, Warning, X } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { t as translate } from '../../shared/i18n'
import {
  SPEECH_CHAIN_MAX,
  SPEECH_LABELS,
  speechEntryKey,
  speechEntryShowsWords,
  speechEntryProblem,
  type HostedSpeechServiceId,
  type SpeechChainEntry,
  type SpeechKeyStatus,
} from '../../shared/voice'
import { Select } from './SettingsComponents'
import { SettingsLink } from './SettingsLink'

// Third-party model names: not translated.
const HOSTED_MODEL_NAMES: Record<HostedSpeechServiceId, string> = {
  deepgram: 'Nova-3',
  groq: 'Whisper Turbo',
}

/** Names as one list: "Primary", "Primary and Fallback 1", "Deepgram, Groq and Speech box". */
export function joinedList(names: string[]): string {
  if (names.length < 2) return names[0] ?? ''
  if (names.length === 2)
    return translate('settings:connections.joinedNames', { first: names[0], second: names[1] })
  return translate('settings:connections.listLast', {
    list: names.slice(0, -1).join(translate('settings:connections.listSeparator')),
    last: names[names.length - 1],
  })
}

/** A slot's name: Primary, Fallback 1, Fallback 2… */
export function speechSlotName(index: number): string {
  return index === 0
    ? translate('settings:voice.speech.chain.primary')
    : translate('settings:voice.speech.chain.fallback', { n: index })
}

/** The endpoint an entry names, when it is still there. */
function endpointOf(entry: SpeechChainEntry, status: SpeechKeyStatus) {
  return entry.service === 'speech-server'
    ? status.endpoints?.find((endpoint) => endpoint.id === entry.endpointId)
    : undefined
}

/** An entry's service and model, for showing: Deepgram and Nova-3, or the endpoint's name and
 *  the model (a removed endpoint has no name left). */
export function speechEntryParts(
  entry: SpeechChainEntry,
  status: SpeechKeyStatus
): { service: string; model: string } {
  if (entry.service !== 'speech-server')
    return { service: SPEECH_LABELS[entry.service], model: HOSTED_MODEL_NAMES[entry.service] }
  return {
    service:
      endpointOf(entry, status)?.name ?? translate('settings:voice.speech.chain.removedServer'),
    model: entry.model ?? '',
  }
}

/** One entry as a single item: "Deepgram · Nova-3", "Speech box · speech-model-small". */
export function speechEntryLabel(entry: SpeechChainEntry, status: SpeechKeyStatus): string {
  return translate('settings:voice.speech.chain.entry', speechEntryParts(entry, status))
}

/** Every entry that can be picked now, grouped by where the text comes from: Deepgram and Groq
 *  when their keys are there, then each endpoint with speech models, one entry per model. */
export function speechChoices(
  status: SpeechKeyStatus
): Array<{ label: string; entries: SpeechChainEntry[] }> {
  const groups: Array<{ label: string; entries: SpeechChainEntry[] }> = []
  for (const service of ['deepgram', 'groq'] as const)
    if (status[service] !== 'missing')
      groups.push({ label: SPEECH_LABELS[service], entries: [{ service }] })
  for (const endpoint of status.endpoints ?? [])
    if (endpoint.speechModels.length)
      groups.push({
        label: endpoint.name,
        entries: endpoint.speechModels.map((model) => ({
          service: 'speech-server' as const,
          endpointId: endpoint.id,
          model,
        })),
      })
  return groups
}

/** Whether any speech service is set up: a Deepgram or Groq key, or an endpoint with speech models. */
export function speechSetUp(status: SpeechKeyStatus): boolean {
  return speechChoices(status).length > 0
}

// An option's value: the entry's key with readable separators (endpoint ids have no colon).
const optionValue = (entry: SpeechChainEntry) =>
  entry.service === 'speech-server' ? `endpoint:${entry.endpointId}:${entry.model}` : entry.service
function entryOfValue(value: string): SpeechChainEntry | undefined {
  if (value === 'deepgram' || value === 'groq') return { service: value }
  const match = /^endpoint:([^:]+):([\s\S]+)$/.exec(value)
  return match ? { service: 'speech-server', endpointId: match[1], model: match[2] } : undefined
}

/** The speech chain editor (Build Spec C-01): the Primary, then the fallbacks in the order
 *  they're tried, each a service and model. An entry that can't be used stays in its place,
 *  says why and is skipped; nothing is swapped in by itself. */
export function SpeechChain({
  chain,
  status,
  onChange,
}: {
  chain: SpeechChainEntry[]
  status: SpeechKeyStatus
  onChange: (chain: SpeechChainEntry[]) => void
}) {
  const t = useT()
  const groups = speechChoices(status)
  if (!groups.length)
    return (
      <ol className="speech-chain" data-speech-chain>
        <li className="speech-chain-slot" data-speech-slot={0}>
          <span className="speech-chain-label speech-chain-label-primary">
            {speechSlotName(0)}
          </span>
          <Select
            fill
            disabled
            ariaLabel={t('settings:voice.speech.chain.primaryPicker')}
            value=""
            options={[{ value: '', label: t('settings:voice.speech.chain.nothing') }]}
            onChange={() => {}}
          />
        </li>
      </ol>
    )
  const used = new Set(chain.map(speechEntryKey))
  const next = groups
    .flatMap((group) => group.entries)
    .find((entry) => !used.has(speechEntryKey(entry)))
  const move = (from: number, to: number) => {
    const moved = [...chain]
    ;[moved[from], moved[to]] = [moved[to], moved[from]]
    onChange(moved)
  }
  return (
    <ol className="speech-chain" data-speech-chain>
      {chain.map((entry, index) => {
        const slot = speechSlotName(index)
        const problem = speechEntryProblem(entry, status)
        const parts = speechEntryParts(entry, status)
        const key = speechEntryKey(entry)
        const listed = groups.some((group) =>
          group.entries.some((choice) => speechEntryKey(choice) === key)
        )
        return (
          <li
            key={key}
            className="speech-chain-slot"
            data-speech-slot={index}
            data-unusable={problem ?? undefined}
          >
            <span
              className={`speech-chain-label${index === 0 ? ' speech-chain-label-primary' : ''}`}
            >
              {slot}
            </span>
            <div className="min-w-0">
              <Select
                fill
                ariaLabel={index === 0 ? t('settings:voice.speech.chain.primaryPicker') : slot}
                value={optionValue(entry)}
                shownValue={speechEntryLabel(entry, status)}
                // An entry no longer offered keeps its place in the list, so the slot never
                // shows another service as if it had been swapped in.
                options={
                  listed ? [] : [{ value: optionValue(entry), label: parts.model, disabled: true }]
                }
                groups={groups.map((group) => ({
                  label: group.label,
                  options: group.entries.map((choice) => ({
                    value: optionValue(choice),
                    label: speechEntryParts(choice, status).model,
                    disabled: speechEntryKey(choice) !== key && used.has(speechEntryKey(choice)),
                  })),
                }))}
                onChange={(value) => {
                  const picked = entryOfValue(value)
                  if (picked) onChange(chain.map((current, i) => (i === index ? picked : current)))
                }}
              />
              {/* What the entry can do (or "Skipped"), under the picker (Build Spec C-01). */}
              <span className="speech-chain-tag">
                {problem
                  ? t('settings:voice.speech.chain.skipped')
                  : speechEntryShowsWords(entry)
                    ? t('settings:voice.speech.chain.canStream')
                    : t('settings:voice.speech.chain.afterStop')}
              </span>
              {problem && (
                <p className="speech-chain-note" data-speech-problem={problem}>
                  <Warning size={13} aria-hidden />
                  <span>
                    {problem === 'key-missing' ? (
                      <Trans
                        ns="settings"
                        i18nKey="voice.speech.chain.keyMissing"
                        values={{ service: parts.service }}
                        components={{
                          target: <SettingsLink section="connections" anchor="voice" />,
                          // The link and its full stop never break apart.
                          keep: <span className="speech-chain-note-keep" />,
                        }}
                      />
                    ) : problem === 'model-gone' ? (
                      t('settings:voice.speech.chain.modelGone', { server: parts.service })
                    ) : (
                      t('settings:voice.speech.chain.endpointRemoved')
                    )}
                  </span>
                </p>
              )}
            </div>
            <span className="speech-chain-actions">
              {index > 0 && (
                <>
                  <button
                    type="button"
                    aria-label={t('settings:voice.speech.chain.moveUp', { slot })}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUp size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={t('settings:voice.speech.chain.moveDown', { slot })}
                    disabled={index === chain.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDown size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={t('settings:voice.speech.chain.remove', { slot })}
                    onClick={() => onChange(chain.filter((_, i) => i !== index))}
                  >
                    <X size={13} aria-hidden />
                  </button>
                </>
              )}
            </span>
          </li>
        )
      })}
      {next && chain.length < SPEECH_CHAIN_MAX && (
        <li className="speech-chain-add">
          <button type="button" onClick={() => onChange([...chain, next])}>
            <Plus size={12} aria-hidden />
            {t('settings:voice.speech.chain.add')}
          </button>
        </li>
      )}
    </ol>
  )
}
