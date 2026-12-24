// The toolbar's Voice button (Toolbar and Sidebar REQ-001 to REQ-003, Build
// Spec C-2). It opens and closes the Voice panel on the right through the
// existing Voice view state, and shows whether Voice is open and whether a
// voice-mode recording runs, in that recording's colour.

import React from 'react'
import { Microphone } from '@phosphor-icons/react'
import { getSidebarLayout, useUIStore } from '../../stores/uiStore'
import { openVoiceView } from '../../../agent/renderer/voice/voiceConversations'
import { captureForVoiceComposer } from '../../../agent/renderer/voice/voiceCapture'
import { useVoiceRecordingMode } from '../../../agent/renderer/voice/useVoiceRecordingMode'
import { useT } from '../../i18n'
import { Tooltip } from '../../ui/Tooltip'
import { TOOLBAR_BUTTON_BOX, TOOLBAR_FOCUS, TOOLBAR_FOCUS_BG, TOOLBAR_GLYPH, type ToolbarButtonSize, type ToolbarTooltipSide } from './toolbarLayout'

/** Voice is open when its view is the right sidebar's active view and that
 *  sidebar is shown: the same test `recordingCardShown()` makes (INV-02). */
export function useVoiceOpen(): boolean {
  return useUIStore(isVoiceOpen)
}

function isVoiceOpen(ui: ReturnType<typeof useUIStore.getState>): boolean {
  return getSidebarLayout().left.includes('cateAgent')
    ? !ui.leftSidebarHidden && ui.activeLeftSidebarView === 'cateAgent'
    : !ui.rightSidebarHidden && ui.activeRightSidebarView === 'cateAgent'
}

export function toggleVoice(): void {
  const ui = useUIStore.getState()
  if (isVoiceOpen(ui)) {
    if (getSidebarLayout().left.includes('cateAgent')) ui.setActiveLeftSidebarView(null)
    else ui.setActiveRightSidebarView(null)
  } else {
    captureForVoiceComposer()
    openVoiceView()
  }
}

/** Whether a just-focused element was reached by keyboard. Bare Space switches
 *  the canvas tool everywhere else, so the button claims Space only then (REQ-001
 *  AC3); clicked, it keeps focus and Space still pans. */
function keyboardFocused(element: Element): boolean {
  try { return element.matches(':focus-visible') } catch { return false }
}

export function VoiceToolbarButton({ placement = 'top', size = 'regular' }: { placement?: ToolbarTooltipSide; size?: ToolbarButtonSize }): JSX.Element {
  const t = useT()
  const open = useVoiceOpen()
  const mode = useVoiceRecordingMode()
  const title = open ? t('workspace:sidebar.views.voice.activeTitle') : t('workspace:sidebar.views.voice.title')
  // The recording colour wins over the open and hover text colour; the open
  // background stays (REQ-003.3).
  const colour = mode === 'new' ? 'text-voice-new' : mode === 'continue' ? 'text-voice-continue'
    : open ? 'text-primary hover:text-primary' : 'text-secondary hover:text-primary'
  return (
    <Tooltip label={title} placement={placement}>
      <button
        type="button"
        onMouseDown={event => { if (!open && event.button === 0 && document.activeElement?.closest('[data-panel-host]')) event.preventDefault() }}
        onClick={toggleVoice}
        onFocus={(event) => event.currentTarget.toggleAttribute('data-keyboard-focus', keyboardFocused(event.currentTarget))}
        onBlur={(event) => event.currentTarget.removeAttribute('data-keyboard-focus')}
        aria-label={t('workspace:sidebar.views.voice.title')}
        aria-pressed={open}
        data-toolbar-voice=""
        data-voice-mode={mode ?? undefined}
        style={{ WebkitTapHighlightColor: 'transparent' }}
        className={`${TOOLBAR_BUTTON_BOX[size]} ${open ? 'bg-hover-strong' : 'bg-transparent'} ${colour} flex items-center justify-center rounded-full ${mode ? TOOLBAR_FOCUS_BG : TOOLBAR_FOCUS} hover:bg-hover-strong active:bg-hover-strong active:scale-[0.92] focus:outline-none focus-visible:outline-none transition-all duration-100`}
      >
        <Microphone size={TOOLBAR_GLYPH[size]} />
      </button>
    </Tooltip>
  )
}
