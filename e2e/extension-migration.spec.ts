// Phase 22, REQ-056. Upgrade the three editable predecessor packages using the shipped generator.
// Test Plan: extension-sources §4.13.1 (T-E-026/027).
// Synthetic legacy item folders exist before the replacements install. Each test uses its own workspace.
import { E2E_TIMEOUT_150000_MS, E2E_TIMEOUT_15000_MS, E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect } from '@playwright/test'
import { EXTENSION_DATA_DIR } from '../src/shared/extensionData'
import { test } from './fixtures/extensionSources'
import { cateJson, cateRun, extensionPanels, frame, inPanel, installFromTerminal, newPanel, pressInPanel, toolResult, type ExtensionFixture } from './fixtures/extensions'
import { focusPanel, startPiPanel } from './fixtures/faux-pi'
import { migratedPackages, migrations, migrationSamples } from './fixtures/migrationPackages'
import { trialModel } from './fixtures/skillTrialModel'

type Legacy = {id:string;name:string;kind:string;original:string;next:string;item:string;folder:string}
function dataFiles(folder:string):Record<string,string>{
  const result:Record<string,string>={}
  function read(path:string){
    for(const entry of readdirSync(path,{withFileTypes:true})){
      const child=join(path,entry.name)
      if(entry.isDirectory())read(child)
      else result[relative(folder,child)]=readFileSync(child).toString('base64')
    }
  }
  for(const group of ['records','files'])if(existsSync(join(folder,group)))read(join(folder,group))
  return result
}
async function seed(f:ExtensionFixture){
  const root=join(f.home,'migration-inputs')
  mkdirSync(root)
  const folders=await migratedPackages(root)
  return folders.map((row,index)=>{
    const folder=join(f.workspace,EXTENSION_DATA_DIR,row.id,'Historical '+row.name),item='itm_abc00'+index
    cpSync(join(row.original,'sample'),folder,{recursive:true})
    writeFileSync(join(folder,'item.yaml'),JSON.stringify({id:item,name:'Historical '+row.name,description:'Synthetic legacy item',extension:row.id,kind:row.kind,formatVersion:1,created:'2026-01-01T00:00:00Z',archivedAt:null,controllers:[],settings:{}}))
    return {...row,folder,item}
  })
}
async function install(f:ExtensionFixture, rows:Legacy[]){
  for(const row of rows)await installFromTerminal(f,row.next)
  for(const row of rows)await expect.poll(async()=>(await cateRun(f,f.terminal,'data','show',row.item)).code,{timeout:E2E_TIMEOUT_15000_MS,message:'Discover existing '+row.name+' item'}).toBe(0)
}
async function open(f:ExtensionFixture,row:Legacy){
  const existing=await extensionPanels(f.page)
  const result=await cateRun(f,f.terminal,'extension','open',row.item)
  expect(result.code,result.output).toBe(0)
  const panel=await newPanel(f.page,existing)
  const where=()=>f.page.evaluate(id=>window.__cateE2E!.panelLocation(id)?.kind,panel)
  const pick=f.page.getByTestId('canvas-placement-instructions')
  await expect.poll(async()=>await where()==='canvas'||await pick.isVisible()).toBe(true)
  if(await where()!=='canvas')await f.page.keyboard.press('1')
  await focusPanel(f,panel)
  await expect(frame(f.page,panel).getByTestId('extension-webview')).toHaveCount(1)
  return panel
}
// The guest can be between documents while the extension refreshes.
const text = (f: ExtensionFixture, panel: string) => inPanel<string>(f.app, f.page, panel, 'document.body.innerText').catch(() => '')

async function installedAgentTools(f:ExtensionFixture){
  const chat=await startPiPanel(f,{x:200,y:100},'List your tool names.')
  const reply=chat.surface.getByTestId('message-role-assistant').filter({hasText:'TOOLS ['})
  await expect(reply).toContainText(' END',{timeout:E2E_TIMEOUT_30000_MS})
  const match=(await reply.innerText()).match(/TOOLS (\[[\s\S]*?\]) END/)
  if(!match)throw Error('The model did not report its tools.')
  return JSON.parse(match[1]) as string[]
}

async function migrationModel(f:ExtensionFixture,item?:string) {
  return trialModel(f,'add-note',{text:'Who owns onboarding?',color:'gold'},request=>{
    const users=JSON.stringify(request.messages.filter(m=>m.role==='user'))
    if(users.includes('List your tool names.'))return {text:'TOOLS '+JSON.stringify((request.tools??[]).map(t=>t.function.name).sort())+' END'}
    if(item && users.includes('Please add Agent migration note.')){
      if(request.messages.some(m=>m.role==='tool'))return {text:'Saved the new note.'}
      return {tool:'extension_call',args:{extension:'sticky-board',item,action:'add-note',input:{text:'Agent migration note'}}}
    }
  })
}

let model: Awaited<ReturnType<typeof migrationModel>> | undefined

test.afterEach(async () => {
  await model?.close()
  model = undefined
})

test('T-E-026 all three migrated packages offer help and Refresh, keep the agent tool list fixed and leave previous record and deck bytes intact', {
  annotation: [
    { type: 'requirement', description: 'REQ-056: When the three legacy extensions migrate, the app shall retain the existing record and deck bytes.' },
    { type: 'requirement', description: 'REQ-056: When the three legacy extensions migrate, the app shall list an action for each extension in CLI help.' },
    { type: 'requirement', description: 'REQ-056: When a migrated extension opens, the extension panel shall display Refresh.' },
    { type: 'requirement', description: 'REQ-056: When the three legacy extensions migrate, the app shall preserve the agent tool list.' },
  ],
}, async({sourceApp:f})=>{
  test.setTimeout(E2E_TIMEOUT_150000_MS)
  const rows=await seed(f),before=rows.map(row=>dataFiles(row.folder))
  // These are existing user records. Start the verification session with them already on disk.
  await f.relaunch()
  model = await migrationModel(f)
  const previousTools=await installedAgentTools(f)
  await install(f,rows)
  const panels:string[]=[]
  for(const [index,row] of rows.entries()){
    const help=await cateRun(f,f.terminal,row.id,'--help')
    expect(help.code,help.output).toBe(0)
    expect(help.output).toContain(migrations[index].action)
    const panel=await open(f,row)
    await expect.poll(()=>text(f,panel)).toContain('Refresh')
    panels.push(panel)
    expect(dataFiles(row.folder)).toStrictEqual(before[index])
  }
  const sticky=rows[0]
  const noteNames=()=>readdirSync(join(sticky.folder,'records')).filter(name=>/^note_[a-zA-Z0-9-]+\.md$/.test(name)).sort()
  const originalNotes=noteNames()
  await pressInPanel(f, panels[0], '[data-testid="new-note"]')
  await expect.poll(noteNames).toHaveLength(originalNotes.length+1)
  await expect(frame(f.page,panels[0]).getByTestId('source-change-notice')).toHaveCount(0)
  await frame(f.page,panels[0]).getByTestId('extension-source-undo').click()
  await expect.poll(noteNames).toStrictEqual(originalNotes)
  expect(dataFiles(sticky.folder)).toStrictEqual(before[0])
  await pressInPanel(f, panels[0], '[data-testid="lock-board"]')
  await expect.poll(()=>text(f,panels[0])).not.toContain('New note')
  expect(await text(f,panels[0])).toContain('Refresh')
  const tools=await installedAgentTools(f)
  expect(tools).toContain('extension_call')
  expect(tools).toStrictEqual(previousTools)
})

test('T-E-027 migrated Sticky Board accepts CLI and agent notes with separate undo, and Deck Presenter re-reads an edited presentation', {
  annotation: [
    { type: 'requirement', description: 'REQ-056: When the terminal and the agent add notes to the migrated Sticky Board, the app shall display both notes.' },
    { type: 'requirement', description: 'REQ-056: When the terminal or agent undoes its note addition, the migrated Sticky Board shall remove only that note.' },
    { type: 'requirement', description: 'REQ-056: When the user refreshes an open migrated deck after an outside edit, the app shall display the updated presentation.' },
  ],
}, async({sourceApp:f})=>{
  test.setTimeout(E2E_TIMEOUT_150000_MS)
  const rows=await seed(f),sticky=rows[0],deck=rows[2]
  model = await migrationModel(f, sticky.item)
  await install(f,[sticky,deck])
  const initial=dataFiles(sticky.folder)
  const first=await cateJson<{change:string}>(f,f.terminal,'sticky-board','add-note','--item',sticky.item,'--text','Terminal migration note')
  const contents=()=>readdirSync(join(sticky.folder,'records')).map(file=>readFileSync(join(sticky.folder,'records',file),'utf8'))
  expect(contents().some(s=>s.includes('Terminal migration note'))).toBe(true)
  const chat=await startPiPanel(f,{x:200,y:100},'Please add Agent migration note.')
  await expect.poll(()=>toolResult(f.page,chat.chatId,'extension_call')).toMatchObject({ok:true})
  const second=(await toolResult(f.page,chat.chatId,'extension_call'))!
  expect(contents().some(s=>s.includes('Agent migration note'))).toBe(true)
  expect(second.change).not.toBe(first.change)
  expect((await cateRun(f,f.terminal,'sticky-board','undo',second.change,'--item',sticky.item)).code).toBe(0)
  expect(contents().some(s=>s.includes('Terminal migration note'))).toBe(true)
  expect(contents().some(s=>s.includes('Agent migration note'))).toBe(false)
  expect((await cateRun(f,f.terminal,'sticky-board','undo',first.change,'--item',sticky.item)).code).toBe(0)
  expect(dataFiles(sticky.folder)).toStrictEqual(initial)
  const panel=await open(f,deck)
  await expect.poll(()=>text(f,panel)).toContain('Quarterly review')
  expect(await text(f,panel)).not.toContain('Risks')
  const file=join(deck.folder,'files','deck_123abc','review.pptx')
  cpSync(join(migrationSamples,'samples/deck-presenter/review-edited.pptx'),file)
  const refresh=await cateRun(f,f.terminal,'deck-presenter','refresh','--item',deck.item,'--json')
  expect(refresh.code,refresh.output).toBe(0)
  await expect.poll(()=>text(f,panel)).toContain('Risks')
  expect(readFileSync(file)).toStrictEqual(readFileSync(join(migrationSamples,'samples/deck-presenter/review-edited.pptx')))
})
