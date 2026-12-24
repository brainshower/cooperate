import type { AppSettings } from '../../shared/types'
import { shownSpeechFailure, shownSpeechOutcome, speechChainReady, type SpeechChainEntry, type SpeechFailure, type SpeechResult, type VoiceMode } from '../../shared/voice'
import { VoiceRecorder } from './recorder'
import { forgetLiveWords, liveWordsAsked, watchLiveWords } from './liveWords'
import { playTone } from './tones'
import { t } from '../../shared/i18n'

/** The same audio/IPC path is used by Settings Test, dictation and voice mode. */
export class SpeechRecording {
  readonly sessionId = crypto.randomUUID()
  readonly settings: AppSettings
  private recorder = new VoiceRecorder()
  private opened = false
  private cancelled = false
  private starting?: Promise<void>
  private failure?: SpeechFailure
  private halting?: Promise<void>
  /** Words as you speak: asked for when the person chose them and an entry of this recording's
   *  chain can show them. Main sends words only from the entry actually transcribing, and only
   *  when it can (Plan §7 Decision 13a); a test shows them too (Decision 12). */
  readonly liveWords: boolean
  constructor(settings: AppSettings, private mode: VoiceMode | 'test') {
    this.settings = { ...settings }
    this.liveWords = liveWordsAsked({ voiceLiveWords: this.settings.voiceLiveWords, voiceSpeechChain: this.chain() })
  }
  private tone(sound: 'start' | 'stop' | 'cancel') {
    playTone(sound, { enabled: this.settings.voiceSoundsEnabled, chime: this.settings.voiceFinishedChime })
  }
  /** REQ-016 c1: a key that cannot record fails before the start tone and
   *  before any recording state. `not-determined` passes: the OS prompt
   *  belongs to the first recording. */
  async preflight(): Promise<SpeechFailure | null> {
    const chain = this.chain()
    const [keys, mic] = await Promise.all([window.electronAPI.voiceKeyStatus(), window.electronAPI.voiceMicAccess()])
    // Entries that can't be used are skipped; with none left, there is nothing to record for.
    if (!speechChainReady(chain, keys)) return { kind: 'not-set-up', service: chain[0].service, reason: t('context:dictation.failure.notSetUp') }
    if (mic === 'denied' || mic === 'restricted') return { kind: 'mic-blocked', reason: t('context:dictation.failure.micBlocked') }
    return null
  }
  /** The chain this recording runs: a test tries the Primary (the settings it was given) only. */
  private chain(): SpeechChainEntry[] {
    const chain = this.settings.voiceSpeechChain
    return this.mode === 'test' ? chain.slice(0, 1) : chain
  }
  start(onLevel: (level: number) => void, onFailure?: (failure: SpeechFailure) => void): Promise<void> {
    this.tone('start')
    this.starting = (async () => {
      const permission = await window.electronAPI.voiceRequestMicAccess()
      if (this.cancelled) return
      if (permission !== 'granted') throw { kind: 'mic-blocked', reason: t('context:dictation.failure.micBlocked') } satisfies SpeechFailure
      const chain = this.chain()
      if (this.liveWords) watchLiveWords(this.sessionId)
      const failure = await window.electronAPI.voiceStart({ sessionId: this.sessionId,
        chain, mode: this.mode, mimeType: 'audio/webm;codecs=opus', ...(this.liveWords ? { liveWords: true } : {}) })
      if (failure) throw shownSpeechFailure(failure)
      this.opened = true
      if (this.cancelled) { await this.release(); return }
      try {
        await this.recorder.start({ deviceId: this.settings.voiceInputDeviceId, onLevel,
          onError: () => {
            this.failure ??= { kind: 'network', reason: t('context:dictation.failure.recordingFailed') }
            void this.recorder.stop()
            this.halting = window.electronAPI.voiceHalt?.({sessionId:this.sessionId}).catch(() => {})
            onFailure?.(this.failure)
          },
          onChunk: (chunk) => window.electronAPI.voiceAudio({ sessionId: this.sessionId, chunk }),
          // A speech server gets WAV made from 16 kHz PCM, captured beside the WebM.
          ...(chain.some(entry => entry.service === 'speech-server')
            ? { onPcm: (frame: Uint8Array) => window.electronAPI.voicePcm({ sessionId: this.sessionId, frame }) } : {}) })
      } catch (error) {
        await this.release()
        // Only a refused permission is "blocked"; a busy or missing device is not.
        const refused = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)
        throw { kind: 'mic-blocked', reason: refused ? t('context:dictation.failure.micBlocked') : t('context:dictation.failure.micOpenFailed') } satisfies SpeechFailure
      }
    })()
    return this.starting
  }
  async finish(released?: () => void): Promise<SpeechResult | SpeechFailure> {
    this.tone('stop')
    await this.recorder.stop()
    await this.starting
    if (this.failure) { await this.halting; released?.(); return this.failure }
    const result = window.electronAPI.voiceFinalize({ sessionId: this.sessionId })
    released?.()
    return shownSpeechOutcome(await result)
  }
  async cancel(): Promise<void> {
    if (this.cancelled) return
    this.cancelled = true
    this.tone('cancel')
    forgetLiveWords(this.sessionId)
    await this.recorder.stop()
    if (this.opened) await window.electronAPI.voiceCancel({ sessionId: this.sessionId })
  }
  async release(): Promise<void> {
    forgetLiveWords(this.sessionId)
    await this.recorder.stop()
    if (this.opened) { await window.electronAPI.voiceRelease({ sessionId: this.sessionId }); this.opened = false }
  }
}
