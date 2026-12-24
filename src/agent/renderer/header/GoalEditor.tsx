// Build Spec C-9 — inline goal editor (REQ-029). One field in the goal's own
// type; typing and paste stop at 110 code points (the REQ-002 rule main applies);
// Enter or clicking away saves, Esc restores; an empty goal is never saved.

import { useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../../../renderer/i18n'

export const GOAL_MAX = 110
const codePoints = (value: string) => [...value]
export const clipGoal = (value: string) => codePoints(value).slice(0, GOAL_MAX).join('')

export function GoalEditor({ initial, onSave, onCancel }: {
  initial: string
  onSave: (goal: string) => Promise<void> | void
  onCancel: () => void
}) {
  const t = useT()
  const [value, setValue] = useState(() => clipGoal(initial))
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  useLayoutEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [value])
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    // Refuse overflow on the native beforeinput, before the DOM changes, so
    // React never resets the controlled value (which moves a mid-text caret to
    // the end). React's onBeforeInput is built from textInput in Chromium, and
    // cancelling that stops an emoji-picker, dictation or IME commit's text but
    // still advances the caret. Paste is clipped in onPaste; composition is
    // not cancelable and falls back to onChange.
    const refuseOverflow = (event: InputEvent) => {
      if (!event.inputType.startsWith('insert') || event.inputType === 'insertCompositionText' || event.inputType === 'insertFromPaste') return
      const inserted = (event.data ?? event.dataTransfer?.getData('text/plain') ?? '').replace(/\r?\n/g, ' ')
      if (!inserted) return
      const prospective = value.slice(0, element.selectionStart) + inserted + value.slice(element.selectionEnd)
      if (codePoints(prospective).length > GOAL_MAX) event.preventDefault()
    }
    element.addEventListener('beforeinput', refuseOverflow)
    return () => element.removeEventListener('beforeinput', refuseOverflow)
  }, [value])

  const finish = (save: boolean) => {
    if (done.current) return
    const goal = value.trim()
    if (save && !goal) return
    done.current = true
    if (save && goal !== initial.trim()) void onSave(goal)
    else onCancel()
  }

  return (
    <div data-goal-editor className="min-w-0 flex-1" onClick={event => event.stopPropagation()}>
      <textarea
        ref={ref}
        aria-label={t('overview:header.goal.field')}
        rows={1}
        value={value}
        onChange={event => {
          const next = event.currentTarget.value.replace(/\r?\n/g, ' ')
          if (codePoints(next).length <= GOAL_MAX) setValue(next)
        }}
        onPaste={event => {
          event.preventDefault()
          const element = event.currentTarget
          const pasted = event.clipboardData.getData('text').replace(/\r?\n/g, ' ')
          const before = value.slice(0, element.selectionStart)
          const after = value.slice(element.selectionEnd)
          const room = GOAL_MAX - codePoints(before + after).length
          setValue(before + codePoints(pasted).slice(0, Math.max(0, room)).join('') + after)
        }}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Enter') { event.preventDefault(); finish(true) }
          else if (event.key === 'Escape') { event.preventDefault(); done.current = true; onCancel() }
        }}
        onBlur={() => {
          // Clicking away saves; an empty goal cannot be saved, so it cancels.
          if (value.trim()) finish(true)
          else { done.current = true; onCancel() }
        }}
        className="block w-full resize-none outline-none"
        style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid var(--focus-blue)', background: 'var(--surface-2)', color: 'var(--text-primary)', fontSize: 15, fontWeight: 600, lineHeight: 1.38, letterSpacing: -0.1, overflow: 'hidden' }}
      />
      <div className="flex items-center" style={{ gap: 10, marginTop: 5, fontSize: 10.5, color: 'var(--text-muted)' }}>
        <Kbd>{t('overview:header.goal.saveHint')}</Kbd>
        <Kbd>{t('overview:header.goal.cancelHint')}</Kbd>
        <span data-goal-counter className="ml-auto font-mono" data-testid="goal-counter">
          {codePoints(value).length} / {GOAL_MAX}
        </span>
      </div>
    </div>
  )
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <span style={{ fontSize: 10, padding: '0 5px', borderRadius: 5, background: 'var(--surface-3)', border: '1px solid var(--border-subtle)', color: 'var(--text-muted)' }}>{children}</span>
}
