import { Microphone } from '@phosphor-icons/react'
import { recordingTimer } from '../recordingController'
import { Trans } from 'react-i18next'
import { useT } from '../../i18n'

/** A key name, not text. */
const ESC_KEY = 'Esc'
/** `words`: words as you speak with nowhere to type them (Build Spec C-10): the latest, cut at the
 *  start, in place of the level. */
export function DictationPill({level,seconds,onCancel,empty=false,words=''}:{level:number;seconds:number;onCancel:()=>void;empty?:boolean;words?:string}) {
  const t=useT()
  return <div className={`dictation-pill${empty?' is-empty':''}${words?' has-words':''}`} role="status" data-testid="dictation-pill">
    {empty ? <><Microphone size={13}/><span>{t('context:dictation.pill.empty')}</span></> : <>
      <span className="dictation-label">{t('context:dictation.pill.listening')}</span><span className="dictation-dot" data-recording-dot/>
      {words
        ? <span className="dictation-words" data-dictation-words><bdi dir="ltr">{words}</bdi></span>
        : <span className="dictation-level" aria-label={t('context:dictation.pill.level')}>{Array.from({length:15},(_,i)=><span key={i} data-voice-level-bar style={{height:4+10*Math.min(1,level*8)*(0.4+0.6*Math.abs(Math.sin(i*1.7)))}}/>)}</span>}
      <span className="dictation-timer">{recordingTimer(seconds)}</span>
      <button onMouseDown={e=>e.preventDefault()} onClick={onCancel}><Trans ns="context" i18nKey="dictation.pill.cancel" components={{ kbd: <kbd>{ESC_KEY}</kbd> }} /></button>
    </>}
  </div>
}
