// =============================================================================
// "More about …" inside a setting's description (Always-On Server Build Spec
// C-11a): a native <details>, closed each time Settings opens; its summary is a
// link-coloured caret and text (▸ closed, ▾ open), its body one fact per line.
// Drawn in Settings-Serve-More-After; no shipped settings disclosure to follow.
// =============================================================================

import { useState } from 'react'

// The board's caret glyphs; symbols, not words, so nothing to translate.
const CARET_OPEN = '\u25BE'
const CARET_CLOSED = '\u25B8'

export function SettingDisclosure({ summary, lines }: { summary: string; lines: string[] }) {
  const [open, setOpen] = useState(false)
  return (
    <details
      data-setting-more
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="block mt-2 text-[13.5px] text-link cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        {open ? CARET_OPEN : CARET_CLOSED} {summary}
      </summary>
      <ul className="mt-[6px] pl-[18px] list-disc text-[13px] leading-[19.5px] text-muted">
        {lines.map((line) => (
          <li key={line} className="my-[3px]">{line}</li>
        ))}
      </ul>
    </details>
  )
}
