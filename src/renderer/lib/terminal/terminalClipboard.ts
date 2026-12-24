import type { Terminal } from '@xterm/xterm'
import log from '../logger'

export async function copyTerminalClipboard(text: string): Promise<void> {
  if (!text) return
  try {
    await window.electronAPI.terminalClipboardWrite(text)
  } catch (error) {
    log.warn('[terminal] Clipboard write failed:', error)
  }
}

export async function pasteTerminalClipboard(
  terminal: Pick<Terminal, 'paste'>,
  isCurrent: () => boolean,
): Promise<void> {
  if (!isCurrent()) return
  try {
    const text = await window.electronAPI.terminalClipboardRead()
    if (text && isCurrent()) terminal.paste(text)
  } catch (error) {
    log.warn('[terminal] Clipboard paste failed:', error)
  }
}
