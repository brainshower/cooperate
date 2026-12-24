// Editable predecessors for the three documented migrations. Only synthetic records and POC decks enter these folders.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)

export const migrations = [
  {id:'sticky-board',kind:'board',action:'add-note',name:'Sticky Board'},
  {id:'mermaid-viewer',kind:'diagram',action:'show-chart',name:'Mermaid Viewer'},
  {id:'deck-presenter',kind:'show',action:'present-deck',name:'Deck Presenter'},
] as const
export const migrationSamples = resolve(__dirname, 'migration-samples')
const index='<!doctype html><div id="root"></div><script type="module" src="./main.jsx"></script>'
const button='import {Button} from "@/components/ui/button";'
const react='import React from "react";import {createRoot} from "react-dom/client";'
export async function migratedPackages(root:string) {
  const originals=join(root,'predecessors'), editions=join(root,'editions')
  mkdirSync(originals,{recursive:true});mkdirSync(editions,{recursive:true})
  return Promise.all(migrations.map(async ({id,kind,name})=>{
    const original=join(originals,id),next=join(editions,id),sample=join(original,'sample')
    mkdirSync(join(sample,'records'),{recursive:true})
    function file(path:string,text:string){writeFileSync(join(original,path),text)}
    const sticky=JSON.parse(readFileSync(join(migrationSamples,'extensions/sticky-board/extension.json'),'utf8'))
    const recordKinds=id==='sticky-board'?sticky.data.recordKinds:id==='mermaid-viewer'
      ? {chart:{label:'chart',plural:'charts',fields:{selected:{meaning:'Selected elements',type:'list',of:'text'}},body:{meaning:'Mermaid diagram',type:'text',required:true}}}
      : {deck:{label:'deck',plural:'decks',fields:{title:{type:'text',meaning:'Slide deck title'},pptx:{type:'file',meaning:'The original presentation'}}}}
    file('manifest.json',JSON.stringify({id,name,version:1,icon:'squares-four',whenToUse:'Open the sample '+name+'.',guide:'GUIDE.md',panels:[{id:kind,label:name}],cateApi:id==='deck-presenter'?['workspace.read','files.drop']:[],data:{formatVersion:1,newItemsIn:'workspace',sample:'sample',itemKinds:{[kind]:{label:kind,plural:kind+'s',actions:['new','open','rename','archive','delete'],records:Object.keys(recordKinds)}},recordKinds}}))
    file('index.html',index);file('GUIDE.md','Use the '+name+' to review the sample.\n')
    file('sample/item.yaml',`kind: ${kind}\nname: Sample ${name}\n`)
    if(id==='sticky-board'){
      cpSync(join(migrationSamples,'samples/sticky-board/records'),join(sample,'records'),{recursive:true})
      file('data.js','export async function data(command,args){return window.cooperate.data[command](args)}')
      file('Board.jsx',react+button+'import {data} from "./data.js";export default function Board(){const [locked,setLocked]=React.useState(false);const loadAll=()=>{},addNote=()=>data("add",{set:{color:"yellow",x:16,y:16}});return <div><Button data-lock-board data-testid="lock-board" onClick={()=>setLocked(true)}>Lock board</Button>{!locked && (\n          <Button onClick={() => addNote()} aria-label="New note" data-testid="new-note">New note</Button>\n        )}</div>}')
      file('main.jsx',react+'import Board from "./Board.jsx";createRoot(document.getElementById("root")).render(<Board/>);window.cooperate.panel.ready()')
    } else if(id==='mermaid-viewer'){
      file('sample/records/chart_5d21a7.md','---\nkind: chart\nid: chart_5d21a7\nselected: []\n---\nflowchart LR\nA --> B\n')
      file('main.jsx',react+button+'const cate=window.cooperate;async function data(cmd,args){\n  const r = await cate.data[cmd](args)\n return r}\nfunction Panel(){return <article>Mermaid diagram</article>}createRoot(document.getElementById("root")).render(<Panel />);cate.panel.ready()')
    } else {
      file('sample/records/deck_123abc.md','---\nkind: deck\nid: deck_123abc\ntitle: Sample presentation\npptx: review.pptx\n---\n')
      const held=join(sample,'files','deck_123abc')
      mkdirSync(held,{recursive:true});cpSync(join(migrationSamples,'samples/deck-presenter/review.pptx'),join(held,'review.pptx'))
      for(const lib of ['pptx.js','zip.js'])cpSync(join(migrationSamples,'extensions/deck-presenter/lib',lib),join(original,lib))
      file('engine.js',`export function createPresenter(surface,deck){surface.textContent=deck.slides.flatMap(s=>s.items.flatMap(i=>(i.paras??[]).map(p=>p.runs.map(r=>r[0]).join('')))).join(' ');return {slide:0,destroy(){surface.textContent=''}}}`)
      file('data.js','export async function loadSettings(){return {}};export async function saveSettings(){}')
      file('main.jsx',react+'createRoot(document.getElementById("root")).render(<article>Original deck</article>);window.cooperate.panel.ready()')
    }
    await run(process.execPath,[resolve('scripts/extension-upgrades/prepare.mjs'),original,next])
    return {id,name,kind,original,next}
  }))
}
