// A move to or from the Trash that stopped between its two steps left one note under two names; the one
// in the Trash goes. Anything else with two names is left alone. All notes are made up.
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fingerprintOf } from '../../fileSafety'
import { desktopTrashOperations, finishTrashRestore, returnToTrash } from './trash'

const trash = vi.hoisted(() => ({ gone: false }))
vi.mock('../../fileMetadata', async load => ({ ...await load<typeof import('../../fileMetadata')>(), macTrashDirectory: (folder: string) => {
  if (trash.gone) throw new Error('no Trash here')
  return join(folder, '..', 'bin')
} }))
let dir: string, bin: string, note: string
const RECEIPT = '0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4', FP = fingerprintOf(Buffer.from('note'))
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'trash-twin-')))
  bin = join(dir, 'bin')
  for (const name of ['bin', 'notes']) mkdirSync(join(dir, name), { mode: 0o700 })
  note = join(dir, 'notes', 'a.md')
  writeFileSync(note, 'note')
})
afterEach(() => { trash.gone = false; vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }) })
/** The note's name in the Trash, by moving it there and back. */
function nameInTrash() {
  const operations = desktopTrashOperations(() => ({ files: bin }))
  operations.returnToTrash(RECEIPT, note, FP)
  const [name] = readdirSync(bin)
  operations.restoreTrash(RECEIPT, note, FP)
  return join(bin, name)
}

it.runIf(process.platform === 'darwin').each([
  ['one note under both names: the one in the Trash goes', true, (twin: string) => linkSync(note, twin), []],
  ['a note with one name, and another in the Trash, which stays', false, (twin: string) => writeFileSync(twin, 'note'), ['twin']],
  ['two names, neither in the Trash', false, () => linkSync(note, join(dir, 'other.md')), []],
  ['two names, and another note in the Trash, which stays', false, (twin: string) => { linkSync(note, join(dir, 'other.md')); writeFileSync(twin, 'note') }, ['twin']],
] as const)('T-U-053 %s', (_, goes, make, left) => {
  const twin = nameInTrash()
  make(twin)
  const links = lstatSync(note).nlink
  finishTrashRestore(RECEIPT, note, FP)
  expect(readdirSync(bin).map(name => join(bin, name) === twin ? 'twin' : name)).toEqual(left)
  expect(lstatSync(note).nlink).toBe(goes ? 1 : links)
})
it.runIf(process.platform === 'darwin')('T-U-053 a note with one name needs no Trash to look in', () => {
  trash.gone = true
  expect(() => finishTrashRestore(RECEIPT, note, FP)).not.toThrow()
  linkSync(note, join(dir, 'other.md'))
  expect(() => finishTrashRestore(RECEIPT, note, FP)).toThrow()
})

it.runIf(process.platform === 'linux').each([
  ['cleans up a second name of the same note', true],
  ['preserves a different note with identical bytes', false],
] as const)('T-U-053 Linux Trash recovery %s', (_, sameNote) => {
  const data = join(bin, 'xdg-data')
  const files = join(data, 'Trash', 'files')
  const info = join(data, 'Trash', 'info')
  mkdirSync(info, { recursive: true, mode: 0o700 })
  vi.stubEnv('XDG_DATA_HOME', data)
  vi.stubEnv('XDG_CURRENT_DESKTOP', '')
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', '')
  returnToTrash(RECEIPT, note, FP)
  const [name] = readdirSync(files)
  const trashedNote = join(files, name)
  const receipt = join(info, name + '.trashinfo')
  expect(readFileSync(receipt, 'utf8')).toContain('[Trash Info]\nPath=')
  if (sameNote) linkSync(trashedNote, note)
  else {
    writeFileSync(note, 'note')
    linkSync(note, join(dir, 'other.md'))
  }
  const unrelated = join(dir, 'unrelated.md')
  writeFileSync(unrelated, 'unrelated')
  returnToTrash(RECEIPT, unrelated, fingerprintOf(Buffer.from('unrelated')))
  const otherName = readdirSync(files).find(entry => entry !== name)!
  const otherReceipt = join(info, otherName + '.trashinfo')
  const otherMetadata = readFileSync(otherReceipt, 'utf8')

  finishTrashRestore(RECEIPT, note, FP)

  expect(readFileSync(note, 'utf8')).toBe('note')
  expect(lstatSync(note).nlink).toBe(sameNote ? 1 : 2)
  expect(existsSync(trashedNote)).toBe(!sameNote)
  expect(existsSync(receipt)).toBe(!sameNote)
  expect(readFileSync(join(files, otherName), 'utf8')).toBe('unrelated')
  expect(readFileSync(otherReceipt, 'utf8')).toBe(otherMetadata)
})
