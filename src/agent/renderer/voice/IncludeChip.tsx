// Build Spec C-13 — the include chip (REQ-023 c3). ⌘⌃X offers what was
// selected at key-down; a click includes it or takes it back. The click never
// takes focus and never changes the selection (INV-05).
import type { ContextEnvelope } from '../../../shared/contextCapture'
import { contextKindText, displayLabelFor, focusOf } from '../../../shared/contextCapture'
import { useT } from '../../../renderer/i18n'
import { hasSelection } from './voiceCapture'
import './voice.css'

export function IncludeChip({ capture, included, onToggle }: {
  capture: ContextEnvelope | null | undefined
  included: boolean
  onToggle: (included: boolean) => void
}) {
  const t = useT()
  // Nothing selected: no chip (REQ-023 c4).
  if (!hasSelection(capture)) return null
  const panel = capture.rendering.panel?.type
  const token = panel === 'contextReadout' ? 'context' : panel
  return (
    <span
      className="voice-include"
      data-voice-include
      data-included={included ? 'true' : 'false'}
      role="checkbox"
      aria-checked={included}
      aria-label={t('voice:include.label', { selection: displayLabelFor(capture) })}
      style={token ? { ['--voice-include-panel' as string]: `var(--panel-${token}, var(--text-muted))` } : undefined}
      onMouseDown={event => event.preventDefault()}
      onClick={(event) => { event.stopPropagation(); onToggle(!included) }}
    >
      {/* eslint-disable-next-line i18next/no-literal-string -- glyphs, no words */}
      <span className="voice-include-box" aria-hidden="true">{included ? '✓' : '+'}</span>
      <span className="voice-include-kind">{contextKindText(focusOf(capture).kind, capture)}</span>
      <span className="voice-include-label">{displayLabelFor(capture)}</span>
    </span>
  )
}
