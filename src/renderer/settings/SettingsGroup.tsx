import type { ReactNode } from 'react'
import { useSettingsSearch, settingsAnchorMatches } from './SettingsSearchContext'
/** A group of setting rows under one top hairline. Without an anchor, its rows filter themselves. */
export function SettingsGroup({ anchor, children }: { anchor?: string; children: ReactNode }) {
  const search = useSettingsSearch()
  if (anchor && !settingsAnchorMatches(anchor, search, true)) return null
  return <section className="settings-group" data-anchor={anchor}>{children}</section>
}
