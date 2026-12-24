import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { CateAgentModelRef } from '../../shared/types'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import type { ExtensionSkill } from '../../shared/extensionSkills'
import { checkInputValues } from '../../shared/actionSchema'
import { BRAND } from '../../shared/brand'
import { englishT } from '../../shared/i18n'
import { sourceFileExtensions } from '../../shared/sourceFileExtensions'
import { workspaceAction } from '../actions/workspaceAction'
import { hostCodingDir, prepareCodingDir } from '../../agent/main/codingDir'
import { mirrorModelsToWorkspace } from '../../agent/main/customModels'
import { PiRpcClient } from '../../agent/main/piRpcClient'
import { getSetting } from '../settingsFile'
import { runtimes } from '../runtime/runtimeManager'
import { withFileAccess } from '../runtime/withFileAccess'
import type { SourceActionWorkspace } from '../sources/snapshots'
import { appTempFolder } from '../../shared/appTempFolder'

type Inputs = Record<string,unknown>
type Call = {action:string;input:Inputs}
export type TrialResult = {skill:string; request:string; calls:Call[]; sample:string}
export interface TrialSession {
  (request:string, skill:ExtensionSkill, text:string, call:(action:string,input:Inputs)=>Promise<unknown>):Promise<string>
}

/** The judge sees actual tool calls from independent conversations. The only execution callback is a preview. */
export async function checkSkillTrials(schema:ExtensionDeclaration, folder:string, session:TrialSession, dryRun:(action:string,input:Inputs)=>Promise<unknown>) {
  const results:TrialResult[]=[]
  for (const skill of schema.skills ?? []) {
    const content=await readFile(path.join(folder,skill.folder,'SKILL.md'),'utf8')
    for (const trial of skill.trials) {
      const calls:Call[]=[]
      const problems:string[]=[]
      const sample=await session(trial.request,skill,content,async (action,input)=>{
        calls.push({action,input})
        const declaration = schema.actions?.[action]
        if (!declaration) problems.push(englishT('extensions:skillTrials.unknownAction', { action }))
        else if (!input || typeof input !== 'object' || Array.isArray(input)) problems.push(englishT('extensions:skillTrials.inputObject', { action }))
        else checkInputValues(declaration.inputs ?? {},input,(field,message)=>problems.push(`${action}.${field}: ${message}`))
        if (problems.length) return {ok:false,code:'invalid-input',message:problems.join(' ')}
        try {
          return await dryRun(action,input)
        } catch(error) {
          const message=error instanceof Error ? error.message : String(error)
          problems.push(message)
          return {ok:false,code:'check-failed',message}
        }
      })
      const actual = calls.map(call => call.action)
      const expected = new Set(trial.expect)
      const missed = trial.expect.filter(action => !actual.includes(action))
      const unexpected = actual.filter(action => !expected.has(action) && schema.actions?.[action]?.access === 'write')
      if (missed.length || unexpected.length) problems.push(englishT('extensions:skillTrials.expected', { expected: trial.expect.join(', '), actual: actual.join(', ') || englishT('extensions:skillTrials.calledNothing') }))
      if (problems.length) throw new Error(englishT('extensions:skillTrials.failed', { skill: skill.name, request: trial.request, problems: problems.join(' '), reply: sample.slice(0, 500) }))
      results.push({skill:skill.name,request:trial.request,calls,sample})
    }
  }
  return results
}

const trialEndpointEnv = BRAND.pinned.envPrefix + 'TRIAL_ENDPOINT'
const trialTokenEnv = BRAND.pinned.envPrefix + 'TRIAL_TOKEN'

const trialAddon = `export default function(pi) {
  pi.registerTool({name:'extension_call',label:'Preview extension action',description:'Call an action in the trial extension. The host forces a dry run.',
    parameters:{type:'object',properties:{action:{type:'string'},input:{type:'object',additionalProperties:true}},required:['action','input']},
    async execute(_id,args) {
      const res=await fetch(process.env[${JSON.stringify(trialEndpointEnv)}],{method:'POST',headers:{Authorization:'Bearer '+process.env[${JSON.stringify(trialTokenEnv)}],'Content-Type':'application/json'},body:JSON.stringify(args)})
      const value=await res.json()
      if (!value.ok) throw Error(value.message)
      return {content:[{type:'text',text:JSON.stringify(value)}],details:value}
    }})
}`

/** Each request gets a new Pi process with only the trial action tool; credentials still use the app's broker. */
async function trialChat(workspaceId:string,cwd:string,root:string,request:string,prompt:string,call:(action:string,input:Inputs)=>Promise<unknown>, buildingModel?:CateAgentModelRef|null) {
  const token=randomBytes(24).toString('hex')
  const server=createServer(async(req,res)=>{
    res.setHeader('content-type','application/json')
    if (req.method!=='POST' || req.headers.authorization!=='Bearer '+token) {res.writeHead(403);res.end('{}');return}
    try {
      let bytes=''
      for await (const chunk of req) {bytes+=chunk; if (bytes.length>1_000_000) throw Error(englishT('extensions:skillTrials.inputTooLarge'))}
      const {action,input}=JSON.parse(bytes)
      res.end(JSON.stringify(await call(action,input)))
    } catch(error) {res.writeHead(400);res.end(JSON.stringify({ok:false,message:String(error)}))}
  })
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const address=server.address()
  if (!address || typeof address==='string') throw Error(englishT('extensions:skillTrials.couldNotStart'))
  const model=buildingModel ?? getSetting('agentDefaultModel')
  const runtime=withFileAccess(runtimes.resolve('local'),{scopeId:workspaceId})
  const client=new PiRpcClient(runtime,{cwd:root,provider:model?.provider,model:model?.model,
    env:{PI_CODING_AGENT_DIR:hostCodingDir('local',cwd),[trialEndpointEnv]:`http://127.0.0.1:${address.port}`,[trialTokenEnv]:token},
    args:['--no-session','--no-builtin-tools','--tools','extension_call','--no-extensions','--no-skills','--no-prompt-templates','--no-context-files','--extension',path.join(root,'trial.mjs'),'--system-prompt',prompt]})
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let totalTimer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe=()=>{},offExit=()=>{}
  try {
    await prepareCodingDir(runtime,cwd)
    await mirrorModelsToWorkspace(runtime,cwd)
    const answer=new Promise<string>((resolve,reject)=>{
      const markProgress = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => reject(Error(englishT('extensions:skillTrials.stoppedResponding'))), 3 * 60_000)
      }
      markProgress()
      totalTimer = setTimeout(() => reject(Error(englishT('extensions:skillTrials.exceededLimit'))), 15 * 60_000)
      offExit=client.onExit(()=>reject(Error(englishT('extensions:skillTrials.exited'))))
      unsubscribe=client.onEvent(raw=>{
        const event=raw as {type?:string;messages?:Array<{role:string;content:Array<{type:string;text?:string}>}>}
        if (event.type === 'message_update' || event.type === 'message_end' || event.type === 'tool_execution_start' || event.type === 'tool_execution_end') markProgress()
        if(event.type==='agent_end'){
          const msg=event.messages?.filter(m=>m.role==='assistant').at(-1)
          resolve((msg?.content ?? []).filter(c=>c.type==='text').map(c=>c.text).join('\n'))
        }
      })
    })
    void answer.catch(()=>{})
    await client.start()
    await client.prompt(request)
    return await answer
  } finally {
    clearTimeout(idleTimer)
    clearTimeout(totalTimer)
    unsubscribe();offExit()
    await client.stop()
    server.closeAllConnections()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
}

export async function skillTrialFixture(testDir:string, id:string, source:NonNullable<ExtensionDeclaration['sources']>[string]) {
  const entries = await readdir(testDir,{withFileTypes:true}).catch(()=>[])
  const suffixes = sourceFileExtensions(source.kind,'formats' in source ? source.formats ?? [] : [])
  const matches = entries.filter(entry=>source.kind === 'markdown-folder' ? entry.isDirectory() :
    entry.isFile() && suffixes.includes(path.extname(entry.name).slice(1).toLowerCase()))
  const named = matches.find(entry=>entry.name === id || path.parse(entry.name).name === id)
  const chosen = named ?? (matches.length === 1 ? matches[0] : undefined)
  return chosen && path.join(testDir,chosen.name)
}

/** `trial` replaces the trial chat and the server sources, as tests do; by default each request
 *  goes to a fresh Pi chat and an MCP source reads from a connected server (trialMcpSources). */
export async function runInstalledSkillTrials(schema:ExtensionDeclaration,folder:string,cwd:string,workspaceId:string,buildingModel?:CateAgentModelRef|null,
  trial:{session?:TrialSession;mcpSources?:SourceActionWorkspace['mcpSources']}={}) {
  const root=await mkdtemp(path.join(appTempFolder(),'extension-trials-'))
  try {
    const itemFolder=path.join(root,'item')
    const sample=schema.data.sample && path.join(folder,schema.data.sample)
    if (sample) await cp(sample,itemFolder,{recursive:true})
    else await mkdir(itemFolder)
    await writeFile(path.join(root,'trial.mjs'),trialAddon)
    const bindings:SourceActionWorkspace['bindings']={}
    for (const [id,source] of Object.entries(schema.sources ?? {})) {
      if (source.kind==='mcp') continue
      const file=await skillTrialFixture(path.join(folder,'test-files'),id,source)
      if (!file) continue
      const dest=path.join(root,`source-${id}`,path.basename(file))
      await mkdir(path.dirname(dest),{recursive:true})
      await cp(file,dest,{recursive:true})
      bindings[id]={entryId:id,path:dest,access:source.access,tested:true}
    }
    const servers=Object.values(schema.sources ?? {}).some(source=>source.kind==='mcp')
    const mcpSources=trial.mcpSources ?? (servers ? await (await import('../externalTools/workspaceMcpSources')).trialMcpSources(workspaceId,cwd,schema.sources ?? {}) : undefined)
    const session:TrialSession=trial.session ?? ((request,_skill,text,call)=>trialChat(workspaceId,cwd,root,request,`You are trying one extension skill. Use extension_call for actions. All changes are previews.\nExtension: ${schema.id}\nActions: ${JSON.stringify(schema.actions)}\nSkill:\n${text}`,call,buildingModel))
    return await checkSkillTrials(schema,folder,session,(name,input)=>workspaceAction({schema,codeFolder:folder,workspace:{workspaceRoot:root,itemFolder,itemId:'trial',bindings,by:{kind:'user'},...(mcpSources && {mcpSources})},name,input,dryRun:true,describe:false,readOnly:false}))
  } finally {await rm(root,{recursive:true,force:true})}
}
