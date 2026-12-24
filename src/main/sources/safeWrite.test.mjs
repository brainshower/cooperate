import { Buffer } from 'node:buffer'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import {fstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {discardUnfinishedSourceCopies, writeSourceCopy} from './safeWrite'

vi.mock(import('node:crypto'), async importOriginal => ({...await importOriginal(), randomUUID:()=> 'controlled-name'}))
vi.mock(import('node:fs'), async importOriginal=>{
  const fs=await importOriginal()
  return {...fs,writeFileSync:vi.fn(fs.writeFileSync)}
})

let dir,file,copy
beforeEach(()=>{
  dir=realpathSync(mkdtempSync(join(tmpdir(),'checked-copy-owner-')));file=join(dir,'reading.json')
  copy=join(dir,'.reading.json.controlled-name.tmp')
  writeFileSync(file,'original')
})
afterEach(()=>{
  discardUnfinishedSourceCopies()
  rmSync(dir,{recursive:true,force:true})
})

test('creates a private sibling containing exactly the checked bytes and releases it on shutdown',()=>{
  const bytes=Buffer.from([0,42,255])
  expect(writeSourceCopy(file,bytes)).toBe(copy)
  expect(readFileSync(copy)).toStrictEqual(bytes)
  expect(statSync(copy).mode&0o777).toBe(0o600)
  discardUnfinishedSourceCopies()
  expect(readdirSync(dir)).toStrictEqual(['reading.json'])
})

test('leaves a colliding file and its original contents out of shutdown cleanup',()=>{
  writeFileSync(copy,'another writer')
  expect(()=>writeSourceCopy(file,Buffer.from('proposal'))).toThrow(expect.objectContaining({code:'EEXIST'}))
  discardUnfinishedSourceCopies()
  expect(readFileSync(copy,'utf8')).toBe('another writer')
  expect(readFileSync(file,'utf8')).toBe('original')
})

test('closes a failed write and removes only its partial owned file',async()=>{
  const fs=await vi.importActual('node:fs')
  let captured
  writeFileSync.mockImplementationOnce((fd,bytes)=>{
    captured=fd
    fs.writeFileSync(fd,bytes.subarray(0,1))
    throw Error('out of space')
  })
  expect(()=>writeSourceCopy(file,Buffer.from('proposal'))).toThrow('out of space')
  expect(()=>fstatSync(captured)).toThrow(expect.objectContaining({code:'EBADF'}))
  expect(readdirSync(dir)).toStrictEqual(['reading.json'])
  writeFileSync(copy,'next writer')
  discardUnfinishedSourceCopies()
  expect(readFileSync(copy,'utf8')).toBe('next writer')
})
