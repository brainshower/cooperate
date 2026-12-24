import {randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {fingerprintOf,readOnce,SourceError,sourceText,target} from '../sources/fileSafety'
import {ABSENT,childState,prepareChildUndo} from '../sources/folderUndo'
import {withSourceHolds} from '../sources/hold'
import {installedRules} from '../sources/engines/rules'
import {openSideFiles,initializeSideFile} from '../sources/sideFiles'
import {SourceChange,announceSwap,type SourceActionWorkspace} from '../sources/snapshots'
import {restoreTrash,returnToTrash} from '../sources/engines/markdownFolder/trash'
import {newExampleScratch} from './exampleScratch'
import {type WorkspaceActionOptions,ownRecordSources,workspaceAction} from './workspaceAction'
import {ActionError,notRestoredText,putBackText,type ActionSuccess} from './runner'
import {writeServersLast} from './serverWrites'

type Image=Map<string,Buffer>
function image(path:string,folder:boolean):Image {
  if(!folder)return new Map([['',readOnce(path).bytes]])
  return new Map(readdirSync(path,{withFileTypes:true}).filter(f=>f.isFile() && !f.name.startsWith('.')).map(f=>[f.name,readFileSync(join(path,f.name))]))
}
function copyImage(path:string,snapshot:Image,folder:boolean){
  mkdirSync(folder?path:dirname(path),{recursive:true})
  for(const [name,bytes] of snapshot)writeFileSync(name?join(path,name):path,bytes)
}
function identical(a:Image,b:Image){return a.size===b.size&&[...a].every(([key,bytes])=>b.get(key)?.equals(bytes))}

export async function workspaceBatch(options:WorkspaceActionOptions):Promise<ActionSuccess>{
  const {schema,name,inputs,codeFolder}=options, base=options.workspace
  if(!inputs?.length)throw new ActionError('invalid-input',{key:'sources:batch.needsLine'})
  const action=schema.actions?.[name]
  if(!action)throw new ActionError('not-found',{key:'sources:batch.noSuchAction',params:{name}})
  // Binding creation is identical to normal dispatch; all kinds of one item use one directory.
  const own=ownRecordSources(schema,base),bindings={...base.bindings}
  for(const [id,engine] of Object.entries(own))bindings[id]={entryId:'records_'+base.itemId,path:engine.spec().target!,tested:true,folder:true,access:options.readOnly?'read':'read-write'}
  for(const [id,decl] of Object.entries(schema.sources??{}))if(decl.kind==='markdown-folder'&&bindings[id])bindings[id]={...bindings[id],folder:true}
  const sideFiles=openSideFiles(codeFolder,schema,{...base,bindings})
  const physical=sideFiles.workspace
  const uses=sideFiles.uses(action.uses)
  const local=uses.filter(id=>physical.bindings[id])
  const dependencies=new Set([...local,...Object.values(action.inputs??{}).flatMap(input=>input.in?[input.in]:[])])
  const declarations=Object.entries(schema.sources??{})
  if (installedRules(codeFolder,Object.keys(bindings)) || declarations.some(([,d])=>d.kind!=='mcp' && d.connector)) {
    for (const id of Object.keys(bindings)) dependencies.add(id)
  }
  return withSourceHolds(local.map(id=>physical.bindings[id].path),async()=>{
    const work=newExampleScratch(),item=join(work,'item')
    const scratch:SourceActionWorkspace={...base,withItemLock:undefined,sourceWritten:undefined,scratchTrash:join(work,'trash'),workspaceRoot:work,itemFolder:item,bindings:{}}
    mkdirSync(item,{recursive:true});mkdirSync(scratch.scratchTrash!,{mode:0o700})
    const staged=new Map<string,{id:string;path:string;copy:string;folder:boolean;before:Image}>()
    const remote:Array<{source:string;tool:string;args:Record<string,unknown>}>=[]
    scratch.mcpSources=Object.fromEntries(Object.entries(base.mcpSources??{}).map(([source,api])=>[source,{read:api.read,status:api.status,write:async(tool:string,args:Record<string,unknown>)=>{remote.push({source,tool,args})}}]))
    try {
      for(const id of Object.keys(bindings).filter(id=>dependencies.has(id))){
        const binding=bindings[id],path=target(binding.path),folder=!!binding.folder
        let data=staged.get(path)
        if(!data){
          const copy=own[id]?join(item,'records'):join(work,'sources',id,basename(path))
          data={id,path,folder,copy,before:image(path,folder)};staged.set(path,data)
          copyImage(copy,data.before,folder)
        }
        if(local.includes(id) && !local.includes(data.id))data.id=id
        scratch.bindings[id]={...binding,path:data.copy}
        initializeSideFile(work,base.itemId,schema,codeFolder,id,{root:base.workspaceRoot,itemId:base.itemId})
      }
      const side=openSideFiles(codeFolder,schema,scratch)
      for(const id of local.filter(id=>id.startsWith('$side:'))){
        const path=physical.bindings[id].path
        staged.set(path,{id,path,copy:side.workspace.bindings[id].path,folder:false,before:image(path,false)})
      }
      const rows:unknown[]=[],changed=new Set<string>()
      let failure:{line:number;code:string;message:string}|undefined
      for(const [index,input] of inputs.entries()){
        try{
          if(!input||typeof input!=='object'||Array.isArray(input))throw new ActionError('invalid-input',{key:'sources:batch.inputNotObject'})
          const reply=await workspaceAction({...options,workspace:scratch,positionWorkspace:options.positionWorkspace??base,inputs:undefined,input:input as Record<string,unknown>,dryRun:false})
          rows.push(reply.result);reply.changed.forEach(id=>changed.add(id))
        }catch(error){const e=error as SourceError;failure={line:index+1,code:e.code??'unexpected',message:e.message};break}
      }
      const lines=rows.map((_,index)=>index+1)
      if(options.dryRun){
        if(failure)throw new ActionError(failure.code,{key:'sources:batch.lineFailed',params:{line:failure.line,message:failure.message}},{linesPlanned:lines,linesWritten:[],failedLine:failure.line})
        return {ok:true,action:name,changed:[],result:{results:rows,linesWritten:[],linesPlanned:lines}}
      }
      // Every action and its rules have checked the copies; verify the complete live inputs
      // before publishing the first physical file and check each landed image again.
      const changes=new SourceChange(physical),revert:Array<{source:string;putBack:()=>void}>=[]
      let change:string|undefined
      try {
        for(const data of staged.values())if(!identical(data.before,image(data.path,data.folder)))throw new SourceError('changed-since',{key:'sources:batch.changedWhileChecking'})
        for(const data of staged.values()){
          const after=image(data.copy,data.folder)
          for(const key of new Set([...data.before.keys(),...after.keys()])){
            const old=data.before.get(key),next=after.get(key)
            if(old&&next?.equals(old))continue
            if(!local.includes(data.id))throw new SourceError('check-failed',{key:'sources:batch.undeclaredSource'})
            if(!revert.length)await changes.probe()
            const path=key?join(data.path,key):data.path, current=childState(path)
            if(current.fp!==(old?fingerprintOf(old):ABSENT))throw new SourceError('changed-since',{key:'sources:batch.sourceEdited'})
            const fp=next?fingerprintOf(next):null
            const trash=!next&&schema.sources?.[data.id]?.kind==='markdown-folder'?randomUUID():undefined
            if(key)changes.beforeChild(data.id)(path,old?{bytes:old,fp:current.fp}:null,fp,trash)
            else changes.beforeSwap(data.id)(path,{bytes:old!,fp:current.fp},fp!)
            if(trash){returnToTrash(trash,path,current.fp);revert.push({source:data.id,putBack:()=>restoreTrash(trash,path,current.fp)})}
            else {
              const prepared=prepareChildUndo(path,current,next??null)
              try{revert.push({source:data.id,putBack:prepared.commit().restore})}finally{prepared.discard()}
            }
            announceSwap(physical,physical.bindings[data.id]?.entryId)
            if(childState(path).fp!==(fp??ABSENT))throw new SourceError('check-failed',{key:'sources:batch.writtenDiffers'})
          }
        }
        if(revert.length){change=await changes.finish();changes.prune()}
      }catch(error){
        // Every swapped file is put back, even when one can't be; that one is named (REQ-027).
        const putBack=new Set<string>(),notPutBack=new Set<string>()
        for(const entry of revert.reverse()){try{entry.putBack();putBack.add(entry.source);announceSwap(physical,physical.bindings[entry.source]?.entryId)}catch{notPutBack.add(entry.source)}}
        for(const source of notPutBack)putBack.delete(source)
        if(!notPutBack.size)changes.discard()
        if(!revert.length)throw error
        const e=error as SourceError
        const err=e instanceof ActionError?e:new ActionError(e?.code??'unexpected',e?.message??String(error),e?.details as ActionError['details'])
        err.details={...(err.details??{}),putBack:[...putBack],notPutBack:[...notPutBack]}
        if(notPutBack.size)err.message+=' '+notRestoredText([...notPutBack])
        else err.message+=' '+putBackText()
        throw err
      }
      const serverChanges=await writeServersLast(physical,remote,change,[...changed],lines,action.errors)
      if(failure)throw new ActionError(failure.code,{key:'sources:batch.lineFailed',params:{line:failure.line,message:failure.message}},{change,changed:[...changed],linesWritten:lines,failedLine:failure.line})
      return {ok:true,action:name,changed:[...changed],...(change&&{change}),
        ...(serverChanges.length && {change:change??'server_'+randomBytes(8).toString('hex'),serverChanges,undoable:!!change,message:sourceText({key:'sources:server.notUndoable'})}),
        result:{results:rows,linesWritten:lines,...(serverChanges.length&&{serverChanges})}}
    }finally{if(existsSync(work))rmSync(work,{recursive:true,force:true})}
  },{waitMs:options.waitMs,waiting:options.waiting})
}
