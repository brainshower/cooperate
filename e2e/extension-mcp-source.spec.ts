// Phase 22 REQ-054 and REQ-055, Extension Sources.
// Test Plan: extension-sources §§4.5.3 and 4.12.
// A real HTTP MCP endpoint owns the list. Its OAuth server accepts only the test user's tokens.
import { expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, newSuppliers } from './fixtures/extensionSources'
import { englishT } from '../src/shared/i18n'
import { captureMcpSignIn } from './fixtures/mcp-servers'
import { cateRun, inPanel, installFromTerminal, parseJson, parseRefusal, pressInPanel, type ExtensionFixture } from './fixtures/extensions'
import { completeFakeSignIn, startFakeOAuthMcp } from '../src/main/externalTools/testServers/oauth'

async function connected(f: ExtensionFixture, mixed: boolean, rejectRemoteWrite = mixed) {
  const names = ['Fern']
  const tools = ['list_names','add_name'].map(name => ({name,inputSchema:{type:'object' as const, properties:{resourceUri:{type:'string'},name:{type:'string'}}}, annotations:{readOnlyHint:name==='list_names'}}))
  const mcp = await startFakeOAuthMcp({mcp:{tools, resources:[{uri:'list://members',name:'Members'}], async onCall(_, call) {
    if (call.arguments?.resourceUri !== 'list://members') throw Error('No such list.')
    if (call.name === 'add_name') {
      if (rejectRemoteWrite) return {isError:true,content:[{type:'text',text:'The list is full.'}]}
      names.push(String(call.arguments?.name))
    }
    return {content:[{type:'text',text:JSON.stringify(names)}],structuredContent:{names}}
  }}})
  try {
    const urls = await captureMcpSignIn(f.app)
    await f.page.evaluate(async url => { await window.electronAPI.externalTools.save({id:'members',name:'Directory server',kind:'web',url,enabled:true,signIn:'browser',actions:{}}) }, mcp.url)
    const signing = f.page.evaluate(() => window.electronAPI.externalTools.signIn('members'))
    await expect.poll(async () => (await urls()).length).toBe(1)
    await completeFakeSignIn((await urls())[0])
    await signing
    const folder = join(f.home,'directory-extension')
    mkdirSync(folder)
    writeFileSync(join(folder,'manifest.json'),JSON.stringify({id:'source-crm',name:'CRM',whenToUse:'Keep a directory',panels:[{id:'directory',label:'Directory'}],
      ...(mixed && {data:{itemKinds:{item:{actions:['new','open'],records:['note']}},recordKinds:{note:{label:'Note',fields:{}}}}}),
      sources:{members:{kind:'mcp',title:'Member list',meaning:'Names in the directory',access:'read-write',tools:{read:['list_names'],write:['add_name']}}},
      actions:{
        list:{title:'List names',description:'List the members',uses:['members'],access:'read',returns:{type:'records',of:'members',meaning:'The members'}},
        add:{title:'Add name',description:'Add Ada to the directory',uses:mixed?['note','members']:['members'],access:'write',returns:{type:'record',of:'members',meaning:'The added member'},
          examples:[{meaning:'Add Ada',input:{},then:[{value:{name:'Ada'}}]}]}
      }}))
    writeFileSync(join(folder,'actions.mjs'), `export default {
      async list(_, {members}) {return {result:(await members.call('list_names',{})).structuredContent.names}},
      add(){return {plan:{${mixed?"note:[{op:'add',id:'note_123abc',kind:'note',body:'Membership requested',fields:{}}],":''}members:[{op:'call',tool:'add_name',args:{name:'Ada'}}]},result:{name:'Ada'}}}
    }`)
    writeFileSync(join(folder,'index.html'),'<!doctype html><title>Member list</title><button id="refresh">Refresh</button><button id="add">Add Ada</button><output></output><script src="panel.js"></script>')
    writeFileSync(join(folder,'panel.js'),`const out=document.querySelector('output')
      async function load(){const r=await cooperate.actions.call('list');out.textContent=r.ok?r.result.join(', '):r.message}
      document.querySelector('#refresh').onclick=async()=>{await cooperate.actions.refresh();await load()}
      document.querySelector('#add').onclick=async()=>{const r=await cooperate.actions.call('add');out.textContent=JSON.stringify(r)}
      cooperate.panel.ready();load()`)
    await installFromTerminal(f,folder)
    const {panel,frame}=await newSuppliers(f)
    await frame.getByRole('radio',{name:'Directory server'}).check()
    await frame.getByRole('radio',{name:'Members',exact:true}).check()
    await frame.getByRole('radio',{name:'Read and change'}).check()
    await frame.getByRole('button',{name:'Connect',exact:true}).click()
    const text = () => inPanel<string>(f.app,f.page,panel,"document.querySelector('output')?.textContent").catch(()=> '')
    await expect.poll(text).toBe('Fern')
    return {mcp,panel,frame,names,text}
  } catch (error) { await mcp.close(); throw error }
}

test('T-E-024 refresh reads current server rows, remote-only writes have no Undo and revoked access clears the panel',async({sourceApp:f})=>{
  const {mcp,panel,frame,names,text}=await connected(f,false)
  try {
    names.push('Juniper')
    await pressInPanel(f,panel,'#refresh')
    await expect.poll(text).toBe('Fern, Juniper')
    await pressInPanel(f,panel,'#add')
    await expect.poll(text).toContain('"undoable":false')
    expect(names).toEqual(['Fern','Juniper','Ada'])
    await expect(frame.locator('[data-source-undo-notice]')).toHaveCount(0)
    const {change}=JSON.parse(await text()) as {change:string}
    const reply=await cateRun(f,f.terminal,'source-crm','undo',change,'--item','Suppliers','--json')
    expect(parseRefusal(reply.output)).toHaveProperty('code','not-undoable')
    mcp.revoke()
    await pressInPanel(f,panel,'#refresh')
    await expect(frame.getByRole('button',{name:'Sign in again'})).toBeVisible()
    await expect(frame.locator('webview')).toHaveCount(0)
  } finally { await mcp.close() }
})

test('T-E-025 a failed server write reports committed local records and Undo restores them',async({sourceApp:f})=>{
  const {mcp,panel,frame,names,text}=await connected(f,true)
  try {
    await pressInPanel(f,panel,'#add')
    await expect.poll(text).toContain('note_123abc')
    expect(names).toEqual(['Fern'])
    const item = await inPanel<string>(f.app,f.page,panel,"cooperate.panel.context().then(ctx=>ctx.item.id)")
    const list=async()=>parseJson<{records:{id:string}[]}>((await cateRun(f,f.terminal,'data','records',item,'--json')).output)
    await expect.poll(async()=>(await list()).records.map(r=>r.id)).toContain('note_123abc')
    await frame.getByRole('button',{name:'Undo',exact:true}).click()
    await expect.poll(async()=>(await list()).records).toEqual([])
  } finally { await mcp.close() }
})

test('T-E-028 mixed Undo removes the local record and identifies the change retained by the server', async ({sourceApp:f}) => {
  const {mcp,panel,frame,names}=await connected(f,true,false)
  try {
    await pressInPanel(f,panel,'#add')
    await expect.poll(()=>names.slice()).toEqual(['Fern','Ada'])
    const item=await inPanel<string>(f.app,f.page,panel,"cooperate.panel.context().then(ctx=>ctx.item.id)")
    const records=async()=>parseJson<{records:{id:string}[]}>((await cateRun(f,f.terminal,'data','records',item,'--json')).output).records.map(r=>r.id)
    await expect.poll(records).toEqual(['note_123abc'])
    await frame.getByRole('button',{name:'Undo',exact:true}).click()
    await expect(frame.locator('[data-source-undo-notice]')).toHaveText(englishT('sources:undo.serverChangesRemain'))
    await expect.poll(records).toEqual([])
    expect(names).toEqual(['Fern','Ada'])
  } finally { await mcp.close() }
})
