import {readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {basename,isAbsolute,join,relative,sep} from 'node:path'
import type {FileSourceDeclaration} from '../../../shared/actionSchema'
import type {ActionSource,ActionStep} from '../../actions/runner'
import {readOnce,SourceError} from '../fileSafety'
import {englishT} from '../../../shared/i18n'
import {discardSourceCopy,swapper,tempBeside} from '../safeWrite'
import {runFileHook} from './document/fileHookWorker'
type Fields=Record<string,unknown>
interface Row{id:string|number;fields:Fields}
interface View{rows:Row[];problems:{id?:unknown;field?:string;problem:string}[]}
const contractLiteral=(contract:Fields)=>JSON.stringify(contract)
function reader(folder:string,module:string,contract:Fields,bytes:Uint8Array):Promise<View>{
  const script=`const read=hook.read??hook.default?.read
const got=await read(fileBytes,${contractLiteral(contract)})
const rows=Array.isArray(got)?got:got?.rows, problems=got?.problems??[]
if(!Array.isArray(rows)||!rows.every(r=>r&&['string','number'].includes(typeof r.id)&&r.fields&&typeof r.fields==='object'&&!Array.isArray(r.fields))||!Array.isArray(problems)||!problems.every(p=>typeof p?.problem==='string')) throw Error(${JSON.stringify(englishT('engines:custom.rowsAndProblems'))})
export const result={rows,problems}`
  return runFileHook(folder,module,script,bytes) as Promise<View>
}
/** The connector's own writer: the file's bytes after `steps`. */
export async function encoded(folder:string,module:string,contract:Fields,steps:ActionStep[],today:string,bytes:Buffer) {
  const script=`const write=hook.write??hook.default?.write
const out=await write(fileBytes,${JSON.stringify(steps)},${contractLiteral(contract)},{today:${JSON.stringify(today)}})
if(!(out instanceof ArrayBuffer)&&!(out instanceof Uint8Array))throw Error(${JSON.stringify(englishT('engines:custom.encodedBytes'))})
export const result=new Uint8Array(out)`
  return Buffer.from(await runFileHook(folder,module,script,bytes) as Uint8Array)
}

export async function fileHookKind(folder:string,module:string):Promise<'rules'|'custom'>{
  return await runFileHook(folder,module,`const x=hook.default??hook
if(typeof (hook.read??x.read)==='function' && typeof (hook.write??x.write)==='function'){}else if(!Array.isArray(x))throw Error(${JSON.stringify(englishT('engines:custom.moduleShape'))})
export const result=Array.isArray(x)?'rules':'custom'`,new Uint8Array()) as 'rules'|'custom'
}

/** The contract installed with the extension, never one from outside its folder. */
export function installedContract(folder:string,source:FileSourceDeclaration):Fields{
  const root=realpathSync(folder), file=realpathSync(join(root,source.contract)),rel=relative(root,file)
  if(rel==='..'||isAbsolute(rel)||rel.startsWith('..'+sep))throw new SourceError('contract',{key:'engines:custom.contractInstalled'})
  return JSON.parse(readFileSync(file,'utf8')) as Fields
}

/** Read and write back with no change; CoOperate compares the bytes itself. `perturb` plants a
 *  mistake in the connector's output, which this comparison must catch. */
export async function customRoundTrip(folder:string,source:FileSourceDeclaration,path:string,contract?:Fields,perturb?:(encoded:Buffer)=>Buffer) {
  contract??=installedContract(folder,source)
  const old=readOnce(path).bytes
  await reader(folder,source.connector!,contract,old)
  const next=await encoded(folder,source.connector!,contract,[],new Date().toISOString().slice(0,10),old)
  if(!old.equals(perturb?perturb(next):next)) throw new SourceError('connector-untested',{key:'engines:custom.roundTrip'})
  return true
}

/** `tamper` (the sabotage run only) replaces the connector's output before CoOperate checks it. */
export function customConnector(folder:string,source:FileSourceDeclaration,path:string,contract:Fields,tamper?:(output:Buffer,original:Buffer)=>Promise<Buffer>):ActionSource{
  const module=source.connector!
  const snapshot=(rows:Row[])=>Object.fromEntries(rows.map(row=>[String(row.id),JSON.stringify(row.fields)]))
  const read=()=>reader(folder,module,contract,readOnce(path).bytes)
  return {
    spec:()=>({kind:source.kind,target:path,file:basename(path),identifier:typeof contract.identifier==='string'?contract.identifier:undefined}),
    read:async()=>(await read()).rows,check:async()=>(await read()).problems,
    snapshot:async()=>snapshot((await read()).rows),
    async prepare(steps,options){
      if(source.access==='read')throw new SourceError('read-only',{key:'engines:custom.readOnly',params:{title:source.title}})
      const orig=readOnce(path), before=await reader(folder,module,contract,orig.bytes)
      const honest=await encoded(folder,module,contract,steps,options.today,orig.bytes)
      const bytes=tamper?await tamper(honest,orig.bytes):honest
      const tmp=tempBeside(path)
      try{
        writeFileSync(tmp,bytes,{flag:'wx',mode:0o600})
        const view=await reader(folder,module,contract,readOnce(tmp).bytes)
        // The host derives intended IDs from the plan, independently of the file hook.
        const ids=steps.map(s=>{
          const id=s.id??(typeof contract.identifier==='string'?s.fields?.[contract.identifier]:undefined)
          if(typeof id!=='string'&&typeof id!=='number')throw new SourceError('invalid-plan',{key:'engines:custom.nameRecord'})
          return String(id)
        })
        const prior=new Set(before.problems.map(p=>JSON.stringify(p)))
        const broken=view.problems.filter(p=>!prior.has(JSON.stringify(p)))
        if(broken.length)throw new SourceError('contract',{key:'engines:custom.breaksContract'},broken)
        await options.verify(snapshot(view.rows),ids,{rows:view.rows})
        const swap=swapper(path,tmp,orig.fp,bytes)
        return {discard:swap.discard,commit(observer){return {...swap.commit(observer),changed:ids}}}
      }catch(e){discardSourceCopy(tmp);throw e}
    },
  }
}
