// testTempFolder — the one folder every test and developer script makes its temp files in: <temp>/cooperate/test/
// NO-TRACE: Public Repository Plan decision 7 sets this folder; the renames project has no Test Plan cases.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appTempFolder } from '../shared/appTempFolder'
import { makeTestTemp, testTempFolder } from './testTempFolder'
import { makeTestTemp as makeScriptTemp, testTempFolder as scriptTestTempFolder } from '../../scripts/testTempFolder.mjs'

describe(testTempFolder, () => {
  it('is the test folder inside the app temp folder, created before it is returned', () => {
    expect(testTempFolder()).toBe(path.join(appTempFolder(), 'test'))
    expect(fs.statSync(testTempFolder()).isDirectory()).toBe(true)
  })

  it('is the same folder for the scripts', () => {
    expect(scriptTestTempFolder()).toBe(testTempFolder())
  })
})

describe(makeTestTemp, () => {
  it('makes a new folder named from the prefix inside the test folder, from tests and scripts alike', () => {
    const made = [makeTestTemp('temp-folder-check-'), makeScriptTemp('temp-folder-check-')]
    for (const dir of made) {
      expect(path.dirname(dir)).toBe(testTempFolder())
      expect(path.basename(dir)).toMatch(/^temp-folder-check-.{6}$/)
      expect(fs.statSync(dir).isDirectory()).toBe(true)
      fs.rmSync(dir, { recursive: true, force: true })
    }
    expect(made[0]).not.toBe(made[1])
  })
})
