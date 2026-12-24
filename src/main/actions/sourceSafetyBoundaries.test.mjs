import { Buffer } from 'node:buffer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import * as fs from 'node:fs'
import { canWrite, readOnce, SourceError, sourceText, target } from '../sources/fileSafety'
import { target as writableTarget, swapper, tempBeside } from '../sources/safeWrite'
import { withSourceHolds } from '../sources/hold'

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal()
  return {...fs, accessSync:vi.fn(fs.accessSync),fstatSync:vi.fn(fs.fstatSync),closeSync:vi.fn(fs.closeSync),writeFileSync:vi.fn(fs.writeFileSync)}
})
let dir, file
beforeEach(()=>{
  dir=fs.mkdtempSync(join(tmpdir(),'source-safety-'))
  file=join(dir,'people.csv')
  fs.writeFileSync(file,'old')
})
afterEach(()=>{ fs.rmSync(dir,{recursive:true,force:true}); vi.clearAllMocks(); vi.useRealTimers() })

it('distinguishes permission denials from other filesystem failures and reports the lock name',()=>{
  for(const code of ['EACCES','EPERM','EROFS','ENOSPC',undefined]){
    const error=Object.assign(Error('failure'),{code})
    fs.accessSync.mockImplementationOnce(()=>{throw error})
    if(['EACCES','EPERM','EROFS'].includes(code)) expect(()=>canWrite(file)).toThrow(expect.objectContaining({code:'read-only-file',message:sourceText({key:'sources:files.readOnly',params:{file:'people.csv'}})}))
    else expect(()=>canWrite(file)).toThrow(error)
  }
  fs.chmodSync(file,0o444)
  const calls=fs.accessSync.mock.calls.length
  expect(()=>canWrite(file)).toThrow(expect.objectContaining({code:'read-only-file'}))
  expect(fs.accessSync).toHaveBeenCalledTimes(calls)
  const lock='.~lock.people.csv#'
  fs.writeFileSync(join(dir,lock),'')
  expect(()=>canWrite(file)).toThrow(expect.objectContaining({code:'open-elsewhere',details:{lock}}))
})

it('retains precise file identity and closes the descriptor when metadata lookup fails',()=>{
  fs.fstatSync.mockImplementationOnce((_, options)=>{
    expect(options).toStrictEqual({bigint:true})
    return {dev:12345678901234567890n,ino:98765432109876543210n}
  })
  expect(readOnce(file).fileId).toStrictEqual({device:'12345678901234567890',inode:'98765432109876543210'})
  const failure=Error('metadata unreadable')
  fs.fstatSync.mockImplementationOnce(()=>{throw failure})
  expect(()=>readOnce(file)).toThrow(failure)
  expect(fs.closeSync).toHaveBeenCalledTimes(2)
  expect(()=>target(join(dir,'gone.csv'))).toThrow(expect.objectContaining({code:'no-file',message:sourceText({key:'sources:files.missing',params:{file:'gone.csv'}})}))
  const cycle=join(dir,'cycle')
  fs.symlinkSync(cycle,cycle)
  for(const resolve of [writableTarget,target]) expect(()=>resolve(cycle)).toThrow(expect.objectContaining({code:'ELOOP'}))
})

it('rejects a stale base before journaling it and cleans up a failed exclusive rollback copy',()=>{
  const old=readOnce(file)
  const bytes=Buffer.from('new')
  const copy=tempBeside(file)
  expect(basename(copy)).toMatch(/^\.people\.csv\.[^.]+\.tmp$/)
  fs.writeFileSync(copy,bytes)
  fs.writeFileSync(file,'edit')
  const beforeSwap=vi.fn()
  expect(()=>swapper(file,copy,old.fp,bytes).commit(beforeSwap)).toThrow(expect.objectContaining({code:'changed-since',message:sourceText({key:'sources:safeWrite.changedSinceRead',params:{file:'people.csv'}})}))
  expect(beforeSwap).not.toHaveBeenCalled()
  expect(fs.existsSync(copy)).toBe(false)
  fs.writeFileSync(copy,bytes)
  const landed=swapper(file,copy,readOnce(file).fp,bytes).commit()
  const failure=Error('volume full')
  const write=vi.importActual('node:fs')
  return write.then(real=>{
    fs.writeFileSync.mockImplementationOnce((dest,before,opts)=>{
      expect(opts).toStrictEqual({flag:'wx',mode:0o600})
      real.writeFileSync(dest,before.subarray(0,1),opts)
      throw failure
    })
    expect(()=>landed.restore()).toThrow(failure)
    expect(fs.readdirSync(dir)).toStrictEqual(['people.csv'])
    expect(fs.readFileSync(file)).toStrictEqual(bytes)
  })
})

it('does not retry unrelated engine failures or foreign errors bearing a similar code',async()=>{
  for(const error of [new SourceError('contract','failed'),Object.assign(Error('external'),{code:'changed-since'})]){
    const run=vi.fn().mockRejectedValueOnce(error).mockResolvedValue('would lose failure')
    await expect(withSourceHolds([file],run)).rejects.toBe(error)
    expect(run).toHaveBeenCalledOnce()
  }
})

it('expires an already elapsed wait immediately and reports which file the caller waited for',async()=>{
  vi.useFakeTimers({toFake:['performance','setTimeout','clearTimeout']})
  const waiting=vi.fn()
  let release
  const held=withSourceHolds([file],()=>new Promise(resolve=>{release=resolve}))
  await Promise.resolve()
  try {
    const rejection=expect(withSourceHolds([file],async()=>{}, {waitMs:0, waiting})).rejects.toMatchObject({code:'busy',message:sourceText({key:'sources:hold.busy',params:{file:'people.csv'}})})
    expect(vi.getTimerCount()).toBe(0)
    await rejection
    expect(waiting).toHaveBeenCalledExactlyOnceWith(target(file))
  } finally {release(); await held}
})

it('takes file holds in one canonical order even when callers supply the opposite order',async()=>{
  const first=join(dir,'a.csv'),second=join(dir,'b.csv')
  fs.writeFileSync(first,'a');fs.writeFileSync(second,'b')
  let releaseFirst,waitStarted
  const waiting=new Promise(resolve=>{waitStarted=resolve})
  const active=withSourceHolds([first],()=>new Promise(resolve=>{releaseFirst=resolve}))
  await Promise.resolve()
  const reversed=withSourceHolds([second,first],async()=>{}, {waiting:waitStarted})
  try {
    await waiting
    await expect(withSourceHolds([second],async()=>'free',{waitMs:0})).resolves.toBe('free')
  } finally {releaseFirst();await active;await reversed}
})

it('releases multiple holds in reverse acquisition order on failure, waking both independent waiters',async()=>{
  const first=join(dir,'a.csv'),second=join(dir,'b.csv')
  fs.writeFileSync(first,'a');fs.writeFileSync(second,'b')
  let release,entered
  const running=new Promise(resolve=>{entered=resolve})
  const active=withSourceHolds([first,second],async()=>{entered();await new Promise(resolve=>{release=resolve});throw Error('failed')})
  await running
  const order=[]
  const a=withSourceHolds([first],async()=>order.push('a'))
  const b=withSourceHolds([second],async()=>order.push('b'))
  release()
  await expect(active).rejects.toThrow('failed')
  await Promise.all([a,b])
  expect(order).toStrictEqual(['b','a'])
})

it('T-U-039 parses the bytes from one descriptor when another app renames a new file over its path mid-read', async () => {
  const { csvConnector } = await import('../sources/engines/csv/csvConnector')
  const real = await vi.importActual('node:fs')
  const newer = join(dir, 'new.csv')
  fs.writeFileSync(file, 'ID,Name\n1,Ada\n')
  fs.writeFileSync(newer, 'ID,Name\n2,Grace\n')
  const connector = csvConnector(file, { delimiter: ',', identifier: 'id',
    fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } })
  fs.fstatSync.mockImplementationOnce((fd, opts) => {
    fs.renameSync(newer, file)
    return real.fstatSync(fd, opts)
  })
  expect(await connector.read()).toStrictEqual([{ id: '1', fields: { id: '1', name: 'Ada' } }])
  await expect(Promise.resolve().then(() => connector.write([{ op: 'remove', id: '1' }]))).rejects.toMatchObject({ code: 'changed-since' })
  expect(fs.readFileSync(file, 'utf8')).toBe('ID,Name\n2,Grace\n')
})
