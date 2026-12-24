import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {sourceText} from '../../fileSafety'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it} from 'vitest'
import {documentFixtures} from './documentFixtures.mjs'
import {installedDocument} from './installedDocument'
import {englishT} from '../../../../shared/i18n'

const folders:string[]=[]
function setup(code:string,timeout=1500) {
  const dir=mkdtempSync(join(tmpdir(),'document-worker-'));folders.push(dir)
  const path=join(dir,'plan.md'),module=join(dir,'parser.mjs')
  writeFileSync(path,'First');writeFileSync(module,code)
  return {module,path,connector:installedDocument(dir,'parser.mjs',path,timeout)}
}
const normal='export const contract={format:"md",summarize:(value,{title})=>({title,value})}; export function parse(bytes){return new TextDecoder().decode(bytes)}'
afterEach(()=>{for(const dir of folders.splice(0)) rmSync(dir,{recursive:true,force:true})})

it('terminates a tight parser loop, refuses the write, and retries identical bytes with the repaired module',async()=>{
  const {connector,module,path}=setup(normal.replace('return new TextDecoder().decode(bytes)','while(true){}'),500)
  await expect(connector.read()).rejects.toMatchObject({code:'contract'})
  writeFileSync(module,normal)
  expect(await connector.read()).toEqual([{id:'plan.md',fields:{title:'plan',value:'First'}}])
  writeFileSync(path,'Second')
  expect(await connector.document()).toBe('Second')
  expect(()=>connector.prepare()).toThrow(expect.objectContaining({code:'read-only'}))
})
it('rejects non-plain summary members and reports throwing or asynchronous rules',async()=>{
  const {connector,module}=setup(normal.replace('({title,value})','({date:new Date()})'))
  await expect(connector.read()).rejects.toMatchObject({code:'contract'})
  writeFileSync(module,normal.replace('format:"md"', 'format:"md",rules:[{problem:"throws",test(){throw Error("bad")}}, {problem:"waits",async test(){return true}}]'))
  expect((await connector.check()).map(p=>p.problem)).toEqual([englishT('officeFiles:document.hook.ruleCheckFailed',{problem:'throws',reason:'bad'}),englishT('officeFiles:document.hook.ruleCantWait',{problem:'waits'})])
})
it('runs the actual Deck Presenter parser and its relative modules in the isolated worker',async()=>{
  const poc=documentFixtures()
  const doc=installedDocument(join(poc,'extensions/deck-presenter'),'sources/deck.mjs',join(poc,'samples/deck-presenter/review.pptx'))
  expect(await doc.discover()).toMatchObject({slides:5,title:'review'})
  expect(await doc.check()).toEqual([])
})
it('supplies isolated byte codecs for sliced buffers, byte streams and Unicode without exposing the bridge',async()=>{
  const code=`export const contract={format:'md',summarize:doc=>doc}
  export async function parse(bytes){
    const encoded=new TextEncoder().encode('AóBCD')
    const dec=new TextDecoder()
    const sliced=new Uint8Array(encoded.buffer,1,2)
    let refusal='';try{new TextDecoder('made-up-codec').decode(bytes)}catch(e){refusal=e.message}
    const stream=new Blob(['a',new Uint8Array([98]),new Uint8Array([99]).buffer]).stream()
    return {slice:dec.decode(sliced),empty:dec.decode(),all:dec.decode(encoded.buffer),length:new TextEncoder().encode().length,
      stream:dec.decode(await new Response(stream).arrayBuffer()),base:btoa('ab'),inverse:atob('YWI='),refusal,
      hidden:typeof __codec+','+typeof __bytes,large:dec.decode(new Uint8Array(17000)).length}
  }`
  const c=setup(code).connector
  expect(await c.discover()).toEqual({slice:'ó',empty:'',all:'AóBCD',length:0,stream:'abc',base:'YWI=',inverse:'ab',
    refusal:sourceText({key:'sources:sandbox.badEncoding'}),hidden:'undefined,undefined',large:17000})
})
it('uses a filename extension for the reader format and reports a failed check once',async()=>{
  const item=setup(normal.replace('return new TextDecoder().decode(bytes)','throw Error("empty document")'))
  expect(await item.connector.check()).toEqual([{id:'plan.md',problem:englishT('officeFiles:document.unreadableAs',{file:'plan.md',format:'md',reason:'empty document'})}])
  const path=join(folders.at(-1)!,'README')
  writeFileSync(path,'')
  const c=installedDocument(folders.at(-1)!,'parser.mjs',path)
  expect(c.spec()).toMatchObject({format:'document'})
})
it('inflates a deflated payload through the isolated byte stream',async()=>{
  const c=setup(`export const contract={format:'txt',summarize:value=>({value})}
    export async function parse(){const raw=Uint8Array.from([243,72,205,201,201,7,0]);const stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));return new TextDecoder().decode(await new Response(stream).arrayBuffer())}`).connector
  expect(await c.discover()).toEqual({value:'Hello'})
})
it('applies the configured outer document deadline to a parser that never responds',async()=>{
  const c=setup(normal.replace('return new TextDecoder().decode(bytes)','return new Promise(()=>{})'),150).connector
  await expect(c.read()).rejects.toMatchObject({code:'contract',ref:{key:'officeFiles:document.unreadableAs'},message:englishT('officeFiles:document.unreadableAs',{file:'plan.md',format:'md',reason:englishT('officeFiles:document.tooSlow',{seconds:1})})})
})
it('resolves OOXML relationship parts with isolated URL values, never exposing a native URL or navigation capability',async()=>{
  const c=setup(`export const contract={format:'pptx',summarize:d=>d}
    export function parse(){
      const base=new URL('https://package.invalid/ppt/slides/slide1.xml')
      const part=new URL('../media/image%201.png?theme=light#thumb',base)
      let invalid=0
      for(const args of [['not a URL'],['relative','']])try{new URL(...args)}catch(e){if(e instanceof TypeError && e.message==='Invalid URL')invalid++}
      return {path:part.pathname,pathname:base.pathname,href:String(part),serialized:part.toJSON(),origin:part.origin,
        search:part.search,hash:part.hash,absolute:new URL('file:///zip/slide1.xml').href,invalid,
        exposure:[typeof fetch,typeof process,typeof __codec].join(',')}
    }`).connector
  const href='https://package.invalid/ppt/media/image%201.png?theme=light#thumb'
  expect(await c.discover()).toEqual({path:'/ppt/media/image%201.png',pathname:'/ppt/slides/slide1.xml',href,serialized:href,origin:'https://package.invalid',search:'?theme=light',hash:'#thumb',absolute:'file:///zip/slide1.xml',invalid:2,exposure:'undefined,undefined,undefined'})
})
it.each([
  ['a contract with no format',normal.replace('format:"md"','format:""'),'contractIncomplete'],
  ['a module with no parser',normal.replace('export function parse','function parse'),'contractIncomplete'],
  ['a parser that found nothing',normal.replace('return new TextDecoder().decode(bytes)','return null'),'parserFoundNothing'],
  ['a summary that is not plain',normal.replace('({title,value})','({made:new Date()})'),'summaryNotPlain'],
  ['rules that are not a list',normal.replace('format:"md"','format:"md",rules:{}'),'rulesNotList'],
  ['a rule with no test',normal.replace('format:"md"','format:"md",rules:[{problem:"empty"}]'),'ruleNeedsTest'],
] as const)('T-U-054 %s says what is wrong with the extension',async(_name,code,message)=>{
  const {connector}=setup(code)
  expect(await connector.check()).toEqual([{id:'plan.md',problem:englishT('officeFiles:document.unreadableAs',{file:'plan.md',format:'md',reason:englishT('officeFiles:document.hook.'+message as 'officeFiles:document.hook.rulesNotList')})}])
})
