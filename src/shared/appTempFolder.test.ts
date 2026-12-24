// appTempFolder — the one temp folder every temporary file and folder of the app goes in
// NO-TRACE: Public Repository Plan §5 (temporary names) sets this folder; the renames project has no Test Plan cases.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_TEMP_FOLDER_NAME, appTempFolder } from './appTempFolder'
import { HOME_DIR } from './brandFolders'

describe(appTempFolder, () => {
  it('is named after the home folder without its leading dot', () => {
    expect(APP_TEMP_FOLDER_NAME).toBe(HOME_DIR.replace(/^\./, ''))
    expect(APP_TEMP_FOLDER_NAME).toMatch(/^[a-z][a-z0-9-]*$/)
  })

  it('is created inside the given temp folder before it is returned, and returned again once it exists', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'app-temp-folder-'))
    const folder = appTempFolder(base)
    expect(folder).toBe(path.join(base, APP_TEMP_FOLDER_NAME))
    expect(fs.statSync(folder).isDirectory()).toBe(true)
    expect(appTempFolder(base)).toBe(folder)
    fs.rmSync(base, { recursive: true, force: true })
  })

  it('defaults to the system temp folder', () => {
    expect(appTempFolder()).toBe(path.join(os.tmpdir(), APP_TEMP_FOLDER_NAME))
  })
})
