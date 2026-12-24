import {checkPositions, rememberPositions, requirePositions, type PositionReport} from '../sources/reportedPositions'
import {workspaceBatch} from './actionBatch'
import {randomBytes} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { installedRules, withRuleChecks } from '../sources/engines/rules'
import { SourceError, sourceText } from '../sources/fileSafety'
import { openSideFiles } from '../sources/sideFiles'
import { sourceIssue } from '../sources/sourceHealth'
import { waitForDownload } from '../sources/cloudPlaceholder'
import { formulaResults } from '../sources/engines/spreadsheet/formulaResults'
import { recordsConnector } from '../extensionData/recordsConnector'
import {desktopTrashOperations} from '../sources/engines/markdownFolder/trash'
import {customConnector,fileHookKind} from '../sources/engines/customConnector'
import { installedDocument } from '../sources/engines/document/installedDocument'
import { openFileSource } from '../sources/formats'
import { withSourceHolds } from '../sources/hold'
import { forDisplay } from '../sources/parsedSources'
import { warmParsedSources } from '../sources/parseWorker'
import { writeLease, writesInWorker, type WriteLease } from '../sources/writeWorker'
import { sourceWrite } from '../sources/writesAtQuit'
import { executeActionModule } from './actionModule'
import { ActionError, runAction, type ActionOutput,type ActionSource,type ActionSuccess,type RunnableExtension } from './runner'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import { checkInputValues, type FileSourceDeclaration, type ActionDeclaration } from '../../shared/actionSchema'
import { type SourceActionWorkspace } from '../sources/snapshots'
import { writeServersLast } from './serverWrites'
import { installedFilePath } from '../extensions/installedFile'
import { contractOnSheet } from '../sources/lookAlikeSheets'

type Binding = SourceActionWorkspace['bindings'][string]
export interface WorkspaceActionOptions {
  schema: ExtensionDeclaration
  codeFolder: string
  workspace: SourceActionWorkspace
  name: string
  inputs?: unknown[]
  input: Record<string,unknown>
  positionWorkspace?: SourceActionWorkspace
  dryRun?: boolean
  describe?: boolean
  readOnly: boolean
  waitMs?: number
  waiting?: (file: string) => void
  ctx?: {today:string;now:string}
}

function unavailable(name:string, action:Pick<ActionDeclaration,'access'|'uses'>,schema:ExtensionDeclaration,workspace:SourceActionWorkspace,readOnly:boolean) {
  if (action.access === 'write' && readOnly) return new ActionError('read-only', { key: 'sources:item.readOnly' })
  for (const source of action.uses) {
    const binding = workspace.bindings[source]
    const declaration=schema.sources?.[source]
    if (declaration?.kind === 'mcp') {
      const server=workspace.mcpSources?.[source]
      if (!server) return new ActionError('unreachable',{ key: 'sources:server.notConnected', params: { title: declaration.title } })
      // Refresh re-reads whatever it can; a server tool that can't run fails its own read instead.
      const issue=name==='refresh' ? undefined : server.status?.(action.access)
      if (issue) return new ActionError(issue.code,issue.message)
      continue
    }
    const title=declaration?.title ?? source
    if (!binding || !existsSync(binding.path)) {
      if (declaration?.starts === 'new-file' && !workspace.missingNames?.[source]) return new ActionError('no-file',{ key: 'sources:item.notCreated', params: { file: binding ? basename(binding.path) : title } })
      const extension = schema.name ?? schema.id
      return new ActionError('source-missing',{ key: 'sources:item.cantFind', params: { extension, file: binding ? basename(binding.path) : workspace.missingNames?.[source] ?? title } })
    }
    if (action.access === 'write') {
      if (binding.access === 'read' || declaration?.access === 'read' || extname(binding.path).toLowerCase() === '.ods') return new ActionError('read-only', { key: 'sources:item.connectedReadOnly', params: { title } })
      if (!binding.tested) return new ActionError('connector-untested', { key: 'sources:item.untested', params: { title } })
    }
  }
}

/** The source's contract, on the sheet this item uses when the user switched to a look-alike one (REQ-031.9). */
function contractText(codeFolder:string,declaration:FileSourceDeclaration,binding?:Pick<Binding,'sheet'>) {
  const contract = installedFilePath(codeFolder, declaration.contract)
  if (!contract) throw new ActionError('contract', { key: 'sources:item.contractOutside' })
  const text = readFileSync(contract, 'utf8')
  return declaration.kind === 'document' ? text : contractOnSheet(text, binding)
}

export async function openInstalledFile(codeFolder:string,declaration:FileSourceDeclaration,binding:Binding,scratchTrash?:string):Promise<ActionSource> {
  if(declaration.connector && await fileHookKind(codeFolder,declaration.connector)==='custom') return customConnector(codeFolder,declaration,binding.path,JSON.parse(contractText(codeFolder,declaration,binding)))
  if(declaration.kind==='document') return installedDocument(codeFolder,declaration.contract,binding.path)
  return openFileSource(binding.path, declaration, JSON.parse(contractText(codeFolder, declaration, binding)),codeFolder,scratchTrash ? desktopTrashOperations(()=>({files:scratchTrash})) : undefined) as unknown as ActionSource
}

export function ownRecordSources(schema:ExtensionDeclaration,workspace:SourceActionWorkspace) {
  const kinds=schema.data?.recordKinds ?? {}
  const names=workspace.itemKind && schema.data?.itemKinds ? (schema.data.itemKinds[workspace.itemKind]?.records ?? []) : Object.keys(kinds)
  if(!names.length) return {}
  const path=join(workspace.itemFolder,'records')
  mkdirSync(path,{recursive:true})
  const records=recordsConnector(workspace.itemFolder,kinds,{actor:workspace.by})
  return Object.fromEntries(names.map(id=>[id,{...records,read:()=>records.read({kind:id})}])) as unknown as Record<string,ActionSource>
}

/** A source that's only a cloud placeholder is downloaded before anything reads or writes it. */
async function downloaded(workspace:SourceActionWorkspace, ids:readonly string[]) {
  const paths=new Set(ids.flatMap(id=>{const binding=workspace.bindings[id];return binding && !binding.folder && existsSync(binding.path)?[binding.path]:[]}))
  for(const path of paths) await waitForDownload(path)
}

export function workspaceAction(options:WorkspaceActionOptions):Promise<ActionSuccess> {
  const {schema,workspace,name}=options
  const names=Object.keys(schema.data?.recordKinds ?? {})
  const needLock=names.length>0 && (name==='undo'||name==='refresh'||schema.actions?.[name]?.uses.some(s=>names.includes(s)))
  const run=()=>options.inputs?workspaceBatch(options):writing(options)
  const go=()=>needLock && workspace.withItemLock ? workspace.withItemLock(run) : run()
  // A quit waits for a write under way and starts none (writesAtQuit.ts).
  const writes=!options.describe && !options.dryRun && (name==='undo' || schema.actions?.[name]?.access==='write')
  return writes ? sourceWrite(go) : go()
}
/** A write action writes its xlsx, CSV and Markdown-folder sources in a worker of its own
 *  (writeWorker.ts), so the safe-write steps never hold up the windows. */
async function writing(options:WorkspaceActionOptions):Promise<ActionSuccess> {
  const {schema,name,describe}=options
  const lease=!describe && name!=='refresh' && name!=='undo' && schema.actions?.[name]?.access==='write' ? writeLease() : undefined
  try { return await dispatch(options,lease) } finally { lease?.release() }
}
async function dispatch({schema, codeFolder, workspace, positionWorkspace, name, input, dryRun, describe, readOnly, waitMs, waiting, ctx}:WorkspaceActionOptions, lease?:WriteLease):Promise<ActionSuccess> {
  const records=ownRecordSources(schema,workspace)
  const bindings={...workspace.bindings}
  for(const [id,engine] of Object.entries(records)) bindings[id]={entryId:'records_'+workspace.itemId,path:engine.spec().target!,folder:true,tested:true,access:readOnly?'read':'read-write'}
  for(const [id,decl] of Object.entries(schema.sources??{})) if(decl.kind==='markdown-folder' && bindings[id]) bindings[id]={...bindings[id],folder:true}
  workspace={...workspace,bindings}
  const side = openSideFiles(codeFolder,schema,workspace)
  workspace = side.workspace
  const actions = schema.actions ?? {}
  if (describe) {
    const result = Object.fromEntries(await Promise.all(Object.entries(actions).map(async ([id, action]) => {
      let issue: {code:string;message:string} | undefined = unavailable(id, action, schema, workspace, readOnly)
      for (const source of action.uses) {
        if (issue) break
        const declaration = schema.sources?.[source]
        if (declaration && declaration.kind !== 'mcp') {
          try {
            issue = await forDisplay(() => sourceIssue(workspace.bindings[source].path, declaration, contractText(codeFolder, declaration, workspace.bindings[source]), action.access === 'write', codeFolder))
          } catch (error) {
            const cause = error as SourceError
            issue = {code:cause.code ?? 'contract', message:cause.message}
          }
        }
      }
      return [id, { ...action, available: !issue, ...(issue && { code: issue.code, reason: issue.message }) }]
    })))
    return { ok: true, action: 'describe', result, changed: [] }
  }
  const action = name === 'refresh' ? {access: 'read' as const, uses: [...Object.keys(schema.sources ?? {}),...Object.keys(records)]} : actions[name]
  const ext:RunnableExtension = {isolated: true, schema: {...schema, actions}, code: Object.create(null)}
  if (name === 'undo') {
    if (readOnly) throw new ActionError('read-only', { key: 'sources:item.readOnly' })
    if(typeof input.change==='string' && /^server_[a-f0-9]{16}$/.test(input.change)) throw new ActionError('not-undoable',{ key: 'sources:server.notUndoableChange' })
    await downloaded(workspace,Object.keys(workspace.bindings))
    const reply=await runAction(ext,name,input,{}, {workspace,waitMs,waiting})
    return {...reply,changed:side.publicChanges(reply.changed)}
  }
  if (!action || !Object.hasOwn(actions, name) && name !== 'refresh') throw new ActionError('not-found', { key: 'sources:item.noAction', params: { extension: schema.id, name } })
  // Report usage errors before consulting files, connector tests or write permissions.
  const inputProblems: string[] = []
  if (name !== 'refresh') checkInputValues(actions[name]?.inputs ?? {}, input, (path, message) => inputProblems.push(path + ': ' + message))
  if (inputProblems.length) throw new ActionError('invalid-input', inputProblems.join('; '))
  const issue = unavailable(name, action, schema, workspace, readOnly)
  if (issue) throw issue
  await downloaded(workspace, action.uses)
  const declared = [...Object.keys(schema.sources ?? {}),...Object.keys(records)]
  const serverIds=action.uses.filter(id=>schema.sources?.[id]?.kind==='mcp')
  const localUses=action.uses.filter(id=>!serverIds.includes(id))
  const remote:Array<{source:string;tool:string;args:Record<string,unknown>}>=[]
  const readTool=async(source:string,tool:string,args:Record<string,unknown>)=>{
    const decl=schema.sources?.[source], server=workspace.mcpSources?.[source]
    if(!serverIds.includes(source)||decl?.kind!=='mcp') throw new ActionError('invalid-input',{ key: 'sources:server.notUsed', params: { source } })
    if(!decl.tools.read.includes(tool)) throw new ActionError('invalid-input',{ key: 'sources:server.toolNotDeclared', params: { title: decl.title, tool } })
    if(!args||typeof args!=='object'||Array.isArray(args)) throw new ActionError('invalid-input',{ key: 'sources:server.argumentsNotObject', params: { tool } })
    if(!server)throw new ActionError('unreachable',{ key: 'sources:server.unreachable', params: { title: decl.title } })
    return server.read(tool,args)
  }
  const hasRules=installedRules(codeFolder,declared)||declared.some(id=>{const d=schema.sources?.[id];return d&&d.kind!=='mcp'&&d.connector})
  const inputSources=Object.values('inputs' in action ? (action.inputs??{}) : {}).flatMap(d=>d.in?[d.in]:[])
  const readIds=hasRules ? declared.filter(id=>workspace.bindings[id]) : [...new Set([...action.uses,...inputSources])]
  const raw:Record<string,ActionSource>={}
  const hooks:Record<string,string>={}
  for(const source of readIds){
    if(records[source]){raw[source]=records[source];continue}
    const declaration=schema.sources?.[source]
    if(!declaration || declaration.kind==='mcp')continue
    const path=workspace.bindings[source].path
    raw[source]=lease && localUses.includes(source) && writesInWorker(declaration,path)
      ? await lease.open({path,source:declaration,contract:JSON.parse(contractText(codeFolder,declaration,workspace.bindings[source])),scratchTrash:workspace.scratchTrash},{rows:!!hasRules}) as unknown as ActionSource
      : await openInstalledFile(codeFolder,declaration,workspace.bindings[source],workspace.scratchTrash)
    if(declaration.connector && await fileHookKind(codeFolder,declaration.connector)==='rules')hooks[source]=declaration.connector
  }
  const rules=installedRules(codeFolder,declared,hooks)
  // These wrappers preserve each native engine's snapshot and commit methods.
  const all = (rules ? withRuleChecks(raw as Parameters<typeof withRuleChecks>[0],rules) : raw) as unknown as Record<string,ActionSource>
  const connectors:Record<string,ActionSource> = Object.fromEntries([...new Set([...localUses,...inputSources])].map(source => [source, all[source]]))
  const checkScope = positionWorkspace ?? workspace
  const declarations = new Map<string,string>()
  for (const source of localUses) {
    const declaration = schema.sources?.[source]
    if (declaration && declaration.kind !== 'mcp' && declaration.kind !== 'document')
      declarations.set(source,contractText(codeFolder,declaration,workspace.bindings[source]))
  }
  const checks = new Map<string,PositionReport|undefined>()
  async function problemsOf(source:string, connector:ActionSource) {
    if (!declarations.has(source)) return connector.check()
    const found = await checkPositions(workspace.bindings[source].path,()=>connector.check())
    checks.set(source,found.report)
    return found.problems
  }
  function publish(source:string) {
    if (declarations.has(source) && !positionWorkspace)
      rememberPositions(checkScope,schema.id,source,declarations.get(source)!,checks.get(source))
  }
  // What a refresh reads is only shown: an unchanged file needn't be read again (parsedSources.ts).
  if (name === 'refresh') {
    return forDisplay(() => withSourceHolds(localUses.map(source => workspace.bindings[source].path), async () => {
      // Parsed in the worker first, so reading them here holds nothing up (parseJobs.ts).
      await warmParsedSources(localUses.flatMap(source => {
        const declaration = schema.sources?.[source]
        return declaration && declaration.kind !== 'mcp' && declaration.kind !== 'document' && workspace.bindings[source]
          ? [{ path: workspace.bindings[source].path, source: declaration, contract: JSON.parse(declarations.get(source) ?? contractText(codeFolder, declaration, workspace.bindings[source])) }] : []
      }))
      const entries = await Promise.all(Object.entries(connectors).map(async ([source, c]) => {
        const rows=await c.read()
        const binding = workspace.bindings[source]
        const formulas = extname(binding.path).toLowerCase() === '.xlsx'
          ? {formulaResults: await formulaResults(binding.path, binding.lastAppFingerprint)} : {}
        const problems = await problemsOf(source,c)
        publish(source)
        return [source,{...formulas,rows:side.join(source,rows),problems:[...problems,...side.problems(source,rows)]}]
      }))
      const serverEntries=await Promise.all(serverIds.map(async source=>{
        const d=schema.sources![source]
        if(d.kind!=='mcp') throw new ActionError('invalid-input',{ key: 'sources:server.invalidSource' })
        try{return [source,{rows:await readTool(source,d.tools.read[0],{}),problems:[]}]}
        catch(error){if(action.uses.length===1)throw error;const e=error as SourceError;return [source,{rows:[],problems:[],reason:{code:e.code??'unreachable',message:e.message}}]}
      }))
      return {ok: true, action: name, result: Object.fromEntries([...entries,...serverEntries]), changed: []}
    }, {waitMs,waiting}))
  }
  ext.schema.actions = {...actions,[name]:{...actions[name],uses:side.uses(localUses)}}
  ext.code[name] = async (input, readers, ctx) => {
    const entries = await Promise.all([...new Set([...localUses,...inputSources])].map(async source => {
      const c=readers[source]
      const rows=await c.read()
      const data:Record<string,unknown> = { read:side.join(source,rows),check:[...await problemsOf(source,c),...side.problems(source,rows)] }
      if (records[source]) data.recordKinds=Object.fromEntries(await Promise.all(Object.entries(records).map(async([k,engine])=>[k,await engine.read()])))
      if (c.find) data.canFind=true
      if (c.document) data.document = await c.document()
      if (c.values) data.values = await c.values()
      if (c.allowed) data.allowed = await c.allowed()
      return [source, data]
    }))
    let output:ActionOutput
    const checked = new Set<string>()
    try {
      output = await executeActionModule(codeFolder,{name,input,ctx,servers:serverIds,sources:Object.fromEntries(entries)},undefined,async(source,tool,args)=>{
        if(localUses.includes(source)&&tool==='find'&&readers[source]?.find) return readers[source].find!(args.value)
        return readTool(source,tool,args)
      }, sources=>{for(const source of sources) checked.add(source)}) as ActionOutput
    } catch (error) {
      if (error instanceof SourceError) throw new ActionError(error.code,error.message,error.details)
      throw error
    }
    for(const source of checked) publish(source)
    for(const [source,steps] of Object.entries(output?.plan ?? {})) {
      const contract = declarations.get(source)
      if (!contract || !Array.isArray(steps)) continue
      const positions = steps.filter(step=>step?.row!=null).map(step=>step.row)
      if (positions.length) requirePositions(checkScope,schema.id,source,contract,workspace.bindings[source].path,
        positions,checked.has(source)?checks.get(source):undefined)
    }
    remote.length=0
    for (const [kind, steps] of Object.entries(output?.plan ?? {})) {
      if (records[kind] && Array.isArray(steps) && steps.some(step => step?.kind !== undefined && step.kind !== kind)) throw new ActionError('invalid-plan', { key: 'sources:item.otherRecordKind', params: { kind } })
    }
    if(output?.plan && typeof output.plan==='object'){
      for(const source of serverIds){
        if(!Object.hasOwn(output.plan,source))continue
        const d=schema.sources![source]
        const steps=output.plan[source] as unknown as {op:string;tool:string;args:Record<string,unknown>}[]
        if(!Array.isArray(steps))throw new ActionError('invalid-plan',{ key: 'sources:server.planNotList' })
        for(const step of steps){
          if(action.access!=='write'||d.kind!=='mcp'||d.access!=='read-write')throw new ActionError('read-only',{ key: 'sources:server.readOnly' })
          if(step?.op!=='call'||!d.tools.write?.includes(step.tool)||!step.args||typeof step.args!=='object'||Array.isArray(step.args))throw new ActionError('invalid-plan',{ key: 'sources:server.writeNotDeclared' })
          remote.push({source,tool:step.tool,args:step.args})
        }
        delete output.plan[source]
      }
    }
    return side.split(output,localUses)
  }
  const reply=await runAction(ext,name,input,side.connectors(connectors),{workspace,dryRun,waitMs,waiting,ctx,
    ...(serverIds.length && !dryRun ? {afterLocalCommit:async written=>{
      const changed=side.publicChanges(written.changed)
      const done=await writeServersLast(workspace,remote,written.change,changed,undefined,schema.actions?.[name]?.errors)
      if(!done.length)return written
      return {...written,change:written.change??'server_'+randomBytes(8).toString('hex'),undoable:!!written.change,
        serverChanges:done,message:sourceText({ key: 'sources:server.notUndoable' }),changed:[...changed,...done]}
    }}:{})})
  if (dryRun && reply.plan) {
    const plan: Record<string, unknown[]> = side.publicPlan(reply.plan)
    for (const {source, tool, args} of remote) (plan[source] ??= []).push({op:'call',tool,args})
    reply.plan = plan as ActionOutput['plan']
  }
  return {...reply,changed:side.publicChanges(reply.changed)}
}
