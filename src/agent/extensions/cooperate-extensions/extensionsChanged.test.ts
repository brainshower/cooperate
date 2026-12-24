import { afterEach, expect, vi, test } from 'vitest'
import register from './index'
import { cliText } from '../../../shared/i18n/cliText'
import { englishT } from '../../../shared/i18n'
import { ExtensionChangeNotes } from '../../../main/extensions/extensionChangeNotes'

function agent(entries: any[] = []){
  const tools=new Map<string,any>(),hooks=new Map<string,any>()
  register({appendEntry:(customType:string,data:unknown)=>entries.push({type:'custom',customType,data}),registerTool:(tool:any)=>tools.set(tool.name,tool),getActiveTools:()=>[...tools.keys()],on:(name:string,hook:any)=>hooks.set(name,hook)} as never)
  return {tools,turn:()=>hooks.get('before_agent_start')({systemPrompt:'Stable instructions'},{sessionManager:{getEntries:()=>entries}})}
}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
const row=(id:string)=>({id,name:id,version:1,whenToUse:'Keep notes. More detail.'})
type Row={id:string;name:string;version:number;whenToUse:string}
/** The host's list, with its real change notes: every change to `list()` is published as the host does. */
function serve(list:()=>unknown[],notes=new ExtensionChangeNotes()){
  vi.stubEnv('COOPERATE_API','http://127.0.0.1:1');vi.stubEnv('COOPERATE_TOKEN','test')
  let seen:Row[]=[]
  const fetcher=vi.fn(async(_url,opts)=>{
    const {method,args}=JSON.parse(opts.body)
    if (method!=='cate.extension.list') return new Response(JSON.stringify({result:{ok:false,code:'not-found',message:'This extension is not installed.'}}))
    const rows=list() as Row[]
    for (const id of new Set([...seen,...rows].map(row=>row.id))) notes.publish(id,()=>rows,(actor,text)=>notes.deliver(actor,text))
    seen=rows
    return new Response(JSON.stringify({result:{extensions:rows,...notes.read('chat',rows,args.changeCursor,args.known)}}))
  })
  vi.stubGlobal('fetch',fetcher)
  return fetcher
}

test('T-U-109 no per-extension tools: ten extensions give the same tools as none; an install mid-chat sends the note and leaves tools and system prompt unchanged',async()=>{
  let rows:unknown[]=[]
  serve(()=>rows)
  const none=[...agent().tools.keys()]
  rows=Array.from({length:10},(_,i)=>row('notes-'+i))
  const chat=agent(),names=[...chat.tools.keys()]
  expect(names).toStrictEqual(none)
  const first=await chat.turn()
  expect(first.message.content).toContain('notes-9  Keep notes.')
  expect(first.message.content).not.toContain('More detail.')
  expect(first.systemPrompt).not.toContain('notes-9')
  expect((await chat.turn()).message).toBeUndefined()
  rows=[...rows,row('crm')]
  const installed=await chat.turn()
  expect(installed.message.content).toBe(cliText('agentExtensions.changed',{changes:'crm was installed.'}))
  rows=rows.map(r=>(r as {id:string}).id==='crm'?{...(r as object),version:2}:r)
  const updated=await chat.turn()
  expect(updated.message.content).toBe(cliText('agentExtensions.changed',{changes:'crm was updated.'}))
  expect(updated.systemPrompt).toBe(first.systemPrompt)
  expect([...chat.tools.keys()]).toStrictEqual(names)
})

test('T-U-110 a removed extension: the note says so, a later extension_call to it fails not-found, and no tool is named after it',async()=>{
  let rows:unknown[]=[row('crm')]
  serve(()=>rows)
  const chat=agent(),names=[...chat.tools.keys()]
  const first=await chat.turn()
  rows=[]
  const removed=await chat.turn()
  expect(removed.message.content).toBe(cliText('agentExtensions.changed',{changes:'crm was removed.'}))
  expect(removed.systemPrompt).toBe(first.systemPrompt)
  expect([...chat.tools.keys()]).toStrictEqual(names)
  expect(chat.tools.has('crm')).toBe(false)
  await expect(chat.tools.get('extension_call').execute('id',{extension:'crm',action:'list',input:{}},undefined)).rejects.toThrow('not-found')
})

test('T-U-103 returns extension and single-action help through the same describe tool',async()=>{
  vi.stubEnv('COOPERATE_API','http://127.0.0.1:1');vi.stubEnv('COOPERATE_TOKEN','test')
  const extension={id:'crm',name:'CRM',actions:[{id:'record-call'}],skills:[]}
  const action={extension:'crm',id:'record-call',inputs:[{name:'name',type:'text'}]}
  vi.stubGlobal('fetch',vi.fn(async(_url,opts)=>{
    const body=JSON.parse(opts.body)
    expect(body.method).toBe('cate.extension.describe')
    return new Response(JSON.stringify({result:body.args.action ? action : {help:extension}}))
  }))
  const describe=agent().tools.get('extension_describe')
  expect((await describe.execute('1',{extension:'crm'})).details).toStrictEqual(extension)
  expect((await describe.execute('2',{extension:'crm',action:'record-call'})).details).toStrictEqual(action)
})

test('T-U-109 acknowledges a delivered remove and reinstall even if the visible index is identical',async()=>{
  vi.stubEnv('COOPERATE_API','http://127.0.0.1:1');vi.stubEnv('COOPERATE_TOKEN','test')
  const extensions=[{id:'crm',name:'CRM',version:1,whenToUse:'Keep contacts.'}]
  let changed=false
  vi.stubGlobal('fetch',vi.fn(async(_url,opts)=>{
    const {args}=JSON.parse(opts.body)
    expect(args.forChatIndex).toBe(true)
    const pending=changed && args.changeCursor!=='both'
    return new Response(JSON.stringify({result:{extensions,changes:pending?['CRM was removed.','CRM was installed.']:[],changeCursor:pending?'both':undefined}}))
  }))
  const chat=agent()
  await chat.turn()
  changed=true
  const next=await chat.turn()
  expect(next.message.content).toContain('CRM was removed. CRM was installed.')
  expect(next.message.details.changeCursor).toBe('both')
  expect((await chat.turn()).message).toBeUndefined()
})

test('keeps an empty index out of the human turn and announces a later install after resuming', async () => {
  vi.stubEnv('COOPERATE_API','http://127.0.0.1:1')
  vi.stubEnv('COOPERATE_TOKEN','test')
  const entries: any[] = []
  const installed = {id:'crm', name:'CRM', version:1, whenToUse:'Track contacts.'}
  const fetchIndex = vi.fn()
    .mockResolvedValueOnce(Response.json({result:{extensions:[], changeCursor:'empty'}}))
    .mockResolvedValueOnce(Response.json({result:{extensions:[installed], changes:['CRM was installed.'], changeCursor:'added'}}))
  vi.stubGlobal('fetch',fetchIndex)
  expect((await agent(entries).turn()).message).toBeUndefined()
  const resumed = await agent(entries).turn()
  expect(JSON.parse(fetchIndex.mock.calls[1][1].body).args.changeCursor).toBe('empty')
  expect(resumed.message.content).toContain('CRM was installed.')
})

test('T-U-109 the host words every note: a chat resumed after a restart sends the index it saved and hears each change once',async()=>{
  const entries:any[]=[]
  let rows:unknown[]=[{id:'notes',name:'Notes',version:1,whenToUse:'Keep notes.'}]
  serve(()=>rows)
  const first=await agent(entries).turn()
  entries.push({type:'custom_message',customType:'extension-index',details:first.message.details})
  rows=[{id:'crm',name:'CRM',version:1,whenToUse:'Keep contacts.'}]
  // The app restarted: a host with no record of the chat, and the chat's own process started again.
  const fetcher=serve(()=>rows)
  const resumed=agent(entries)
  const next=await resumed.turn()
  expect(JSON.parse(fetcher.mock.calls[0][1].body).args.known).toStrictEqual([{id:'notes',name:'Notes',version:1,whenToUse:'Keep notes.'}])
  expect(next.message.content).toBe(cliText('agentExtensions.changed',{changes:englishT('extensions:changeNotes.installed',{name:'CRM'})+' '+englishT('extensions:changeNotes.removed',{name:'Notes'})}))
  expect((await resumed.turn()).message).toBeUndefined()
  expect(JSON.parse(fetcher.mock.calls[1][1].body).args).not.toHaveProperty('known')
})
