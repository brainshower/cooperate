// Help → Third-Party Licenses: opens THIRD_PARTY_NOTICES.txt, which ships in
// the app's resources (electron-builder.cjs), in the system's default app for
// text files. It never goes online. Run from source, the file is the one at the
// app folder's root, which `npm run licenses:write` generates.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { app, dialog, shell } from 'electron'
import { t } from '../shared/i18n'

export const NOTICES_FILE_NAME = 'THIRD_PARTY_NOTICES.txt'

/** Where the notices file is: the app's resources when packaged, the app folder otherwise. */
export function noticesFilePath(): string {
  return path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), NOTICES_FILE_NAME)
}

/** Opens the notices file, or says why it can't. */
export async function openThirdPartyNotices(): Promise<void> {
  const file = noticesFilePath()
  if (!existsSync(file)) {
    await dialog.showMessageBox({ type: 'error', message: t('main:thirdPartyLicenses.missing'), detail: t('main:thirdPartyLicenses.missingDetail', { path: file }) })
    return
  }
  const error = await shell.openPath(file)
  if (error) await dialog.showMessageBox({ type: 'error', message: t('main:thirdPartyLicenses.openFailed'), detail: error })
}
