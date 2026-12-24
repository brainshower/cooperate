import { useState, type MouseEvent } from 'react'
import { useT } from '../i18n'
import type { TerminalContextMenuState } from '../hooks/useCanvasInteraction'
import { copyTerminalClipboard, pasteTerminalClipboard } from '../lib/terminal/terminalClipboard'
import { getEntry } from '../lib/terminal/registryState'
import ContextMenu from '../shared/ContextMenu'

function keepTerminalFocus(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault()
}

export function TerminalContextMenu({ menu, onClose }: {
  menu: TerminalContextMenuState
  onClose: () => void
}) {
  const t = useT()
  const [entry] = useState(() => getEntry(menu.panelId))
  const terminal = entry?.terminal
  const element = terminal?.element
  const isAttached = () => !!element && menu.body.isConnected &&
    menu.body.contains(element) && getEntry(menu.panelId) === entry
  const [selection] = useState(() => isAttached() ? terminal?.getSelection() ?? '' : '')
  const canPaste = () => isAttached() && entry?.alive === true

  if (!terminal || !isAttached()) return null

  return (
    <ContextMenu x={menu.x} y={menu.y} label={t('panels:terminal.clipboard.menu')} onClose={onClose}>
      <button type="button" role="menuitem" disabled={!selection} onMouseDown={keepTerminalFocus} onClick={() => {
        onClose()
        if (isAttached()) void copyTerminalClipboard(selection)
      }}>
        {t('panels:terminal.clipboard.copy')}
      </button>
      <button type="button" role="menuitem" disabled={!canPaste()} onMouseDown={keepTerminalFocus} onClick={() => {
        onClose()
        void pasteTerminalClipboard(terminal, canPaste)
      }}>
        {t('panels:terminal.clipboard.paste')}
      </button>
    </ContextMenu>
  )
}
