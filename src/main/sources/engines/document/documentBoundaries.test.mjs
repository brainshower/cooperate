import { Buffer } from 'node:buffer'
import {it,expect,vi,afterEach} from 'vitest'
import * as safety from '../../fileSafety'
import {documentConnector} from './documentConnector'
import {englishT} from '../../../../shared/i18n'
// The English the engine gives, from the same resources, so a wording change needs no test edit.
const say=(key,params)=>englishT('officeFiles:'+key,params)
vi.mock('../../fileSafety',async original=>({...await original(),readOnce:vi.fn()}))
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks()})
const normal={format:'md',summarize:(doc,meta)=>({doc,title:meta.title})}
const stub=(name='doc.md',contract=normal,parse=()=>1,timeoutMs)=>documentConnector(name,contract,parse,{timeoutMs})
it.each([
  [null,true,'noContract'],[[],true,'noContract'],[{},true,'noFormat'],
  [{...normal,format:''},true,'noFormat'],[{format:'txt'},true,'noSummarize'],
  [{...normal,rules:null},true,'rulesNotList'],[{...normal,rules:[null]},true,'ruleNeedsTest'],
  [{...normal,rules:[{test(){},problem:''}]},true,'ruleNeedsTest'],
  [normal,false,'noParser'],
])('reports the exact failing part of the declaration %#',(contract,parser,detail)=>{
  expect(()=>stub('doc.md',contract,parser?()=>1:null)).toThrow(expect.objectContaining({code:'contract',ref:{key:'officeFiles:document.notSetUp',params:{file:'doc.md',reason:say('document.setup.'+detail)}},message:say('document.notSetUp',{file:'doc.md',reason:say('document.setup.'+detail)})}))
})
it.each([
  ['EACCES','unreadable',say('document.cantOpen',{file:'doc.md'})],
  ['EPERM','unreadable',say('document.cantOpen',{file:'doc.md'})],
  ['EIO','unreadable',say('document.cantRead',{file:'doc.md',reason:'disk error'})],['EISDIR','no-file',say('document.notFile',{file:'doc.md'})],
])('translates a native %s error',(errno,code,message)=>{
  safety.readOnce.mockImplementation(()=>{throw Object.assign(Error('disk error'),{code:errno})})
  expect(()=>stub().snapshot()).toThrow(expect.objectContaining({code,message}))
})
it.each([[null,say('document.noReason')],[undefined,say('document.noReason')],[Error('parser failure'),'parser failure'],[42,'42']])('reports parser failures %#',async(value,why)=>{
  safety.readOnce.mockReturnValue({bytes:Buffer.from('hi'),fp:'one'})
  const c=stub('plan',normal,()=>{throw value})
  await expect(c.read()).rejects.toMatchObject({code:'contract',ref:{key:'officeFiles:document.unreadableAs'},message:say('document.unreadableAs',{file:'plan',format:'md',reason:why})})
  expect(await c.check()).toEqual([{id:'plan',problem:say('document.unreadableAs',{file:'plan',format:'md',reason:why})}])
})
it.each([[()=>null,say('document.summaryNotFields')],[()=>[], say('document.summaryNotFields')],[()=>({bad(){}}),say('document.summaryNotPlain')],[()=>{throw 'summary error'},say('document.summaryFailed',{reason:'summary error'})]])('reports an incompatible summary %#',async(summarize,message)=>{
  safety.readOnce.mockReturnValue({bytes:Buffer.alloc(0),fp:'one'})
  await expect(stub('doc.md',{...normal,summarize}).discover()).rejects.toMatchObject({code:'contract',message:say('document.unreadableAs',{file:'doc.md',format:'md',reason:message})})
})
it.each([[20,1],[2200,2]])('reports the configured duration %i',async(ms,seconds)=>{
  vi.useFakeTimers();safety.readOnce.mockReturnValue({bytes:Buffer.alloc(0),fp:'one'})
  const pending=expect(stub('doc.md',normal,()=>new Promise(()=>{}),ms).read()).rejects.toMatchObject({message:say('document.unreadableAs',{file:'doc.md',format:'md',reason:say('document.tooSlow',{seconds})})})
  await vi.advanceTimersByTimeAsync(ms);await pending
})
it('distinguishes nontext rule metadata from empty text and gives filenames on write refusals',()=>{
  expect(()=>stub('doc.md',{...normal,format:42})).toThrow(say('document.setup.noFormat'))
  expect(()=>stub('doc.md',{...normal,rules:[{test:()=>true,problem:3}]})).toThrow(say('document.setup.ruleNeedsTest'))
  expect(()=>stub().write()).toThrow(expect.objectContaining({ref:{key:'officeFiles:document.readOnly',params:{file:'doc.md'}},message:say('document.readOnly',{file:'doc.md'})}))
  expect(()=>stub().prepare()).toThrow(say('document.readOnly',{file:'doc.md'}))
})
it('keeps the actual rule error and distinguishes ordinary objects from thenables and empty verdicts',async()=>{
  safety.readOnce.mockReturnValue({bytes:Buffer.alloc(0),fp:'one'})
  const c=stub('x',{...normal,rules:[
    {problem:'threw',test(){throw Error('actual reason')}},{problem:'no',test:()=>undefined},
    {problem:'ordinary',test:()=>({then:42})},{problem:'later',test:()=>({then(){}})},
  ]})
  expect(await c.check()).toEqual([{id:'x',problem:say('document.ruleCheckFailed',{problem:'threw',reason:'actual reason'})},{id:'x',problem:'no'},{id:'x',problem:say('document.ruleCantWait',{problem:'later'})}])
})
it.each([false,true])('concurrent parses of different revisions settle in either order without clearing another read (%s)',async(reverse)=>{
  vi.useFakeTimers()
  let fp='A';safety.readOnce.mockImplementation(()=>({bytes:Buffer.from(fp),fp}))
  const completions={}
  const parse=vi.fn(bytes=>new Promise(done=>{completions[Buffer.from(bytes).toString()]=done}))
  const c=stub('x',normal,parse)
  const first=c.read();await Promise.resolve()
  fp='B';const second=c.read();await Promise.resolve()
  if(reverse){completions.B('B');await second;completions.A('A');await first}
  else {completions.A('A');await first;const third=c.read();await Promise.resolve();expect(parse).toHaveBeenCalledTimes(2);completions.B('B');await Promise.all([second,third])}
  expect(vi.getTimerCount()).toBe(0)
})
