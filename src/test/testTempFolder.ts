// Where tests make their temp files and folders: `<temp>/cooperate/test/`
// (Public Repository Plan decision 7), so a test run leaves its leftovers in
// one place. Scripts use the same folder through scripts/testTempFolder.mjs.
import fs from 'node:fs'
import path from 'node:path'
import { appTempFolder } from '../shared/appTempFolder'

/** `<temp>/cooperate/test`, created if missing. */
export function testTempFolder(): string {
  const folder = path.join(appTempFolder(), 'test')
  fs.mkdirSync(folder, { recursive: true })
  return folder
}

/** A new folder in the test folder: `<prefix>XXXXXX`, as fs.mkdtempSync names it. */
export function makeTestTemp(prefix: string): string {
  return fs.mkdtempSync(path.join(testTempFolder(), prefix))
}
