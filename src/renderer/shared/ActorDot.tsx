import { useSyncExternalStore } from 'react'
import type { Actor } from '../../shared/types'
import { actorColor, actorColorPresentation, NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { mergeThemeApp } from '../../shared/themeResolution'
import { getActiveTheme, subscribeTheme } from '../lib/themeManager'

export function useActorPresentation(actor?: Actor) {
  const theme = useSyncExternalStore(subscribeTheme, getActiveTheme, getActiveTheme)
  return actorColorPresentation(actor ? actorColor(actor) : NEUTRAL_ACTOR_COLOR, mergeThemeApp(theme)['surface-2'])
}
export function ActorDot({ actor }: { actor?: Actor }) {
  const color = useActorPresentation(actor)
  return <span aria-hidden="true" className="inline-block h-1.5 w-1.5 shrink-0 rounded-full border" style={{ backgroundColor: color.fill, borderColor: color.outline }} />
}
