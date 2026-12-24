import { useSyncExternalStore } from 'react'
import { actorColor, actorColorPresentation, colorContrastRatio, NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import type { Actor } from '../../shared/types'
import { actorChain } from '../../shared/ownerPresentation'
import { getActiveTheme, subscribeTheme } from '../lib/themeManager'
import { mergeThemeApp } from '../../shared/themeResolution'
import { Tooltip } from '../ui/Tooltip'
import { useT } from '../i18n'
export function OwnerMark({ actor, parent, size = 15, open = false, surfaceToken = 'titlebar-bg' }: { actor: Actor; parent?: Actor | null; size?: number; open?: boolean; surfaceToken?: 'surface-0' | 'titlebar-bg' }) {
  const theme = useSyncExternalStore(subscribeTheme, getActiveTheme, getActiveTheme)
  const surface = mergeThemeApp(theme)[surfaceToken]
  const valid = (value: Actor) => /^#[0-9a-f]{6}$/i.test(actorColor(value)) ? actorColor(value) : NEUTRAL_ACTOR_COLOR
  const fill = valid(actor)
  const ring = colorContrastRatio(fill, surface) < 3 ? actorColorPresentation(fill, surface).outline : `color-mix(in srgb, ${fill} 45%, transparent)`
  const parentSize = size === 22 ? 10 : size === 15 ? 8 : 6
  return <span data-owner-mark aria-hidden="true" style={{ display: 'inline-block', position: 'relative', flexShrink: 0, width: size, height: size, borderRadius: '50%', background: fill, boxShadow: size === 15 || size === 10 ? `0 0 0 2px var(--${surfaceToken}), 0 0 0 ${open ? '3.5' : '3'}px ${open ? 'var(--text-primary)' : ring}` : undefined }}>
    {parent?.kind === 'agent' && !parent.endedAt && <span data-owner-parent style={{ position: 'absolute', width: parentSize, height: parentSize, top: size === 15 ? -4 : -3, left: size === 15 ? -4 : -3, borderRadius: '50%', background: valid(parent), boxShadow: `0 0 0 ${size === 10 ? 1.5 : 2}px var(${size === 15 ? '--titlebar-bg' : '--surface-2'})` }} />}
  </span>
}
export function OwnerDot({ actor, parent, actors, open, onClick, titleStrip }: { actor: Actor; parent?: Actor | null; actors: readonly Actor[]; open: boolean; onClick: () => void; titleStrip?: 'compact' | 'standard' }) {
  const t = useT()
  const label = `${actorChain(actor, actors)}${actor.role ? ` · ${actor.role[0].toUpperCase()}${actor.role.slice(1)}` : ''}`
  return <Tooltip label={label} placement="top"><button type="button" data-owner-dot aria-label={t('context:owner.dot.label', { label })} aria-expanded={open} onMouseDown={event => { if (titleStrip) event.stopPropagation() }} onDoubleClick={event => { if (titleStrip) event.stopPropagation() }} onClick={event => { if (titleStrip) event.stopPropagation(); onClick() }}
    className={`flex shrink-0 rounded-full ${titleStrip ? 'h-2.5 w-2.5' : 'ml-[3px] mr-[2px] h-[15px] w-[15px]'}`} data-testid="owner-dot">
    <OwnerMark actor={actor} parent={parent} open={open} size={titleStrip ? 10 : 15} surfaceToken={titleStrip === 'compact' ? 'surface-0' : 'titlebar-bg'} /></button></Tooltip>
}
