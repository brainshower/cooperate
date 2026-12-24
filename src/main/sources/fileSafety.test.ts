import { chmodSync, linkSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { setPlaceholderProbe } from './datalessFile'
import { canWrite, readOnce, SourceError, sourceText, target } from './fileSafety'

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-safety-'))
  path = join(dir, 'contacts.xlsx')
  writeFileSync(path, 'contacts')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('T-U-076 refuses a read-only file before creating a copy and still reads it', () => {
  chmodSync(path, 0o444)
  expect(() => canWrite(path)).toThrow(expect.objectContaining({
    code: 'read-only-file', message: sourceText({key:'sources:files.readOnly',params:{file:'contacts.xlsx'}}),
  }))
  expect(readOnce(path).bytes.toString()).toBe('contacts')
  expect(readdirSync(dir)).toStrictEqual(['contacts.xlsx'])
})

test.each(['~$contacts.xlsx', '~$ntacts.xlsx', '.~lock.contacts.xlsx#'])('T-U-076 respects %s beside the target', lock => {
  const alias = join(dir, 'alias.xlsx')
  symlinkSync(path, alias)
  writeFileSync(join(dir, lock), '')
  expect(() => canWrite(alias)).toThrow(expect.objectContaining({
    code: 'open-elsewhere', message: sourceText({key:'sources:files.openElsewhere',params:{file:'contacts.xlsx'}}),
  }))
  expect(readOnce(alias).bytes.toString()).toBe('contacts')
  expect(readdirSync(dir).sort()).toStrictEqual([lock, 'alias.xlsx', 'contacts.xlsx'].sort())
  rmSync(join(dir, lock))
  expect(canWrite(alias)).toBe(target(path))
})

test('T-U-067 refuses a second hard link and preserves both names', () => {
  const alias = join(dir, 'also-contacts.xlsx')
  linkSync(path, alias)
  expect(() => canWrite(path)).toThrow(expect.objectContaining({
    code: 'linked-file', message: sourceText({key:'sources:files.linked',params:{file:'contacts.xlsx'}}),
  }))
  expect(readOnce(alias).bytes.toString()).toBe('contacts')
  expect(readOnce(path).bytes.toString()).toBe('contacts')
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-014 reports an OS-denied source read with the file name and a recovery action', () => {
  chmodSync(path,0o000)
  expect(()=>readOnce(path)).toThrow(expect.objectContaining({
    code:'unreadable',message:sourceText({key:'sources:files.unreadable',params:{file:'contacts.xlsx'}}),
  }))
})

test('T-U-152 neither reads nor writes a file that is only a cloud placeholder', () => {
  const restore = setPlaceholderProbe({ isDataless: file => file === target(path) })
  try {
    const refusal = expect.objectContaining({ code: 'unreadable', message: sourceText({ key: 'sources:placeholder.downloading', params: { file: 'contacts.xlsx' } }) })
    expect(() => readOnce(path)).toThrow(refusal)
    expect(() => canWrite(path)).toThrow(refusal)
  } finally { restore() }
  expect(readOnce(path).bytes.toString()).toBe('contacts')
})

test('gives the file\'s signature as the read began, and what a refusal says', () => {
  const info = statSync(path, { bigint: true })
  expect(readOnce(path).signature).toStrictEqual({ text: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs })
  const message = { key: 'sources:files.missing', params: { file: 'x' } } as const
  expect(new SourceError('no-file', message)).toMatchObject({ code: 'no-file', message: sourceText(message), ref: message })
  expect(new SourceError('no-file', 'plain')).toMatchObject({ message: 'plain', ref: undefined })
})
