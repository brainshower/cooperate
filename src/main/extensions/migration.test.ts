// Test Plan: extension-sources §4.13.1
import {mkdtempSync, readFileSync, rmSync, existsSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import { afterEach, expect, test } from 'vitest'
import {migratedPackages} from '../../../e2e/fixtures/migrationPackages'
import {checkItemExamples} from '../actions/itemExamples'
import {checkManifest} from '../../shared/extensionDeclaration'
import register from '../../agent/extensions/cooperate-extensions'

const roots:string[]=[]
afterEach(()=>{while(roots.length)rmSync(roots.pop()!,{recursive:true,force:true})})
async function generated(){
  const root=mkdtempSync(join(tmpdir(),'migration-test-'));roots.push(root)
  return migratedPackages(root)
}
test('T-U-142 refuses a guide in each migrated manifest and binds actions through the fixed agent tools',async()=>{
  const tools:string[]=[]
  register({on:()=>{},registerTool:({name}:{name:string})=>tools.push(name)} as never)
  expect(tools).toContain('extension_call')
  expect(tools).toContain('extension_describe')
  for(const {next,id} of await generated()){
    const manifest=JSON.parse(readFileSync(join(next,'manifest.json'),'utf8'))
    const probe={fileExists:(p:string)=>existsSync(join(next,p))&&statSync(join(next,p)).isFile(),dirExists:(p:string)=>existsSync(join(next,p))&&statSync(join(next,p)).isDirectory(),readText:(p:string)=>readFileSync(join(next,p),'utf8')}
    const {declaration,problems}=checkManifest(manifest,probe)
    expect(problems).toStrictEqual([])
    const bindings=id==='deck-presenter'?{presentation:{entryId:'sample',path:join(next,'test-files/review.pptx'),access:'read' as const}}:{}
    await checkItemExamples(declaration!,next,bindings as Parameters<typeof checkItemExamples>[2])
    expect(checkManifest({...manifest,guide:'GUIDE.md'},probe).problems).toStrictEqual(expect.arrayContaining([expect.objectContaining({path:'guide'})]))
    expect(tools).not.toContain(id.replaceAll('-','_'))
    expect(tools.filter(name=>Object.keys(manifest.actions).some(action=>name===action.replaceAll('-','_') || name===id.replaceAll('-','_')+'_'+action.replaceAll('-','_')))).toStrictEqual([])
  }
})
test('T-U-143 narrows Deck Presenter to a read-only presentation and moves Sticky Board guidance into actions and its notes skill',async()=>{
  const all=await generated()
  const read=(id:string)=>{const folder=all.find(p=>p.id===id)!.next;return {folder,m:JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'))}}
  const {m:deck}=read('deck-presenter')
  expect(deck.cateApi).not.toContain('workspace.read')
  expect(deck.sources.presentation).toMatchObject({kind:'document',access:'read',formats:['pptx'],standIn:{record:'deck',file:'pptx',original:'source'}})
  expect(deck.actions['present-deck']).toMatchObject({uses:['presentation'],access:'read'})
  const {m,folder}=read('sticky-board')
  expect(m.guide).toBeUndefined()
  expect(existsSync(join(folder,'GUIDE.md'))).toBe(false)
  expect(m.actions['add-note'].inputs.text.meaning).toBeTruthy()
  expect(m.actions['move-note'].examples.length).toBeGreaterThan(0)
  expect(m.skills).toStrictEqual(expect.arrayContaining([expect.objectContaining({folder:'skills/writing-notes',for:['add-note','edit-note']})]))
  expect(readFileSync(join(folder,m.skills[0].folder,'SKILL.md'),'utf8')).toContain('Notes on the same theme share a colour')
})
