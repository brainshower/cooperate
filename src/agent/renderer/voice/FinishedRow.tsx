// Build Spec C-17 — the Finished row (REQ-026 c5): a turn settled. It shows
// how long the turn took, send to settled, and nothing else.
import { ActivityRow } from '../ActivityRow'
import { useT } from '../../../renderer/i18n'
import './voice.css'

/** Seconds to one decimal: "3.4 s". */
export function formatFinishedDuration(durationMs: number): string {
  return `${(Math.max(0, durationMs) / 1000).toFixed(1)} s`
}

export function FinishedRow({ durationMs }: { durationMs: number }) {
  const t = useT()
  return (
    <div className="text-[12px]" data-voice-finished role="status">
      <ActivityRow family="agents" verb={t('voice:thread.finished')} meta={<span data-voice-finished-duration>{formatFinishedDuration(durationMs)}</span>} />
    </div>
  )
}
