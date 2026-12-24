import { Archive } from '@phosphor-icons/react'
import { useT } from '../../../renderer/i18n'
import { FOCUS_RING } from '../header/focusRing'

export function ArchivedBar({ onRestore, preview }: { preview?: boolean; onRestore?: () => Promise<boolean> }) {
  const t = useT()
  return <div className={onRestore ? 'shrink-0 px-6 pb-5' : 'shrink-0 px-3 pb-3 pt-2'}>
    <div data-testid="archived-bar" className={`flex ${onRestore ? 'items-center' : 'items-start'} gap-2.5 rounded-xl border border-strong bg-surface-0 py-3 px-3.5 text-[13.5px] leading-normal text-secondary`}>
      <Archive size={16} className={onRestore ? 'text-muted' : 'mt-0.5 text-muted'}/>
      <span className="flex-1">{onRestore ? t('canvas:attachedChat.archivedChat') : preview ? t('canvas:attachedChat.preview') : t('canvas:attachedChat.archived')}</span>
      {onRestore && <button type="button" data-testid="archived-restore-chat" onClick={() => { void onRestore() }}
        className={`h-[26px] rounded-lg px-[11px] text-xs font-semibold contrast-fill [--contrast-fill:color-mix(in_srgb,rgb(var(--agent-rgb))_90%,var(--surface-1))] ${FOCUS_RING}`}>
        {t('canvas:attachedChat.restore')}
      </button>}
    </div>
  </div>
}
