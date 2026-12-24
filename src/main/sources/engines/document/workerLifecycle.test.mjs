import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll,it,expect,vi} from 'vitest'
import {runFileHook} from './fileHookWorker'
import {englishT} from '../../../../shared/i18n'
const observed=vi.hoisted(()=>({request:null,outcome:null}))
vi.mock('../../../actions/extensionSandbox',()=>({runInSandbox:async request=>{observed.request=request;return observed.outcome(request)}}))
const folder=mkdtempSync(join(tmpdir(),'file-hook-'))
afterAll(()=>rmSync(folder,{recursive:true,force:true}))
it.each([
  ['a thrown message',()=>({ok:false,message:'invalid bytes'}),'invalid bytes'],
  ['an empty message',()=>({ok:false,message:''}),''],
  ['a stop',request=>{throw request.errors.stopped()},englishT('officeFiles:document.hook.stopped')],
  ['a timeout',request=>{throw request.errors.timeout()},englishT('officeFiles:document.hook.timeout')],
])('translates %s into a contract error',async(_name,outcome,message)=>{
  observed.outcome=outcome
  await expect(runFileHook(folder,'file.mjs','code',new Uint8Array([65]),290)).rejects.toMatchObject({code:'contract',message})
})
it('runs the hook in the sandbox for its extension, with its bytes and its deadline',async()=>{
  observed.outcome=()=>({ok:true,value:false})
  await expect(runFileHook(folder,'parser.mjs','program',new Uint8Array([123]),250)).resolves.toBe(false)
  const root=realpathSync(folder)
  expect(observed.request).toMatchObject({key:'extension:'+root,root,timeoutMs:250,imports:{outside:englishT('officeFiles:document.hook.outside'),bareImport:englishT('officeFiles:document.hook.bareImport')},
    job:{kind:'module',entry:'import * as hook from "./parser.mjs"\nprogram',entryIdentifier:join(root,'<host>'),exportName:'result',timeout:250,bytes:new Uint8Array([123]),bareImport:englishT('officeFiles:document.hook.bareImport')}})
  await runFileHook(folder,'parser.mjs','script',new Uint8Array())
  expect(observed.request.timeoutMs).toBe(15_000)
})
it('a missing extension folder is a contract error before anything runs',async()=>{
  observed.request=null
  await expect(runFileHook(join(folder,'gone'),'parser.mjs','script',new Uint8Array())).rejects.toMatchObject({code:'contract',message:expect.stringMatching(/ENOENT/)})
  expect(observed.request).toBe(null)
})
