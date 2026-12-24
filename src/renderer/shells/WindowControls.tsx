import { Tooltip } from '../ui/Tooltip'
// =============================================================================
// WindowControls — custom minimize / maximize / close buttons for the frameless
// window chrome on Windows & Linux. macOS uses native traffic lights, so this
// renders nothing there (the parent strips can mount it unconditionally).
//
// Buttons are flat and theme-driven (titlebar bg, --text-secondary, surface
// hover); the close button gets a destructive red hover, matching platform
// convention. Each button is a `no-drag` island inside the draggable titlebar.
// =============================================================================

import { useEffect, useState } from 'react'
import { Minus, Square, Copy, X } from '@phosphor-icons/react'
import { IS_MAC } from '../lib/platform'
import { useT } from '../i18n'

const NO_DRAG: React.CSSProperties = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

export default function WindowControls() {
  const t = useT()
  const [isMaximized, setIsMaximized] = useState<boolean>(
    () => window.electronAPI.isWindowMaximized?.() ?? false,
  )

  useEffect(() => {
    if (IS_MAC) return
    return window.electronAPI.onWindowMaximizeChange?.((value) => setIsMaximized(value))
  }, [])

  // Native chrome on macOS — render nothing.
  if (IS_MAC) return null

  return (
    <div data-window-controls="" className="flex items-center h-full shrink-0" style={NO_DRAG}>
      <Tooltip label={t('canvas:shell.windowControls.minimize')}>
        <button
          type="button"
          aria-label={t('canvas:shell.windowControls.minimize')}
          className="h-full w-11 flex items-center justify-center text-secondary hover:bg-surface-hover hover:text-primary transition-colors"
          onClick={() => window.electronAPI.windowMinimize?.()}
        >
          <Minus size={15} />
        </button>
      </Tooltip>
      <Tooltip label={isMaximized ? t('canvas:shell.windowControls.restore') : t('canvas:shell.windowControls.maximize')}>
        <button
          type="button"
          aria-label={isMaximized ? t('canvas:shell.windowControls.restore') : t('canvas:shell.windowControls.maximize')}
          className="h-full w-11 flex items-center justify-center text-secondary hover:bg-surface-hover hover:text-primary transition-colors"
          onClick={() => window.electronAPI.windowToggleMaximize?.()}
        >
          {isMaximized ? <Copy size={13} /> : <Square size={12} />}
        </button>
      </Tooltip>
      <Tooltip label={t('canvas:shell.windowControls.close')}>
        <button
          type="button"
          aria-label={t('canvas:shell.windowControls.close')}
          className="h-full w-11 flex items-center justify-center text-secondary hover:bg-red-600 hover:text-white transition-colors"
          onClick={() => window.electronAPI.windowClose?.()}
        >
          <X size={15} />
        </button>
      </Tooltip>
    </div>
  )
}
