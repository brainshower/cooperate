// The one folder in the system temp folder that holds every temporary file and
// folder the app, its runtime and its tests make: `<temp>/cooperate/`, named
// from the brand registry's home folder without its dot. Plain names go inside
// (screenshots/, e2e-*/, askpass-*/ …), so the brand appears once in temp.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOME_DIR } from './brandFolders'

export const APP_TEMP_FOLDER_NAME = HOME_DIR.replace(/^\./, '')

/** `<base>/<APP_TEMP_FOLDER_NAME>`, created if missing, so a caller can
 *  mkdtemp or write inside it straight away. `base` defaults to the system
 *  temp folder (pass Electron's `app.getPath('temp')` where the caller used it). */
export function appTempFolder(base: string = os.tmpdir()): string {
  const folder = path.join(base, APP_TEMP_FOLDER_NAME)
  fs.mkdirSync(folder, { recursive: true })
  return folder
}
