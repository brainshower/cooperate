import { jsonConnector } from '../sources/engines/recordsFile/recordsFile'
import { sourceText } from '../sources/fileSafety'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { tmpdir } from 'node:os'
import { dirname, join, basename } from 'node:path'
import * as fs from 'node:fs'
import * as child from 'node:child_process'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import XlsxPopulate from 'xlsx-populate'
import { csvConnector } from '../sources/engines/csv/csvConnector'
import { spreadsheetConnector } from '../sources/engines/spreadsheet/spreadsheetConnector'
import { runAction } from './runner'
import { placeNew } from '../sources/safeWrite'

vi.mock(import('node:fs'),async load=>{
  const real=await load()
  return {...real,fstatSync:vi.fn(real.fstatSync),openSync:vi.fn(real.openSync),fsyncSync:vi.fn(real.fsyncSync),closeSync:vi.fn(real.closeSync),
    linkSync:vi.fn(real.linkSync),renameSync:vi.fn(real.renameSync),writeFileSync:vi.fn(real.writeFileSync)}
})
vi.mock(import('node:child_process'),async load=>{
  const real=await load()
  return {...real,execFileSync:vi.fn(real.execFileSync)}
})
let dir
beforeEach(()=>{dir=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'source-durability-')))})
afterEach(()=>{fs.rmSync(dir,{recursive:true,force:true});vi.resetAllMocks()})

// A folder is flushed fully after each rename: F_FULLFSYNC through the native helper on
// macOS, fsync elsewhere. Calls onFlush(path) before each real flush of a file or folder,
// wherever it happens, so a test can watch it or make it fail; kind is 'full flush' for the
// native F_FULLFSYNC and 'sync' for a plain fsync.
async function watchFlushes(onFlush){
  const real=await vi.importActual('node:fs'),proc=await vi.importActual('node:child_process')
  const opened=new Map()
  fs.openSync.mockImplementation((p,...args)=>{const fd=real.openSync(p,...args);opened.set(fd,p);return fd})
  fs.closeSync.mockImplementation(fd=>{opened.delete(fd);return real.closeSync(fd)})
  fs.fsyncSync.mockImplementation(fd=>{onFlush(opened.get(fd),'sync');return real.fsyncSync(fd)})
  child.execFileSync.mockImplementation((cmd,args,...rest)=>{
    if(basename(cmd)==='source-file' && args[0]==='flush') onFlush(args[1],'full flush')
    return proc.execFileSync(cmd,args,...rest)
  })
  return opened
}

async function prepare(format) {
  const file=join(dir,'people.'+format)
  const contract={format,sheet:'Contacts',headerRow:1,identifier:'id',fields:{id:{column:'Id',type:'text'},name:{column:'Name',type:'text'}}}
  if(format==='xlsx'){
    const wb=await XlsxPopulate.fromBlankAsync(),sheet=wb.sheet(0).name('Contacts')
    sheet.cell('A1').value('Id');sheet.cell('B1').value('Name');sheet.cell('A2').value('a');sheet.cell('B2').value('Ann')
    await wb.toFileAsync(file)
  } else if(format==='json') fs.writeFileSync(file,'{"items":[{"id":"a","name":"Ann"}]}')
  else if(format==='yaml') fs.writeFileSync(file,'items:\n  - id: a\n    name: Ann\n')
  else fs.writeFileSync(file,'Id,Name\r\na,Ann\r\n')
  const contacts=format==='csv'?csvConnector(file,contract):format==='xlsx'?spreadsheetConnector(file,contract)
    :jsonConnector(file,{format,records:'items',identifier:'id',fields:{id:{type:'text',required:true},name:{type:'text'}}})
  const ext={schema:{id:'crm',actions:{rename:{access:'write',uses:['contacts']}}},code:{rename:()=>({plan:{contacts:[{op:'set',id:'a',fields:{name:'Anna'}}]}})}}
  return {file,run:(options={})=>runAction(ext,'rename',{},{contacts},options),read:()=>fs.readFileSync(file)}
}

test.each(['csv','xlsx','json','yaml'])('T-U-064 flushes the checked %s file before its rename and the folder after, including undo',async format=>{
  const {file,run}=await prepare(format)
  const real=await vi.importActual('node:fs')
  const events=[]
  await watchFlushes((path,kind)=>events.push([kind,path]))
  fs.renameSync.mockImplementation((from,to)=>{events.push(['rename',from,to]);return real.renameSync(from,to)})
  const watched=child.execFileSync.getMockImplementation()
  child.execFileSync.mockImplementation((cmd,args,...rest)=>{
    if(basename(cmd)==='source-file' && args[0]==='prepare') events.push(['native prepare',args[2]])
    return watched(cmd,args,...rest)
  })
  const reply=await run()
  await reply.undo()
  const swaps=events.filter(e=>e[0]==='rename' && e[2]===file)
  expect(swaps).toHaveLength(2)
  for (const swap of swaps){
    const i=events.indexOf(swap)
    expect(events.slice(0,i)).toContainEqual([process.platform==='darwin'?'native prepare':'sync',swap[1]])
    expect(events[i+1]).toStrictEqual([process.platform==='darwin'?'full flush':'sync',dirname(file)])
  }
})

test.each(['csv','xlsx'])('T-U-068 a partial %s copy failing for disk space is removed and the caller receives write-failed',async format=>{
  const {file,run,read}=await prepare(format),before=read()
  const real=await vi.importActual('node:fs')
  for(const code of ['ENOSPC','EDQUOT']){
    let faulted=false
    fs.writeFileSync.mockImplementation((p,data,...args)=>{
      if(typeof p==='string' && dirname(p)===dir && basename(p).startsWith('.people.')){
        faulted=true
        real.writeFileSync(p,Buffer.from(data).subarray(0,5))
        throw Object.assign(Error('no room'),{code})
      }
      return real.writeFileSync(p,data,...args)
    })
    await expect(run()).rejects.toMatchObject({code:'write-failed',message:sourceText({key:'sources:actions.diskFull'})})
    expect(faulted).toBe(true)
    expect(read()).toStrictEqual(before)
    expect(fs.readdirSync(dir)).toStrictEqual([basename(file)])
  }
})

test.runIf(process.platform==='darwin')('T-U-068 refuses a failed native xattr copy before replacing any bytes',async()=>{
  const {file,run,read}=await prepare('csv'),before=read()
  const real=await vi.importActual('node:child_process')
  child.execFileSync.mockImplementation((cmd,args,...rest)=>{
    if(basename(cmd)==='source-file' && args[0]==='prepare') throw Error('fcopyfile COPYFILE_XATTR failed')
    return real.execFileSync(cmd,args,...rest)
  })
  await expect(run()).rejects.toMatchObject({code:'write-failed'})
  expect(read()).toStrictEqual(before)
  expect(fs.readdirSync(dir)).toStrictEqual([basename(file)])
})

test.each([false,true])('T-U-068 a failed directory flush rolls the rename back and protects a racing external edit (%s)',async outside=>{
  const {file,run,read}=await prepare('csv'),before=read()
  const real=await vi.importActual('node:fs')
  let failNext=false
  fs.renameSync.mockImplementation((from,to)=>{
    real.renameSync(from,to)
    if(to===file && !didFail) failNext=true
  })
  let didFail=false
  await watchFlushes(path=>{
    if(failNext && path===dir){
      didFail=true;failNext=false
      if(outside)real.writeFileSync(file,'saved by Excel')
      throw Object.assign(Error('directory flush failed'),{code:'EIO'})
    }
  })
  const workspace={workspaceRoot:dir,itemId:'item',itemFolder:join(dir,'item'),by:{kind:'user',through:'crm'},bindings:{contacts:{entryId:'people',path:file}}}
  const err=await run({workspace}).catch(e=>e)
  expect(err.code).toBe('write-failed')
  expect(didFail).toBe(true)
  const journalDir=join(dir,'.cooperate','sources','changes')
  if(outside){
    expect(err.message).toBe(sourceText({key:'sources:safeWrite.notDurableNorRestored',params:{file:'people.csv'}})+' '+sourceText({key:'sources:actions.couldNotRestore',params:{sources:'contacts'}}))
    expect(err.details.cause).toContain(sourceText({key:'sources:safeWrite.changedSinceRead',params:{file:'people.csv'}}))
    expect(err.details).toMatchObject({putBack:[],notPutBack:['contacts']})
    expect(read().toString()).toBe('saved by Excel')
    const saved=fs.readdirSync(journalDir)
    expect(saved).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(join(journalDir,saved[0]),'utf8')).state).toBe('pending')
  } else {
    expect(err.message).toBe(sourceText({key:'sources:safeWrite.notDurableRestored',params:{file:'people.csv'}}))
    expect(read()).toStrictEqual(before)
    expect(fs.readdirSync(journalDir)).toStrictEqual([])
  }
  expect(fs.readdirSync(dir).filter(n=>n.startsWith('.people.'))).toStrictEqual([])
})

test.each(['original','edited','replaced','different-device'])('withdraws an undurable new file only when it still holds the checked copy (%s)',async scenario=>{
  const real=await vi.importActual('node:fs'),file=join(dir,'new.csv'),copy=join(dir,'.checked')
  fs.writeFileSync(copy,'checked')
  let linked=false
  fs.linkSync.mockImplementation((from,to)=>{real.linkSync(from,to);linked=true})
  await watchFlushes(path=>{
    if(linked && path===dir){
      linked=false
      if(scenario==='edited') real.writeFileSync(file,'another writer')
      if(scenario==='replaced'){real.unlinkSync(file);real.writeFileSync(file,'checked')}
      if(scenario==='different-device') fs.fstatSync.mockImplementationOnce((fd,options)=>{
        const stat=real.fstatSync(fd,options)
        return {...stat,dev:stat.dev+1n}
      })
      throw Error('directory unavailable')
    }
  })
  expect(()=>placeNew(copy,file)).toThrow(expect.objectContaining({code:'write-failed',message:sourceText({key:'sources:safeWrite.newNotDurable',params:{file:'new.csv'}})}))
  if(scenario==='original') expect(fs.existsSync(file)).toBe(false)
  else expect(fs.readFileSync(file,'utf8')).toBe(scenario==='edited'?'another writer':'checked')
})

test('keeps the recovery journal and removes an incomplete rollback copy when the volume fills after a rename',async()=>{
  const {file,run}=await prepare('csv')
  const real=await vi.importActual('node:fs')
  let renamed=false,interrupted=false,rollbackAttempt=false
  fs.renameSync.mockImplementation((from,to)=>{
    real.renameSync(from,to)
    if(to===file)renamed=true
  })
  const opened=await watchFlushes(path=>{
    if(renamed && !interrupted && path===dir){interrupted=true;throw Error('directory flush failed')}
  })
  fs.writeFileSync.mockImplementation((p,bytes,options)=>{
    const path=typeof p==='number'?opened.get(p):p
    if(interrupted && dirname(path)===dir && basename(path).startsWith('.people.')){
      rollbackAttempt=true
      if(typeof p==='string')expect(options).toStrictEqual({flag:'wx',mode:0o600})
      real.writeFileSync(p,Buffer.from(bytes).subarray(0,1),options)
      throw Object.assign(Error('disk full during restore'),{code:'ENOSPC'})
    }
    return real.writeFileSync(p,bytes,options)
  })
  const workspace={workspaceRoot:dir,itemId:'item',itemFolder:join(dir,'item'),by:{kind:'user',through:'crm'},bindings:{contacts:{entryId:'people',path:file}}}
  const err=await run({workspace}).catch(e=>e)
  expect(rollbackAttempt).toBe(true)
  expect(err).toMatchObject({code:'write-failed',details:{cause:'Error: disk full during restore',notPutBack:['contacts']}})
  expect(fs.readdirSync(dir).filter(n=>n.startsWith('.people.'))).toStrictEqual([])
  expect(fs.readdirSync(join(dir,'.cooperate','sources','changes'))).toHaveLength(1)
})

test('puts a source back from the journal when only the swap\'s own put-back failed',async()=>{
  const {file,run,read}=await prepare('csv')
  const before=read()
  const real=await vi.importActual('node:fs')
  let renamed=false,interrupted=false,refused=false
  fs.renameSync.mockImplementation((from,to)=>{
    // The rename that would put the file back at once fails; the next one, from the journal, works.
    if(to===file && interrupted && !refused){refused=true;throw Object.assign(Error('rename refused'),{code:'EIO'})}
    real.renameSync(from,to)
    if(to===file)renamed=true
  })
  await watchFlushes(path=>{
    if(renamed && !interrupted && path===dir){interrupted=true;throw Error('directory flush failed')}
  })
  const workspace={workspaceRoot:dir,itemId:'item',itemFolder:join(dir,'item'),by:{kind:'user',through:'crm'},bindings:{contacts:{entryId:'people',path:file}}}
  await expect(run({workspace})).rejects.toMatchObject({code:'write-failed',details:{putBack:['contacts'],notPutBack:[]}})
  expect(refused).toBe(true)
  expect(read()).toStrictEqual(before)
  expect(fs.readdirSync(join(dir,'.cooperate','sources','changes'))).toStrictEqual([])
})

test('reports a privacy denial from the operating system as an unreadable source',async()=>{
  const {readOnce}=await import('../sources/fileSafety')
  const file=join(dir,'private.csv')
  fs.writeFileSync(file,'private')
  fs.openSync.mockImplementationOnce(()=>{throw Object.assign(Error('privacy protection'),{code:'EPERM'})})
  expect(()=>readOnce(file)).toThrow(expect.objectContaining({code:'unreadable'}))
})

test('never publishes a new file if the checked copy cannot be flushed to storage', async () => {
  const copy = join(dir, 'checked.xlsx')
  const dest = join(dir, 'contacts.xlsx')
  fs.writeFileSync(copy, 'checked contents')
  const fault = Object.assign(new Error('storage flush failed'), { code: 'EIO' })
  if (process.platform === 'darwin') {
    const native = await vi.importActual('node:child_process')
    child.execFileSync.mockImplementation((binary, args, options) => {
      if (args?.[0] === 'flush' && args[1] === copy) throw fault
      return native.execFileSync(binary, args, options)
    })
  } else {
    fs.fsyncSync.mockImplementationOnce(() => { throw fault })
  }
  expect(() => placeNew(copy, dest)).toThrow('storage flush failed')
  expect(fs.linkSync).not.toHaveBeenCalled()
  expect(fs.existsSync(dest)).toBe(false)
  expect(fs.readFileSync(copy, 'utf8')).toBe('checked contents')
})
