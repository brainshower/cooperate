// Build Spec C-17 — the access marker: monochrome R / W / E / D, outlined for
// the history marker and filled while live. Never a status or git colour (INV-06).

import type { AppKey } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'

/** The marker's id, in data attributes and comparisons; the letter shown comes from the resources. */
export type MarkerLetter = 'R' | 'W' | 'E' | 'D'
export const MARKER_LETTER = { read: 'R', write: 'W', edit: 'E', deleted: 'D' } as const satisfies Record<string, MarkerLetter>
const MARKER_TEXT: Record<MarkerLetter, { letter: AppKey; history: AppKey; live: AppKey }> = {
  R: { letter: 'overview:markers.letter.read', history: 'overview:markers.history.read', live: 'overview:markers.live.read' },
  W: { letter: 'overview:markers.letter.write', history: 'overview:markers.history.write', live: 'overview:markers.live.write' },
  E: { letter: 'overview:markers.letter.edit', history: 'overview:markers.history.edit', live: 'overview:markers.live.edit' },
  D: { letter: 'overview:markers.letter.deleted', history: 'overview:markers.history.deleted', live: 'overview:markers.live.deleted' },
}

export function AccessMarker({ letter, live = false }: { letter: MarkerLetter; live?: boolean }) {
  const t = useT()
  const text = MARKER_TEXT[letter]
  return (
    <span
      data-access-marker={letter}
      data-testid="access-marker"
      data-live={live ? 'true' : undefined}
      aria-label={t(live ? text.live : text.history)}
      className="inline-flex flex-shrink-0 items-center justify-center font-mono"
      style={{ minWidth: 16, height: 16, padding: '0 3px', borderRadius: 4, fontSize: 9.5, fontWeight: 700,
        ...(live
          ? { background: 'var(--text-primary)', color: 'var(--surface-1)', border: '1px solid transparent' }
          : { background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--border-strong)' }) }}
    >
      {t(text.letter)}
    </span>
  )
}
