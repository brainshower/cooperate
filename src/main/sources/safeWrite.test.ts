// Test Plan: extension-sources §4.4.1, extension-sources §4.4.2
import { execFileSync } from 'node:child_process'
import { chmodSync, chownSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { fingerprintOf, readOnce, sourceText } from './fileSafety'
import { createBookmark, flushFolder, resolveBookmark } from './fileMetadata'
import { discardUnfinishedSourceCopies, placeNew, swapper, tempBeside, target } from './safeWrite'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-metadata-'))
  file = join(dir, 'people.csv')
  writeFileSync(file, 'old')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test.runIf(process.platform === 'darwin')('T-U-066 keeps xattrs, permissions and creation date across swap and undo through a symlink', () => {
  const alias = join(dir, 'link')
  symlinkSync(file, alias)
  chmodSync(file, 0o640)
  const tags = 'com.apple.metadata:_kMDItemUserTags'
  const plist = Buffer.from('<?xml version="1.0"?><plist version="1.0"><array><string>Blue\n4</string></array></plist>')
  execFileSync('/usr/bin/xattr', ['-wx', tags, plist.toString('hex'), file])
  const created = statSync(file, { bigint: true }).birthtimeNs
  const original = readOnce(alias)
  const tmp = tempBeside(alias)
  writeFileSync(tmp, 'new')
  const result = swapper(alias, tmp, original.fp, Buffer.from('new')).commit()
  for (const expected of ['new', 'old']) {
    if (expected === 'old') result.restore()
    expect(lstatSync(alias).isSymbolicLink()).toBe(true)
    const stat = statSync(file, { bigint: true })
    expect(stat.birthtimeNs).toBe(created)
    expect(Number(stat.mode) & 0o777).toBe(0o640)
    const tagHex = execFileSync('/usr/bin/xattr', ['-px', tags, file], { encoding: 'utf8' }).replace(/\s/g, '')
    expect(Buffer.from(tagHex, 'hex')).toStrictEqual(plist)
    expect(readFileSync(alias, 'utf8')).toBe(expected)
    expect(readdirSync(dir).sort()).toStrictEqual(['link', 'people.csv'])
  }
})

test.runIf(process.platform === 'darwin')('T-U-069 identifies parsed bytes and resolves a native bookmark after rename', () => {
  const observed = readOnce(file)
  const bookmark = createBookmark(file)
  expect(bookmark).toBeTruthy()
  const moved = join(dir, 'moved.csv')
  renameSync(file, moved)
  writeFileSync(file, 'replacement')
  const renamed = readOnce(moved)
  expect(resolveBookmark(bookmark, observed.fileId)).toBe(renamed.path)
  expect(observed.fileId).toStrictEqual(renamed.fileId)
  expect(observed.fileId).not.toStrictEqual(readOnce(file).fileId)
  expect(observed.fp).toBe(fingerprintOf(observed.bytes))
  expect(resolveBookmark('bad bookmark', observed.fileId)).toBeUndefined()
})

test('removes only unfinished source copies at quit and leaves the original and unrelated files intact', () => {
  const ready = readOnce(file)
  const tmp = tempBeside(file)
  writeFileSync(tmp, 'pending edit')
  const other = join(dir, '.another-app.tmp')
  writeFileSync(other, 'other app')
  discardUnfinishedSourceCopies()
  expect(readFileSync(file)).toStrictEqual(ready.bytes)
  expect(readdirSync(dir).sort()).toStrictEqual(['.another-app.tmp', 'people.csv'])
})

test('gives the snapshot recorder the exact checked fingerprints and cancels an unrecordable swap',()=>{
  const original=readOnce(file)
  const updated=Buffer.from('new')
  const next=tempBeside(file,'.csv')
  expect(next).toMatch(/\.people\.csv\.[a-f0-9-]+\.csv$/)
  writeFileSync(next,updated)
  const swap=swapper(file,next,original.fp,updated)
  expect(()=>swap.commit((path,before,after)=>{
    expect(path).toBe(original.path)
    expect(before.bytes).toStrictEqual(original.bytes)
    expect(before.fp).toBe(original.fp)
    expect(after).toBe(fingerprintOf(updated))
    throw new Error('snapshot storage is full')
  })).toThrow('snapshot storage is full')
  expect(readFileSync(file)).toStrictEqual(original.bytes)
  expect(readdirSync(dir)).toStrictEqual(['people.csv'])
})

test('T-U-065 refuses a tampered checked copy; undo refuses to replace later external bytes',()=>{
  const old=readOnce(file)
  const updated=Buffer.from('new')
  const tmp=tempBeside(file)
  const tampered=swapper(file,tmp,old.fp,updated)
  writeFileSync(tmp,'tampered')
  expect(()=>tampered.commit()).toThrow(expect.objectContaining({code:'check-failed',message:sourceText({key:'sources:safeWrite.copyChanged'})}))
  expect(readdirSync(dir)).toStrictEqual(['people.csv'])
  expect(readFileSync(file)).toStrictEqual(old.bytes)
  const prepared=tempBeside(file)
  writeFileSync(prepared,updated)
  const landed=swapper(file,prepared,old.fp,updated).commit()
  expect(landed.fp).toBe(fingerprintOf(updated))
  writeFileSync(file,'external')
  expect(()=>landed.restore()).toThrow(expect.objectContaining({code:'changed-since',message:sourceText({key:'sources:safeWrite.changedSinceRead',params:{file:'people.csv'}})}))
  expect(readdirSync(dir)).toStrictEqual(['people.csv'])
  expect(readFileSync(file,'utf8')).toBe('external')
})

test('places a new file only once, and can allocate the hidden copy before its target exists',()=>{
  const dest=join(dir,'new.csv')
  expect(target(dest)).toBe(dest)
  const tmp=tempBeside(dest)
  writeFileSync(tmp,'new')
  placeNew(tmp,dest)
  expect(readFileSync(dest,'utf8')).toBe('new')
  const other=tempBeside(dest)
  writeFileSync(other,'competing copy')
  expect(()=>placeNew(other,dest)).toThrow(expect.objectContaining({code:'EEXIST'}))
  discardUnfinishedSourceCopies()
  expect(readdirSync(dir).sort()).toStrictEqual(['new.csv','people.csv'])
  expect(readFileSync(dest,'utf8')).toBe('new')
})

const flagsOf = (path: string) => Number(execFileSync('/usr/bin/stat', ['-f', '%f', path], { encoding: 'utf8' }).trim())
const UF_HIDDEN = 0x8000

test('gives a new file the mode a file normally created in its folder gets, not the private copy\'s', () => {
  const dest = join(dir, 'new.csv')
  const tmp = tempBeside(dest)
  writeFileSync(tmp, 'new', { flag: 'wx', mode: 0o600 })
  placeNew(tmp, dest)
  const usual = 0o666 & ~process.umask()
  expect(usual).not.toBe(0o600)
  expect(statSync(dest).mode & 0o7777).toBe(usual)
})

test.runIf(process.platform === 'darwin')('keeps the owner, group and hidden flag across a swap and its undo', () => {
  const folderGroup = statSync(dir).gid
  const otherGroup = process.getgroups!().find(group => group !== folderGroup)!
  chownSync(file, process.getuid!(), otherGroup)
  execFileSync('/usr/bin/chflags', ['hidden', file])
  const original = readOnce(file)
  const tmp = tempBeside(file)
  writeFileSync(tmp, 'new')
  expect(statSync(tmp).gid).toBe(folderGroup)
  const result = swapper(file, tmp, original.fp, Buffer.from('new')).commit()
  for (const expected of ['new', 'old']) {
    if (expected === 'old') result.restore()
    const stat = statSync(file)
    expect(readFileSync(file, 'utf8')).toBe(expected)
    expect(stat.uid).toBe(process.getuid!())
    expect(stat.gid).toBe(otherGroup)
    expect(flagsOf(file) & UF_HIDDEN).toBe(UF_HIDDEN)
  }
})

test.runIf(process.platform === 'darwin')('fully flushes a folder, as it does a file', () => {
  expect(() => flushFolder(dir)).not.toThrow()
  expect(() => flushFolder(join(dir, 'missing'))).toThrow()
})
