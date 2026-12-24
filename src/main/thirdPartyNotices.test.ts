// Third-party notices file — Help → Third-Party Licenses opens the notices file that ships with the app.
// NO-TRACE: License Notices Brief §4 (public repository project 4) has no Test Plan; Matt's decision of 2026-12-22 adds the Help menu item.
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { makeTestTemp } from '../test/testTempFolder'

const electron = vi.hoisted(() => ({
  app: { isPackaged: true, getAppPath: vi.fn<() => string>(() => '/no/app/path') },
  shell: { openPath: vi.fn<(file: string) => Promise<string>>(async () => '') },
  dialog: { showMessageBox: vi.fn<(options: unknown) => Promise<{ response: number; checkboxChecked: boolean }>>(async () => ({ response: 0, checkboxChecked: false })) },
}))
vi.mock(import('electron'), () => electron as never)

import { NOTICES_FILE_NAME, noticesFilePath, openThirdPartyNotices } from './thirdPartyNotices'

let resources: string
const savedResources = process.resourcesPath
beforeEach(() => {
  resources = makeTestTemp('notices-')
  Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
  electron.app.isPackaged = true
})
afterEach(() => {
  Object.defineProperty(process, 'resourcesPath', { value: savedResources, configurable: true })
  rmSync(resources, { recursive: true, force: true })
})

test('finds the notices file in the packaged app\'s resources, and in the app folder when run from source', () => {
  expect(noticesFilePath()).toBe(path.join(resources, NOTICES_FILE_NAME))
  electron.app.isPackaged = false
  expect(noticesFilePath()).toBe(path.join('/no/app/path', NOTICES_FILE_NAME))
})

test('opens the packaged notices file in the system\'s default app', async () => {
  writeFileSync(path.join(resources, NOTICES_FILE_NAME), 'THIRD-PARTY NOTICES\n')

  await openThirdPartyNotices()

  expect(electron.shell.openPath).toHaveBeenCalledExactlyOnceWith(path.join(resources, 'THIRD_PARTY_NOTICES.txt'))
  expect(electron.dialog.showMessageBox).not.toHaveBeenCalled()
})

test('says so, in a translated message, when the notices file is missing', async () => {
  await openThirdPartyNotices()

  expect(electron.shell.openPath).not.toHaveBeenCalled()
  expect(electron.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'error',
    message: 'CoOperate can\'t find its third-party licenses file.',
    detail: expect.stringContaining(path.join(resources, NOTICES_FILE_NAME)),
  }))
})

test('says so when the system can\'t open the file', async () => {
  writeFileSync(path.join(resources, NOTICES_FILE_NAME), 'THIRD-PARTY NOTICES\n')
  electron.shell.openPath.mockResolvedValueOnce('No application knows how to open it.')

  await openThirdPartyNotices()

  expect(electron.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'error',
    message: 'CoOperate couldn\'t open its third-party licenses file.',
    detail: expect.stringContaining('No application knows how to open it.'),
  }))
})
