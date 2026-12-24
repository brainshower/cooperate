import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { childState, prepareChildUndo } from './folderUndo'

const TAGS = 'com.apple.metadata:_kMDItemUserTags'
const PLIST = Buffer.from('<?xml version="1.0"?><plist version="1.0"><array><string>Green\n2</string></array></plist>')
const tagOf = (path: string) => Buffer.from(execFileSync('/usr/bin/xattr', ['-px', TAGS, path], { encoding: 'utf8' }).replace(/\s/g, ''), 'hex')

let dir: string
let note: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'folder-undo-')))
  note = join(dir, 'trip.md')
  writeFileSync(note, '# Trip\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test.runIf(process.platform === 'darwin')('puts back a removed file with its mode, tags and creation date', () => {
  chmodSync(note, 0o640)
  execFileSync('/usr/bin/xattr', ['-wx', TAGS, PLIST.toString('hex'), note])
  const past = new Date('2024-03-04T05:06:07.250Z')
  utimesSync(note, past, past)
  const created = statSync(note, { bigint: true }).birthtimeNs
  const removal = prepareChildUndo(note, childState(note), null).commit()
  expect(readdirSync(dir)).toStrictEqual([])
  removal.restore()
  const stat = statSync(note, { bigint: true })
  expect(readFileSync(note, 'utf8')).toBe('# Trip\n')
  expect(Number(stat.mode) & 0o7777).toBe(0o640)
  expect(stat.birthtimeNs).toBe(created)
  expect(tagOf(note)).toStrictEqual(PLIST)
  expect(readdirSync(dir)).toStrictEqual(['trip.md'])
})

test('rebuilds a removed file with only what a new file gets when nothing was captured', () => {
  const bytes = readFileSync(note)
  rmSync(note)
  const undo = prepareChildUndo(note, childState(note), bytes)
  undo.commit()
  expect(readFileSync(note, 'utf8')).toBe('# Trip\n')
  expect(statSync(note).mode & 0o7777).toBe(0o666 & ~process.umask())
})

test('refuses to put a removed file back over a file someone else made in its place', () => {
  const removal = prepareChildUndo(note, childState(note), null).commit()
  writeFileSync(note, 'someone else')
  expect(() => removal.restore()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  expect(readFileSync(note, 'utf8')).toBe('someone else')
  expect(readdirSync(dir)).toStrictEqual(['trip.md'])
})
