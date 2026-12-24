// Source writes across the panel, scripted agent, CLI and JSONL batches — Phase 22, Extension Sources (REQ-026, REQ-039, REQ-044).
// Test Plan: extension-sources §§4.4.3, 4.7.7 and 4.9.4 (T-E-010/017/020).
// Three callers share an Excel file. The installed fixture's import deliberately takes time
// in its isolated action worker, allowing the real panel and terminal to queue behind it.
import { existsSync,readFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { expect } from '@playwright/test'
import { test } from './fixtures/extensionSources'
import { cate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { cateRun, chatMessages, EXTENSION_AGENT, pressInPanel, script, toolResult } from './fixtures/extensions'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { connectWriteCrm, installWriteCrm, namesIn, writeContacts } from './fixtures/sourceWrites'

test('T-E-010 simultaneous scripted agent, panel and CLI actions preserve all rows and report the CLI wait on stderr',async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx'), errfile=path.join(f.workspace,'source-wait.txt')
  await writeContacts(file,[['Original']])
  await installWriteCrm(f)
  const {panel,text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toContain('Original')
  await installFauxResponder(f,EXTENSION_AGENT)
  const chat=await startPiPanel(f,{x:180,y:100},script([{name:'extension_call',args:{extension:'source-crm',action:'add-contact',item:'Suppliers',input:{name:'Long-running import'}}}]))
  await expect.poll(async ()=>(await chatMessages(f.page,chat.chatId)).some(m=>m.type==='tool' && m.name==='extension_call')).toBe(true)
  const cmd=cate('source-crm','add-contact','--item','Suppliers','--input',JSON.stringify({name:'Terminal contact'}),'--json')
  const [cli]=await Promise.all([
    runInCateTerminal(f.page,f.terminal,cmd+' 2> ./source-wait.txt'),
    pressInPanel(f,panel,'#add'),
  ])
  expect(cli.code,cli.output).toBe(0)
  expect(cli.output).not.toContain('Waiting for')
  expect(existsSync(errfile)).toBe(true)
  expect(readFileSync(errfile,'utf8').trim()).toBe('Waiting for contacts.xlsx…')
  await expect.poll(()=>toolResult(f.page,chat.chatId,'extension_call')).toBeTruthy()
  await expect.poll(async ()=>(await namesIn(file)).sort()).toEqual(['Original','Long-running import','Terminal contact','Panel contact'].sort())
})

test('T-E-017 the scripted agent and panel add the same Excel row from the same starting file',async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx')
  await writeContacts(file,[['Original']])
  const before=readFileSync(file)
  await installWriteCrm(f)
  const {panel,frame,text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toContain('Original')
  await pressInPanel(f,panel,'#add')
  await expect.poll(()=>text('#last')).toBe('Saved Panel contact')
  const excel=createRequire(path.resolve('package.json'))('xlsx-populate')
  const rows=async()=> (await excel.fromFileAsync(file)).sheet('Contacts').range('A1:B3').value()
  const fromPanel=await rows()
  expect(fromPanel).toEqual([['Name','Due'],['Original',undefined],['Panel contact',undefined]])
  await frame.getByRole('button',{name:'Undo',exact:true}).click()
  await expect.poll(()=>readFileSync(file).equals(before)).toBe(true)

  await installFauxResponder(f,EXTENSION_AGENT)
  const chat=await startPiPanel(f,{x:180,y:100},script([{name:'extension_call',args:{
    extension:'source-crm', action:'add-contact', item:'Suppliers', input:{name:'Panel contact'},
  }}]))
  await expect.poll(()=>toolResult(f.page,chat.chatId,'extension_call')).toMatchObject({ok:true,changed:['contacts:Panel contact']})
  expect(await rows()).toEqual(fromPanel)
})

test('T-E-020 a JSONL batch has one change, can be paged and undone, and reports the committed prefix on a bad line',async({sourceApp:f})=>{
  test.setTimeout(150_000)
  const file=path.join(f.workspace,'batch.xlsx'), jsonl=path.join(f.workspace,'calls.jsonl')
  await writeContacts(file,[['Original']])
  const original=readFileSync(file)
  await installWriteCrm(f)
  await connectWriteCrm(f,file)
  const call=(action:string,...args:string[])=>cateRun(f,f.terminal,'source-crm',action,...args,'--item','Suppliers','--json')
  const names=Array.from({length:50},(_,i)=>({name:'Batch '+(i+1)}))
  const {writeFileSync}=await import('node:fs')
  writeFileSync(jsonl,names.map(row=>JSON.stringify(row)).join('\n')+'\n')
  const preview=await call('add-contact','--jsonl',jsonl,'--dry-run')
  expect(preview.code,preview.output).toBe(0)
  expect(readFileSync(file)).toEqual(original)
  const write=await call('add-contact','--jsonl',jsonl)
  expect(write.code,write.output).toBe(0)
  const change=JSON.parse(write.output)
  expect(change.result.linesWritten).toHaveLength(50)
  expect(change.change).toBeTruthy()
  const first=JSON.parse((await call('list','--limit','20')).output)
  expect(first.result).toHaveLength(20)
  const second=JSON.parse((await call('list','--limit','20','--cursor',first.next)).output)
  expect(second.result).toHaveLength(20)
  expect(second.result[0].id).not.toBe(first.result[0].id)
  expect((await call('undo',change.change)).code).toBe(0)
  expect(readFileSync(file)).toEqual(original)
  writeFileSync(jsonl,[...names.slice(0,22).map(row=>JSON.stringify(row)),'{not-json}',...names.slice(23).map(row=>JSON.stringify(row))].join('\n'))
  const bad=await call('add-contact','--jsonl',jsonl)
  expect(bad.code).toBe(2)
  const refusal=JSON.parse(bad.output.split('\n').find(line=>line.startsWith('{'))!)
  expect(refusal.details).toMatchObject({failedLine:23,linesWritten:Array.from({length:22},(_,i)=>i+1)})
  expect((await namesIn(file))).toEqual(['Original',...names.slice(0,22).map(row=>row.name)])
  expect((await call('undo',refusal.details.change)).code).toBe(0)
  expect(readFileSync(file)).toEqual(original)
})
