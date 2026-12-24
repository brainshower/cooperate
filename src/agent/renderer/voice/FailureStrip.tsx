// Build Spec C-19 — the failure strip (REQ-030, REQ-031 c1). One at a time,
// between the thread and the composer: what happened in plain words, and one
// thing to do about it. Never a status code or a response body.
import { ArrowClockwise, Microphone, Warning, X } from '@phosphor-icons/react'
import type { SpeechFailure } from '../../../shared/voice'
import { interruptedReason, speechKindMessage } from '../../../shared/voice'
import { messageText, t, type AppKey } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'
import { FOCUS_RING } from '../header/focusRing'
import type { AgentFailureReason } from './voiceStore'
import './voice.css'

export type StripView =
  | { kind: 'speech'; failure: SpeechFailure; retrying?: boolean }
  | { kind: 'agent'; reason: AgentFailureReason; provider?: string }
  | { kind: 'interrupted' }
  | { kind: 'empty' }
  | { kind: 'cancelled' }
  | { kind: 'auto-stop' }

const STRIP_TEXT: Record<'empty' | 'cancelled' | 'auto-stop', AppKey> = {
  empty: 'context:dictation.pill.empty',
  cancelled: 'voice:strip.cancelled',
  'auto-stop': 'voice:strip.autoStop',
}

const AGENT_TEXT: Record<AgentFailureReason, AppKey> = {
  'model-gone': 'voice:strip.agent.modelGone',
  'sign-in': 'voice:strip.agent.signIn',
  'rate-limit': 'voice:strip.agent.rateLimit',
  network: 'voice:strip.agent.network',
  stopped: 'voice:strip.agent.stopped',
  error: 'voice:strip.agent.error',
}

/** The reason of a speech failure, from its kind: B.9's words, with the
 *  service's name. A reason is never passed through from the service. */
export function speechFailureText(failure: SpeechFailure): string {
  return messageText(speechKindMessage(failure.kind, failure.service))
}

export function stripText(strip: StripView): string {
  if (strip.kind === 'speech') return speechFailureText(strip.failure)
  if (strip.kind === 'agent') {
    if (strip.reason === 'sign-in' && strip.provider) return t('voice:strip.agent.signInExpired', { provider: strip.provider })
    return t(AGENT_TEXT[strip.reason])
  }
  if (strip.kind === 'interrupted') return interruptedReason()
  return t(STRIP_TEXT[strip.kind])
}

const noFocus = (event: React.MouseEvent) => event.preventDefault()

export function FailureStrip({ strip, onRetry, onRestore, onVoiceSettings, onMicSettings, onReconnect }: {
  strip: StripView
  onRetry?: () => void
  onRestore?: () => void
  onVoiceSettings?: () => void
  onMicSettings?: () => void
  /** A sign-in failure: open provider settings to sign in again. */
  onReconnect?: () => void
}) {
  const t = useT()
  const error = strip.kind === 'speech' || strip.kind === 'agent' || strip.kind === 'interrupted'
  const variant = error ? 'error' : strip.kind === 'cancelled' ? 'cancelled' : 'quiet'
  const Glyph = error ? Warning : strip.kind === 'cancelled' ? X : Microphone
  const text = <span className="voice-strip-text" data-voice-strip-text>{stripText(strip)}</span>
  if (error) {
    return (
      <div className="voice-strip" data-voice-strip={strip.kind} data-variant={variant} role="alert">
        <div className="voice-strip-line"><Glyph className="voice-strip-glyph" size={13} aria-hidden="true" />{text}</div>
        <div className="voice-strip-actions">
          {strip.kind === 'agent' && strip.reason === 'sign-in' && <button type="button" className={`voice-button ${FOCUS_RING}`} data-voice-reconnect onMouseDown={noFocus} onClick={onReconnect}>{t('agent:readiness.reconnect')}</button>}
          <button type="button" className={`voice-button is-primary ${FOCUS_RING}`} data-voice-retry disabled={strip.kind === 'speech' && strip.retrying} onMouseDown={noFocus} onClick={onRetry}>
            <ArrowClockwise size={13} aria-hidden="true" />{t('context:dictation.popup.retry')}
          </button>
          {strip.kind === 'speech' && <button type="button" className={`voice-button ${FOCUS_RING}`} data-voice-settings onMouseDown={noFocus} onClick={onVoiceSettings}>{t('context:dictation.popup.settings')}</button>}
        </div>
      </div>
    )
  }
  return (
    <div className="voice-strip" data-voice-strip={strip.kind} data-variant={variant} role="status">
      <div className="voice-strip-line">
        <Glyph className="voice-strip-glyph" size={13} aria-hidden="true" />{text}
        {strip.kind === 'empty' && <button type="button" className={`voice-button ${FOCUS_RING}`} data-voice-mic-settings onMouseDown={noFocus} onClick={onMicSettings}>{t('voice:actions.micSettings')}</button>}
        {strip.kind === 'cancelled' && <button type="button" className={`voice-button ${FOCUS_RING}`} data-voice-restore onMouseDown={noFocus} onClick={onRestore}>{t('voice:strip.restore')}</button>}
      </div>
    </div>
  )
}
