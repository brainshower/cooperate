import type { AppTFunction } from '../../shared/i18n'
import { detectShortcutPlatform } from '../../shared/shortcutPlatform'

export function fileManagerLabel(t: AppTFunction, platform: string = detectShortcutPlatform()): string {
  switch (platform) {
    case 'darwin': return t('common:revealInFileManager.darwin')
    case 'win32': return t('common:revealInFileManager.win32')
    default: return t('common:revealInFileManager.linux')
  }
}
