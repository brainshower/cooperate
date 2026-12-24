// Build Spec C-12 — the recording card (REQ-022). It takes the composer's
// place while a voice-mode recording runs: the mode, what was selected, the
// red dot with the level and the timer, Send and Cancel. With Show words as you
// speak on (Voice Models Build Spec C-12), the words so far sit between the
// level line and the buttons; off, the card shows no words.
import { useEffect, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { useT } from '../../../renderer/i18n'
import type { ContextEnvelope } from '../../../shared/contextCapture'
import { recordingTimer } from '../../../renderer/voice/recordingController'
import { ContextPill } from '../ContextChip'
import { focusOf, displayLabelFor } from '../../../shared/contextCapture'
import { FOCUS_RING } from '../header/focusRing'
import { IncludeChip } from './IncludeChip'
import { hasSelection } from './voiceCapture'
import type { SpeechWordsUpdate } from '../../../shared/voice'
import './voice.css'

export const LEVEL_BARS = 15
const SAMPLE_MS = 100
const MIN_BAR = 4
const MAX_BAR = 18
/** The key's own glyph: not translated. */
const ESC_KEY = 'Esc'

/** The last 15 level samples, newest on the right, one every 100 ms. */
export function useLevelHistory(level: number): number[] {
  const latest = useRef(level)
  latest.current = level
  const [samples, setSamples] = useState<number[]>(() => Array.from({ length: LEVEL_BARS }, () => 0))
  useEffect(() => {
    const timer = setInterval(() => setSamples(previous => [...previous.slice(1), latest.current]), SAMPLE_MS)
    return () => clearInterval(timer)
  }, [])
  return samples
}

export function barHeight(level: number): number {
  return Math.round(MIN_BAR + (MAX_BAR - MIN_BAR) * Math.min(1, Math.max(0, level) * 8))
}

export function RecordingCard({ acts, capture, included, level, seconds, sendKey, words, onToggleInclude, onSend, onCancel }: {
  /** How the recording behaves: ⌘⌃X with nothing to continue shows as new. */
  acts: 'new' | 'continue'
  capture: ContextEnvelope | null
  included: boolean
  level: number
  seconds: number
  /** The resolved binding of the key that started the recording. */
  sendKey: string
  /** Words as you speak: undefined when the setting is off (or no words have come from a service
   *  that can), so no words block; otherwise the words so far, the unsettled tail a step dimmer. */
  words?: SpeechWordsUpdate | null
  onToggleInclude: (included: boolean) => void
  onSend: () => void
  onCancel: () => void
}) {
  const t = useT()
  const samples = useLevelHistory(level)
  const selected = hasSelection(capture)
  return (
    <div className="voice-reccard" data-voice-card data-voice-mode={acts} role="status" aria-label={acts === 'new' ? t('voice:recording.label.new') : t('voice:recording.label.continue')}>
      <div className="voice-reccard-mode"><span data-voice-mode-label>{acts === 'new' ? t('voice:recording.mode.new') : t('voice:recording.mode.continue')}</span></div>
      {selected && (
        <div className="voice-reccard-context" data-voice-card-context>
          {acts === 'new'
            ? <ContextPill envelope={capture} kind={focusOf(capture).kind} label={displayLabelFor(capture)} />
            : <IncludeChip capture={capture} included={included} onToggle={onToggleInclude} />}
        </div>
      )}
      <div className="voice-reccard-level">
        <span className="voice-recdot" data-recording-dot />
        <span className="voice-bars" aria-label={t('context:dictation.pill.level')}>
          {samples.map((sample, index) => <span key={index} data-voice-level-bar style={{ height: barHeight(sample) }} />)}
        </span>
        <span className="voice-timer" data-voice-timer>{recordingTimer(seconds)}</span>
      </div>
      {words !== undefined && (
        <p className="voice-reccard-words" aria-live="polite" data-voice-card-words>
          {words && (words.settled || words.unsettled) && (
            <span>
              {words.settled.trim()}
              {words.settled.trim() && words.unsettled.trim() ? ' ' : ''}
              {words.unsettled.trim() && <span className="voice-reccard-unsettled" data-voice-card-unsettled>{words.unsettled.trim()}</span>}
            </span>
          )}
        </p>
      )}
      <div className="voice-reccard-actions">
        <button type="button" data-voice-send className={FOCUS_RING} onMouseDown={event => event.preventDefault()} onClick={onSend}>
          {sendKey
            ? <Trans ns="voice" i18nKey="recording.sendWithKey" components={{ kbd: <kbd className="voice-kbd">{sendKey}</kbd> }} />
            : t('voice:recording.send')}
        </button>
        <button type="button" data-voice-cancel className={FOCUS_RING} onMouseDown={event => event.preventDefault()} onClick={onCancel}>
          <Trans ns="voice" i18nKey="recording.cancel" components={{ kbd: <kbd className="voice-kbd">{ESC_KEY}</kbd> }} />
        </button>
      </div>
    </div>
  )
}
