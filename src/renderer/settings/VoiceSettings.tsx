import { SettingsGroup } from './SettingsGroup'
import { useSettingsSearch } from './SettingsSearchContext'
import { IS_MAC } from '../lib/platform'
import { SettingsNotice } from './SettingsNotice'
import { SettingsLink } from './SettingsLink'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { t as translate } from '../../shared/i18n'
import {
  platformKeyLabel,
  resolveShortcuts,
  detectShortcutPlatform,
} from '../../shared/shortcutPlatform'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Microphone, Play, Prohibit } from '@phosphor-icons/react'
import type { CodingModelDescriptor } from '../../shared/types'
import {
  speechEntryProblem,
  speechEntryShowsWords,
  speechServiceName,
  speechWordsText,
  type MicAccess,
  type SpeechChainEntry,
  type SpeechKeyStatus,
  type SpeechResult,
  type SpeechFailure,
  type SpeechWords,
} from '../../shared/voice'
import { useSettingsStore } from '../stores/settingsStore'
import { VoiceRecorder } from '../voice/recorder'
import { SpeechRecording } from '../voice/recordingPipeline'
import { useLiveWords } from '../voice/liveWords'
import { playTone } from '../voice/tones'
import { resolveVoiceModel, voiceThinking } from '../voice/voiceModel'
import { SecondaryButton, Select, SettingRow, Toggle } from './SettingsComponents'
import { VoiceDiagnostics } from './VoiceDiagnostics'
import { VoiceModelMenu } from './VoiceModelMenu'
import { SpeechChain, speechEntryParts, speechSetUp } from './SpeechChain'

// Third-party product names: not translated.
const SPEECH_MODEL_NAMES = { deepgram: 'Deepgram Nova-3', groq: 'Groq Whisper Turbo' } as const

/** A failed test, or one that heard nothing, shows its line in the failure color. */
function testFailed(result: SpeechResult | SpeechFailure): boolean {
  return 'kind' in result || !result.transcript
}

function testText(result: SpeechResult | SpeechFailure): string {
  if ('kind' in result)
    return result.kind === 'auth'
      ? translate('settings:voice.test.keyRejected', {
          service: speechServiceName(result.service ?? 'deepgram', result.serviceLabel) ?? '',
        })
      : result.reason
  if (!result.transcript) return translate('settings:voice.test.nothing')
  // No first-word time means the words came back after the recording (Groq, or
  // Deepgram's pre-recorded fallback): that is a transcription time.
  return result.service !== 'deepgram' || result.firstWordMs === undefined
    ? translate('settings:voice.test.transcribed', {
        transcript: result.transcript,
        ms: Math.round(result.finalizeMs),
        service: speechServiceName(result.service, result.serviceLabel) ?? '',
      })
    : translate('settings:voice.test.firstWord', {
        transcript: result.transcript,
        ms: Math.round(result.firstWordMs),
        service: speechServiceName(result.service, result.serviceLabel) ?? '',
      })
}

/** The words heard so far while Test records (Build Spec C-05): one block in the result line's
 *  style, the newest, still-changing words dimmer, at most two lines with the newest in view. */
function TestWords({ words }: { words: SpeechWords }) {
  const settled = words.settled.trim()
  const unsettled = words.unsettled.trim()
  return (
    <span
      className="flex max-h-[39px] flex-col justify-end overflow-hidden text-[13px] leading-[19.5px] text-secondary"
      data-voice-test-words
    >
      <span>
        {settled}
        {settled && unsettled ? ' ' : null}
        {unsettled ? (
          <span className="text-muted" data-voice-test-unsettled>
            {unsettled}
          </span>
        ) : null}
      </span>
    </span>
  )
}

export function VoiceSettings({ visible = true }: { visible?: boolean }) {
  const t = useT()
  const { query } = useSettingsSearch()
  const settings = useSettingsStore()
  const bindings = resolveShortcuts(settings.customShortcuts)
  const voiceKey = (action: 'voiceNew' | 'voiceContinue' | 'dictate') =>
    platformKeyLabel(bindings[action], detectShortcutPlatform()) || t('settings:voice.keys.notSet')
  const recording = useRef<SpeechRecording | null>(null)
  const monitor = useRef<VoiceRecorder | null>(null)
  const timer = useRef<ReturnType<typeof setInterval>>()
  const [keys, setKeys] = useState<SpeechKeyStatus>({ deepgram: 'missing', groq: 'missing' })
  const [models, setModels] = useState<CodingModelDescriptor[]>([])
  const [permission, setPermission] = useState<MicAccess>('not-determined')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [level, setLevel] = useState(0)
  const [running, setRunning] = useState(false)
  const [seconds, setSeconds] = useState(1)
  const [result, setResult] = useState('')
  // Words as you speak while Test records (Build Spec C-05, Plan §7 Decision 12).
  const [testSession, setTestSession] = useState<string | null>(null)
  const testWords = useLiveWords((store) => (testSession ? store.bySession[testSession] : undefined))
  const [resultFailed, setResultFailed] = useState(false)
  const showResult = (text: string, failed: boolean) => {
    setResult(text)
    setResultFailed(failed)
  }

  const inputs = devices.filter((d) => d.kind === 'audioinput')
  const model = resolveVoiceModel(models, settings.voiceModel)
  const chain = settings.voiceSpeechChain
  const primary = chain[0]
  const service = primary.service
  const endpointName = (entry: SpeechChainEntry) =>
    keys.endpoints?.find((endpoint) => endpoint.id === entry.endpointId)?.name
  const primaryName = speechServiceName(service, endpointName(primary)) ?? ''
  const primaryProblem = speechEntryProblem(primary, keys)
  const setUp = speechSetUp(keys)
  // Show words as you speak is available while any service in the chain can show words; words then
  // come from whichever is transcribing, if it can (Plan §7 Decisions 13a, 14).
  const liveWordsAvailable = chain.some(speechEntryShowsWords)
  const liveWordsFromFallback = liveWordsAvailable && !speechEntryShowsWords(primary)
  const shownTestWords = !!testWords && !!speechWordsText(testWords)
  const refresh = useCallback(async () => {
    if (!window.electronAPI.voiceKeyStatus) return
    const [status, list, mic] = await Promise.all([
      window.electronAPI.voiceKeyStatus(),
      window.electronAPI.agentListModels(),
      window.electronAPI.voiceMicAccess(),
    ])
    setKeys(status)
    setModels(list)
    setPermission(mic)
  }, [])
  useEffect(() => {
    void refresh()
    const off = window.electronAPI.onVoiceKeyStatusChanged?.(() => {
      void refresh()
    })
    const authOff = window.electronAPI.onAuthChanged?.(() => {
      void refresh()
    })
    return () => {
      off?.()
      authOff?.()
    }
  }, [refresh])
  // Each opening reads the speech servers' model lists fresh in the main process, so models
  // added or gone there show here without saving the endpoint again (Build Spec C-07).
  useEffect(() => {
    if (visible) void window.electronAPI.voiceSpeechModelsRefresh?.()
  }, [visible])
  useEffect(() => {
    const media = navigator.mediaDevices
    if (!media) return
    const update = () => {
      void media
        .enumerateDevices()
        .then(setDevices)
        .catch(() => {})
    }
    update()
    media.addEventListener('devicechange', update)
    return () => media.removeEventListener('devicechange', update)
  }, [])
  useEffect(() => {
    if (!visible || running || !window.electronAPI.voiceRequestMicAccess) return
    const recorder = new VoiceRecorder()
    monitor.current = recorder
    let disposed = false
    void window.electronAPI
      .voiceMicAccess()
      .then(async (mic) => {
        if (disposed) return
        setPermission(mic)
        if (mic === 'granted')
          await recorder.start({
            deviceId: settings.voiceInputDeviceId,
            onLevel: setLevel,
            onChunk: async () => {},
            monitorOnly: true,
          })
        if (!disposed) setDevices(await navigator.mediaDevices.enumerateDevices())
      })
      .catch(() => {
        if (!disposed) setPermission('denied')
      })
    return () => {
      disposed = true
      void recorder.stop()
      monitor.current = null
      setLevel(0)
    }
  }, [visible, running, settings.voiceInputDeviceId])
  const cancel = useCallback(async () => {
    const current = recording.current
    recording.current = null
    clearInterval(timer.current)
    setRunning(false)
    if (current) {
      await current.cancel()
      await current.release()
    }
  }, [])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !recording.current) return
      event.preventDefault()
      event.stopImmediatePropagation()
      void cancel()
    }
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('keydown', escape, true)
      void cancel()
    }
  }, [cancel])
  useEffect(() => {
    if (!visible) void cancel()
  }, [visible, cancel])
  const startTest = async (testEntry: SpeechChainEntry = primary) => {
    if (recording.current) return
    const testName = speechServiceName(testEntry.service, endpointName(testEntry)) ?? ''
    const current = new SpeechRecording({ ...settings, voiceSpeechChain: [testEntry] }, 'test')
    recording.current = current
    setTestSession(current.liveWords ? current.sessionId : null)
    setRunning(true)
    setSeconds(1)
    try {
      await monitor.current?.stop()
      if (recording.current !== current) return
      await current.start(setLevel, (failure) => {
        if (recording.current !== current) return
        clearInterval(timer.current)
        showResult(testText(failure), true)
        recording.current = null
        setRunning(false)
        void current.release()
      })
      if (recording.current !== current) return
      let count = 0
      timer.current = setInterval(() => {
        count++
        setSeconds(Math.min(3, count + 1))
        if (count < 3) return
        clearInterval(timer.current)
        void current
          .finish()
          .then((value) => {
            if (recording.current === current) showResult(testText(value), testFailed(value))
          })
          .catch(() => {
            if (recording.current === current)
              showResult(
                t('settings:voice.test.unreachable', { service: testName }),
                true
              )
          })
          .finally(async () => {
            await current.release()
            if (recording.current === current) {
              recording.current = null
              setRunning(false)
            }
          })
      }, 1000)
    } catch (failure) {
      if (recording.current === current) {
        showResult((failure as SpeechFailure).reason ?? t('settings:voice.test.micBlocked'), true)
        recording.current = null
        setRunning(false)
      }
      await current.release()
    }
  }
  // The Primary's set-up state: a missing key names the service; an endpoint entry that can't
  // be used (endpoint removed, model gone) is skipped.
  const readiness =
    primaryProblem === 'key-missing'
      ? 'noKey'
      : primaryProblem
        ? 'skipped'
        : !model
        ? 'noModel'
        : permission === 'denied' || permission === 'restricted'
          ? 'micBlocked'
          : 'ready'
  const ready = t(`settings:voice.active.ready.${readiness}`, { service: primaryName })
  const thinking = model ? voiceThinking(model).level : null
  const preview = (chime = settings.voiceFinishedChime) =>
    playTone('finished', { enabled: settings.voiceSoundsEnabled, chime })
  const heading = (title: string) => <h4 className="settings-subheading">{title}</h4>
  return (
    <div data-voice-settings>
      <div className="voice-active" data-settings-prelude data-srow>
        <span className="voice-active-label">{t('settings:voice.active.label')}</span>
        <span className="voice-active-item">
          <small>{t('settings:voice.active.mic')}</small>
          <span className="voice-active-value">
            {inputs.find((d) => d.deviceId === settings.voiceInputDeviceId)?.label ||
              inputs[0]?.label ||
              t('settings:voice.active.systemDefault')}
          </span>
        </span>
        <span>→</span>
        <span className="voice-active-item">
          <small>{t('settings:voice.active.speech')}</small>
          <span className="voice-active-value">
            {service === 'speech-server'
              ? t('settings:voice.active.speechServer', {
                  server: speechEntryParts(primary, keys).service,
                  model: primary.model ?? '',
                })
              : SPEECH_MODEL_NAMES[service]}
          </span>
        </span>
        <span>→</span>
        <span className="voice-active-item">
          <small>{t('settings:voice.active.brain')}</small>
          <span className="voice-active-value">
            {!model
              ? t('settings:voice.active.noModel')
              : thinking
                ? t(
                    `settings:voice.active.modelThinking.${thinking as 'off' | 'minimal' | 'low'}`,
                    { model: model.label }
                  )
                : model.label}
          </span>
        </span>
        <span>→</span>
        <span className="voice-active-item">
          <small>{t('settings:voice.active.replies')}</small>
          {t('settings:voice.active.text')}
        </span>
        <span
          className={`ml-auto text-[13px] font-semibold ${readiness === 'ready' ? 'text-status-working' : 'text-muted'}`}
        >
          {ready}
        </span>
      </div>
      {!query && !setUp && (
        <SettingsNotice tone="neutral">
          {t('settings:voice.connectionNeeded')}{' '}
          <SettingsLink section="connections" anchor="voice" />
        </SettingsNotice>
      )}

      {heading(t('settings:voice.speech.title'))}
      <div className={`settings-group ${setUp ? '' : 'voice-rows-disabled'}`}>
        <SettingRow
          stacked
          anchor="speech-services"
          label={t('settings:voice.speech.chain.label')}
          description={t('settings:voice.speech.chain.description')}
        >
          <SpeechChain
            chain={chain}
            status={keys}
            onChange={(next) => settings.setSetting('voiceSpeechChain', next)}
          />
        </SettingRow>
        {/* Build Spec C-03: the person's choice, kept while the Primary can't show words. */}
        <div data-live-words data-live-words-unavailable={liveWordsAvailable ? undefined : ''}>
          <SettingRow
            anchor="show-words-as-you-speak"
            label={t('settings:voice.speech.liveWords.label')}
            description={t(
              liveWordsAvailable
                ? 'settings:voice.speech.liveWords.description'
                : 'settings:voice.speech.liveWords.descriptionUnavailable'
            )}
            hint={
              !liveWordsAvailable ? (
                // A block of its own, so it keeps its 13/19.5 lines inside the row's 14/21 hint (DGAP-014).
                <p className="text-[13px] leading-[19.5px] text-secondary" data-live-words-reason>
                  {t('settings:voice.speech.liveWords.unavailable', { service: primaryName })}
                </p>
              ) : liveWordsFromFallback ? (
                // The Primary can't, a fallback can: one more line in the description's style.
                <p className="text-[13px] leading-[19.5px] text-muted" data-live-words-note>
                  {t('settings:voice.speech.liveWords.fallbackOnly', { service: primaryName })}
                </p>
              ) : undefined
            }
          >
            <Toggle
              label={t('settings:voice.speech.liveWords.label')}
              checked={settings.voiceLiveWords}
              disabled={!liveWordsAvailable}
              onChange={(value) => settings.setSetting('voiceLiveWords', value)}
            />
          </SettingRow>
        </div>
        <SettingRow
          label={t('settings:voice.test.label')}
          description={t('settings:voice.test.description')}
          hint={
            running && shownTestWords ? (
              <TestWords words={testWords!} />
            ) : (
              <span
                className={`text-[13px] leading-[19.5px] ${resultFailed && !running ? 'text-status-failed' : 'text-secondary'}`}
                data-voice-test-result
              >
                {running ? t('settings:voice.test.recording', { seconds }) : result}
              </span>
            )
          }
        >
          <SecondaryButton
            size="regular"
            disabled={!running && primaryProblem !== null}
            onClick={() => void (running ? cancel() : startTest())}
          >
            <Microphone size={13} />
            {running ? t('settings:common.cancel') : t('settings:voice.test.start')}
          </SecondaryButton>
        </SettingRow>
      </div>
      {!query && (
        <VoiceDiagnostics
          keys={keys}
          chain={chain}
          running={running}
          test={(entry) => void startTest(entry)}
        />
      )}
      {heading(t('settings:voice.agent.title'))}
      <SettingsGroup>
        <SettingRow
          label={t('settings:voice.model.label')}
          description={t('settings:voice.model.description')}
        >
          <VoiceModelMenu
            models={models}
            selected={settings.voiceModel}
            onSelect={(m) => settings.setSetting('voiceModel', { provider: m.provider, id: m.id })}
          />
        </SettingRow>
        <SettingRow
          label={t('settings:voice.agent.sendImmediately.label')}
          description={t('settings:voice.agent.sendImmediately.description')}
        >
          <Toggle
            label={t('settings:voice.agent.sendImmediately.label')}
            checked={settings.voiceSendImmediately}
            onChange={(v) => settings.setSetting('voiceSendImmediately', v)}
          />
        </SettingRow>
      </SettingsGroup>
      {heading(t('settings:voice.sounds.title'))}
      <SettingsGroup>
        <SettingRow
          label={t('settings:voice.sounds.play.label')}
          description={t('settings:voice.sounds.play.description')}
        >
          <Toggle
            label={t('settings:voice.sounds.play.label')}
            checked={settings.voiceSoundsEnabled}
            onChange={(value) => settings.setSetting('voiceSoundsEnabled', value)}
          />
        </SettingRow>
        <SettingRow
          anchor="finished-chime"
          label={t('settings:voice.sounds.finished.label')}
          description={t('settings:voice.sounds.finished.description')}
        >
          <div className="flex items-center gap-2.5">
            <Select
              value={settings.voiceFinishedChime}
              options={[
                { value: 'soft', label: t('settings:voice.sounds.chime.soft') },
                { value: 'bright', label: t('settings:voice.sounds.chime.bright') },
                { value: 'wood', label: t('settings:voice.sounds.chime.wood') },
              ]}
              onChange={(value) => {
                const chime = value as typeof settings.voiceFinishedChime
                settings.setSetting('voiceFinishedChime', chime)
                preview(chime)
              }}
            />
            <SecondaryButton onClick={() => preview()}>
              <Play size={13} />
              {t('settings:voice.sounds.play.button')}
            </SecondaryButton>
          </div>
        </SettingRow>
        <SettingRow
          anchor="other-tones"
          label={t('settings:voice.sounds.other.label')}
          description={t('settings:voice.sounds.other.description')}
        >
          <div className="flex gap-2.5">
            <SecondaryButton
              onClick={() =>
                playTone('failed', {
                  enabled: settings.voiceSoundsEnabled,
                  chime: settings.voiceFinishedChime,
                })
              }
            >
              <Play size={13} />
              {t('settings:voice.sounds.previewFailed')}
            </SecondaryButton>
            <SecondaryButton
              onClick={() =>
                playTone('needs-you', {
                  enabled: settings.voiceSoundsEnabled,
                  chime: settings.voiceFinishedChime,
                })
              }
            >
              <Play size={13} />
              {t('settings:voice.sounds.previewNeedsYou')}
            </SecondaryButton>
          </div>
        </SettingRow>
      </SettingsGroup>
      {heading(t('settings:voice.microphone.title'))}
      <SettingsGroup>
        <SettingRow
          label={t('settings:voice.microphone.input.label')}
          description={t('settings:voice.microphone.input.description')}
          hint={
            settings.voiceInputDeviceId &&
            inputs.length > 0 &&
            !inputs.some((device) => device.deviceId === settings.voiceInputDeviceId) ? (
              <span className="text-[13px] leading-[19.5px] text-secondary">
                {t('settings:voice.microphone.unplugged')}
              </span>
            ) : IS_MAC && (permission === 'denied' || permission === 'restricted') ? (
              <SettingsNotice
                tone="error"
                className="!mt-1 !mb-0"
                icon={<Prohibit size={16} aria-hidden />}
              >
                <Trans
                  ns="settings"
                  i18nKey="voice.microphone.blocked"
                  components={{ strong: <strong className="font-semibold text-primary" /> }}
                />
                <div className="mt-2.5">
                  <SecondaryButton onClick={() => void window.electronAPI.voiceOpenMicSettings()}>
                    {t('settings:voice.microphone.openSystem')}
                  </SecondaryButton>
                </div>
              </SettingsNotice>
            ) : undefined
          }
        >
          <div className="flex items-center gap-2.5 min-w-0 max-w-full">
            <div className="flex items-end gap-[3px] shrink-0" data-voice-meter={level}>
              {Array.from({ length: 6 }, (_, i) => (
                <span
                  key={i}
                  className={`w-[5px] h-[18px] rounded-[2px] ${i < Math.round(level * 6) ? 'bg-focus-blue' : 'bg-surface-6'}`}
                />
              ))}
            </div>
            <div className="w-[230px] min-w-0 [&_select]:w-full [&_select]:truncate">
              <Select
                value={settings.voiceInputDeviceId ?? ''}
                onChange={(id) => settings.setSetting('voiceInputDeviceId', id || null)}
                options={[
                  { value: '', label: t('settings:voice.active.systemDefault') },
                  ...inputs.map((d) => ({
                    value: d.deviceId,
                    label: d.label || t('settings:voice.microphone.fallbackName'),
                  })),
                ]}
              />
            </div>
          </div>
        </SettingRow>
      </SettingsGroup>
      {heading(t('settings:voice.keys.title'))}
      {!query && (
        <p className="max-w-[620px] mb-2.5 text-[13px] leading-[19.5px] text-secondary">
          <Trans
            ns="settings"
            i18nKey="voice.keys.change"
            components={{ target: <SettingsLink section="keyboard-shortcuts" /> }}
          />
        </p>
      )}
      <SettingsGroup>
        <SettingRow label={t('settings:voice.keys.voiceMode')}>
          <div className="flex items-center gap-[14px] text-[11.5px] text-secondary">
            <Trans
              ns="settings"
              i18nKey="voice.keys.new"
              components={{ kbd: <kbd>{voiceKey('voiceNew')}</kbd> }}
            />
            <Trans
              ns="settings"
              i18nKey="voice.keys.continue"
              components={{ kbd: <kbd>{voiceKey('voiceContinue')}</kbd> }}
            />
          </div>
        </SettingRow>
        <SettingRow label={t('settings:voice.keys.dictation')}>
          <div className="flex items-center gap-[14px] text-[11.5px] text-secondary">
            <Trans
              ns="settings"
              i18nKey="voice.keys.dictate"
              components={{ kbd: <kbd>{voiceKey('dictate')}</kbd> }}
            />
          </div>
        </SettingRow>
      </SettingsGroup>
    </div>
  )
}
