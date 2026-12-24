import { t } from '../../shared/i18n'

/** Use Electron's clipboard because a native menu can leave its renderer unfocused. */
export async function copyFileText(text: string, hostWin: Window): Promise<void> {
  try {
    await window.electronAPI.terminalClipboardWrite(text)
  } catch (error) {
    console.error('[file-explorer] Clipboard write failed:', error)
    hostWin.alert(t('workspace:fileExplorer.copyFailed'))
  }
}
