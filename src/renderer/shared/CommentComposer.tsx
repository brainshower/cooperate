import { useRef } from 'react'
import { ComposerDictation } from '../chat/ComposerDictation'
import PanelButton from './PanelButton'
import { useT } from '../i18n'
export default function CommentComposer({ value, onChange, onSubmit, onCancel, accent }: { value: string; onChange: (value: string) => void; onSubmit: () => void; onCancel: () => void; accent: string }) {
  const t = useT()
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  return <form className="flex shrink-0 items-end gap-[8px] border-t border-subtle px-[13px] pb-[12px] pt-[10px]" onSubmit={event => { event.preventDefault(); if (value.trim()) onSubmit() }}>
    <textarea
      ref={textareaRef}
      rows={1}
      aria-label={t('boards:shared.commentComposer.label')}
      placeholder={t('boards:shared.commentComposer.placeholder')}
      className="min-h-[30px] min-w-0 flex-1 resize-none overflow-y-auto rounded-[7px] border border-subtle bg-surface-0 px-[10px] py-[6px] text-[11.5px] leading-4 text-primary placeholder:text-muted"
      style={{ fieldSizing: 'content', maxHeight: 'min(10rem, 35dvh)' }}
      value={value}
      onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          event.currentTarget.form?.requestSubmit()
        }
      }}
    />
    <ComposerDictation textareaRef={textareaRef} disabled={false} />
    <PanelButton type="submit" variant="outline" accent={accent} style={{ height: 30, borderRadius: 7, padding: '0 10px', borderColor: 'var(--border-strong)', fontSize: 11, color: 'var(--text-secondary)' }} className="h-[30px] rounded-[7px] border-strong text-[11px] text-secondary" disabled={!value.trim()}>{t('boards:shared.commentComposer.post')}</PanelButton>
  </form>
}
