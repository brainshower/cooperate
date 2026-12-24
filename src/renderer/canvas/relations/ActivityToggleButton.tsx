import React from 'react'
import { Pulse } from '@phosphor-icons/react'
import { useShowRelatedStore } from '../../stores/showRelatedStore'
import { shortcutLabel } from '../../../shared/i18n/labels'
import { Tooltip } from '../../ui/Tooltip'
import { TOOLBAR_BUTTON_BOX, TOOLBAR_FOCUS, TOOLBAR_FOCUS_BG, TOOLBAR_GLYPH, type ToolbarButtonSize, type ToolbarTooltipSide } from '../toolbar/toolbarLayout'

/** Item 6 (I-1 to I-3): the canvas toolbar's Show Agent Activity toggle. Pressed
 *  while the mode is on for this canvas; a click turns it on or off here, with
 *  no message, since the button itself changes under the pointer. */
export function ActivityToggleButton({ canvasPanelId, placement = 'top', size = 'regular' }: { canvasPanelId: string; placement?: ToolbarTooltipSide; size?: ToolbarButtonSize }): JSX.Element {
  const on = useShowRelatedStore(s => !!s.view && !s.view.closing && s.view.canvasPanelId === canvasPanelId)
  const title = shortcutLabel('showRelated')
  const toggle = () => {
    const store = useShowRelatedStore.getState()
    if (on) { store.close(); return }
    // On for another canvas: move it here.
    if (store.view && !store.view.closing) store.close()
    store.open(canvasPanelId)
  }
  return (
    <Tooltip label={title} action="showRelated" placement={placement}>
      <button
        type="button"
        onClick={toggle}
        aria-label={title}
        aria-pressed={on}
        data-activity-toggle={on ? 'on' : 'off'}
        data-testid="activity-toggle"
        style={{ WebkitTapHighlightColor: 'transparent', ...(on ? { background: 'color-mix(in srgb, var(--focus-blue) 22%, transparent)' } : {}) }}
        className={`${TOOLBAR_BUTTON_BOX[size]} flex items-center justify-center rounded-full ${on ? `text-accent ${TOOLBAR_FOCUS_BG}` : `bg-transparent text-secondary hover:text-primary hover:bg-hover-strong ${TOOLBAR_FOCUS}`} active:scale-[0.92] focus:outline-none focus-visible:outline-none transition-all duration-100`}
      >
        <Pulse size={TOOLBAR_GLYPH[size]} weight={on ? 'bold' : 'regular'} />
      </button>
    </Tooltip>
  )
}
