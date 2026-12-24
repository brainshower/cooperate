import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readOnce } from '../../fileSafety'
import { desktopTrashOperations } from './trash'

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'cooperate-md-trash-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))
function setup() {
  const files = join(folder, 'files'),
    info = join(folder, 'info')
  mkdirSync(files)
  mkdirSync(info)
  const source = join(folder, 'A note é.md')
  writeFileSync(source, '# Hello\n')
  const api = desktopTrashOperations(() => ({ files, info }))
  return { source, files, info, api, fp: readOnce(source).fp, receipt: api.receipt() }
}
it('moves the actual file to desktop Trash and restores its identity and original path', () => {
  const { source, files, info, api, fp, receipt } = setup(),
    inode = statSync(source).ino
  api.returnToTrash(receipt, source, fp)
  expect(existsSync(source)).toBe(false)
  expect(statSync(join(files, readdirSync(files)[0])).ino).toBe(inode)
  expect(readFileSync(join(info, readdirSync(info)[0]), 'utf8')).toContain('A%20note%20%C3%A9.md')
  api.restoreTrash(receipt, source, fp)
  expect(statSync(source).ino).toBe(inode)
  expect(readFileSync(source, 'utf8')).toBe('# Hello\n')
  expect(readdirSync(info)).toEqual([])
})
it('refuses an occupied restore path, a modified file and an unrelated or corrupt receipt', () => {
  const { source, files, api, fp, receipt } = setup()
  expect(() => api.returnToTrash('../outside', source, fp)).toThrow()
  api.returnToTrash(receipt, source, fp)
  writeFileSync(source, 'A newer file')
  expect(() => api.restoreTrash(receipt, source, fp)).toThrow()
  expect(readFileSync(source, 'utf8')).toBe('A newer file')
  expect(() => api.restoreTrash(receipt, join(folder, 'other.md'), fp)).toThrow()
  expect(readdirSync(files)).toHaveLength(1)
  rmSync(source)
  writeFileSync(join(files, readdirSync(files)[0]), 'Changed in trash')
  expect(() => api.restoreTrash(receipt, source, fp)).toThrow()
  expect(existsSync(source)).toBe(false)
})
it('an unavailable Trash refuses without deleting the source', () => {
  const { source, fp, receipt } = setup()
  const api = desktopTrashOperations(() => {
    throw new Error('desktop is unavailable')
  })
  expect(() => api.returnToTrash(receipt, source, fp)).toThrow(
    expect.objectContaining({ code: 'write-failed' }),
  )
  expect(readFileSync(source, 'utf8')).toBe('# Hello\n')
})
