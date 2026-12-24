import { ArrowClockwise, Keyboard, Warning, X } from '@phosphor-icons/react'
import { useT } from '../../i18n'
// The footer's own button rule is more specific than utilities, hence the !s.
const SETUP_BUTTON='!inline-flex !h-7 !px-2.5 !py-0 !rounded-[7px] !border-subtle bg-surface-3 text-[12.5px] font-medium text-secondary hover:text-primary hover:bg-hover'
export const appendDictationText=(previous:string,next:string):string=>previous ? `${previous}\n\n${next}` : next
export function DictationPopup({text,error,retrying,onClose,onCopy,onRetry,onSettings}:{
  text:string;error?:{reason:string;setup:boolean;micBlocked?:boolean};retrying?:boolean;onClose:()=>void;
  onCopy:(text:string)=>void;onRetry?:()=>void;onSettings?:()=>void;
}) {
  const t=useT()
  const failure=error&&<>{!error.setup&&<Warning size={13}/>}<span>{error.reason}</span></>
  return <div className="dictation-popup" data-testid="dictation-popup" role="region" aria-label={t('context:dictation.popup.label')}>
    <div className="dictation-popup-title"><Keyboard size={13}/><span>{t('context:dictation.popup.title')}</span>
      <button aria-label={t('context:dictation.popup.close')} onMouseDown={e=>e.preventDefault()} onClick={onClose}><X size={12}/></button></div>
    {/* REQ-015: held text is always shown and copyable; a failure sits alongside it, never instead of it. */}
    <div className="dictation-popup-body" data-dictation-text={text?'':undefined}>{text || failure}</div>
    {text&&error&&<div className="dictation-popup-body dictation-popup-failure">{failure}</div>}
    <div className="dictation-popup-footer">{error&&(error.setup
      ? <button type="button" className={SETUP_BUTTON} data-dictation-setup onClick={onSettings}>
        {t(error.micBlocked ? 'voice:actions.micSettings' : 'context:dictation.popup.openSettings')}
      </button>
      : <>
      <button className="dictation-primary" disabled={retrying} onMouseDown={e=>e.preventDefault()} onClick={onRetry}><ArrowClockwise size={13}/>{t('context:dictation.popup.retry')}</button>
      <button onClick={onSettings}>{t('context:dictation.popup.settings')}</button></>)}
      {text&&<button className="dictation-primary dictation-copy" onMouseDown={e=>e.preventDefault()} onClick={()=>onCopy(text)}>{t('context:dictation.popup.copy')}</button>}
    </div>
  </div>
}
