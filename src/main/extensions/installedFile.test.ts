import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { installedFilePath } from './installedFile'

let root: string, folder: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'installed-file-')))
  folder = join(root, 'extension')
  mkdirSync(join(folder, 'contracts'), { recursive: true })
  writeFileSync(join(folder, 'contracts', 'people.json'), '{"identifier":"id"}')
  writeFileSync(join(root, 'private.json'), '{"identifier":"secret"}')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('finds a file in the extension folder, also through a symlink that stays inside it', () => {
  expect(installedFilePath(folder, 'contracts/people.json')).toBe(join(folder, 'contracts', 'people.json'))
  symlinkSync(join(folder, 'contracts', 'people.json'), join(folder, 'alias.json'))
  expect(installedFilePath(folder, 'alias.json')).toBe(join(folder, 'contracts', 'people.json'))
})

test('refuses a symlink that leads outside the extension folder, and names that climb out or are absolute', () => {
  symlinkSync(join(root, 'private.json'), join(folder, 'contracts', 'linked.json'))
  expect(installedFilePath(folder, 'contracts/linked.json')).toBeNull()
  symlinkSync(root, join(folder, 'up'))
  expect(installedFilePath(folder, 'up/private.json')).toBeNull()
  for (const name of ['../private.json', 'contracts/../../private.json', join(root, 'private.json'), '', undefined, 4])
    expect(installedFilePath(folder, name), String(name)).toBeNull()
})

test('throws for a file that is not there, as reading it would', () => {
  expect(() => installedFilePath(folder, 'contracts/missing.json')).toThrow(/ENOENT/)
})
