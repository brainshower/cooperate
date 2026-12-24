import { EditButton } from './InlineTitle'
import { useLayoutEffect, useRef, useState } from 'react'
import Caret from './Caret'
import PanelButton from './PanelButton'
import Markdown, { type FollowLink } from './MarkdownContent'
import { BODY_PREVIEW_MAX_HEIGHT } from './pane'
import { useT } from '../i18n'

export interface EditableBodyState { editing: boolean; draft: string; expanded: boolean }
export default function EditableBody({ text, writable, onCommit, onLink, editorState, onEditorStateChange, accent = 'var(--panel-kanban)' }: { accent?: string; text: string; writable: boolean; onCommit: (value: string) => void; onLink?: FollowLink; editorState?: EditableBodyState; onEditorStateChange?: (state: EditableBodyState) => void }) {
  const t = useT()
  const [localState, setLocalState] = useState<EditableBodyState>({ editing: false, draft: text, expanded: false })
  const state = editorState ?? localState
  const { editing, draft, expanded } = state
  const update = (change: Partial<EditableBodyState>) => {
    const next = { ...state, ...change }
    if (onEditorStateChange) onEditorStateChange(next)
    else setLocalState(next)
  }
  const [overflow, setOverflow] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const caret = useRef(0)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    const measure = () => setOverflow(element.scrollHeight > BODY_PREVIEW_MAX_HEIGHT + 1)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [text, editing])
  useLayoutEffect(() => { if (editing) { input.current?.focus(); input.current?.setSelectionRange(caret.current, caret.current) } }, [editing])
  useLayoutEffect(() => {
    // The preview ref is available only after the editor has unmounted.
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false
      body.current?.focus()
    }
  }, [editing])
  function commit() { if (draft !== text) onCommit(draft); update({ editing: false }) }
  function cancel() { restoreFocus.current = true; update({ draft: text, editing: false }) }
  if (editing) return <div data-body-editor onBlur={event => {
    // Moving among the textarea and action controls is not a click-away.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) commit()
  }}><textarea ref={input} aria-label={t('boards:shared.editableBody.label')} value={draft} rows={8} className="w-full resize-y rounded-[6px] border border-[var(--focus-blue)] bg-surface-2 p-2 text-xs leading-[18px] text-primary outline-none" style={{ caretColor: accent }} onChange={event => update({ draft: event.target.value })} onKeyDown={event => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit() }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() }
  }} /><div className="mt-2 flex items-center gap-2"><span className="mr-auto text-[9.5px] text-muted">{t('boards:shared.editableBody.hint')}</span><PanelButton variant="secondary" accent={accent} onClick={cancel}>{t('boards:shared.editableBody.cancel')}</PanelButton><PanelButton accent={accent} onClick={commit}>{t('boards:shared.editableBody.save')}</PanelButton></div></div>
  return <div>
    <div className="relative"><div ref={body} tabIndex={-1} data-body-preview className="overflow-hidden pr-5 text-[11.5px] leading-[18px] text-secondary [&_p]:mb-2 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_pre]:whitespace-pre-wrap" style={{ maxHeight: expanded ? undefined : `${BODY_PREVIEW_MAX_HEIGHT}px` }} onClick={event => {
      if (!writable || (event.target as HTMLElement).closest('a,button')) return
      // Chromium exposes the text offset at the pointer. Locate its text in the raw
      // markdown so formatting delimiters do not shift the editor caret to zero.
      const range = document.caretRangeFromPoint?.(event.clientX, event.clientY)
      const nodeText = range?.startContainer.textContent ?? ''
      const start = nodeText ? text.indexOf(nodeText) : 0
      caret.current = Math.max(0, start) + (range?.startOffset ?? 0)
      update({ draft: text, editing: true })
    }}><Markdown text={text || (writable ? t('boards:shared.editableBody.empty') : '')} onLink={onLink} /></div>
    {writable && <div className="absolute right-0 top-0"><EditButton label={t('boards:shared.inlineDescription.edit')} onEdit={() => {
      caret.current = 0
      update({ draft: text, editing: true })
    }} /></div>}
    {overflow && !expanded && <><div data-body-fade className="pointer-events-none absolute bottom-0 left-0 right-0 h-[34px] bg-gradient-to-t from-surface-1 to-transparent" /></>}
    </div>
    {overflow && !expanded && <button style={{ color: accent, textDecoration: 'underline', textDecorationColor: `color-mix(in srgb, ${accent} 35%, transparent)` }} className="mt-1 flex items-center gap-[6px] text-[10.5px]" onClick={() => update({ expanded: true })}>{t('boards:shared.editableBody.showMore')}<Caret direction="down" size={8} strokeWidth={1.8} /></button>}
  </div>
}
