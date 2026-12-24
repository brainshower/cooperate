// Where tests and developer scripts make their temp files and folders:
// `<temp>/cooperate/test/` (Public Repository Plan decision 7). The app's code
// and TypeScript tests use src/shared/appTempFolder.ts and
// src/test/testTempFolder.ts, which name the same folder.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAND } from './brand.mjs'

/** `<temp>/cooperate/test`, created if missing. */
export function testTempFolder() {
  const folder = path.join(os.tmpdir(), BRAND.pinned.homeDirName.replace(/^\./, ''), 'test')
  fs.mkdirSync(folder, { recursive: true })
  return folder
}

/** A new folder in the test folder: `<prefix>XXXXXX`, as fs.mkdtempSync names it. */
export function makeTestTemp(prefix) {
  return fs.mkdtempSync(path.join(testTempFolder(), prefix))
}
