// Undo an extension's write — Phase 22, Extension Sources (REQ-030).
// Test Plan: extension-sources §4.5.1, T-E-012.
// Through the panel and CLI, including stale changes on a shared source (Requirements §6.5.1).
// The agent CLI installs the CRM. Only the OS file picker's answer is supplied by the fixture.
import {readFileSync,writeFileSync} from 'node:fs'
import path from 'node:path'
import {expect} from '@playwright/test'
import {test,answerFileDialogs,installCrm,newSuppliers} from './fixtures/extensionSources'
import {cateRun,parseJson,parseRefusal,pressInPanel} from './fixtures/extensions'

test('T-E-012 panel and CLI undo restore the file; a later write by another item is kept', async ({sourceApp:f}) => {
  const filename=path.join(f.workspace,'contacts.csv')
  const original='Name\r\nAda\r\n'
  writeFileSync(filename,original)
  await installCrm(f,'csv')
  const {frame,panel}=await newSuppliers(f)
  await answerFileDialogs(f,[filename])
  await frame.getByRole('button',{name:'Choose file…'}).click()
  const guest=frame.locator('webview')
  await expect(guest).toHaveCount(1)
  // Find the button in the isolated guest, then click it with a real pointer in the panel.
  const buttonPosition=() => guest.evaluate(async view => {
    const guest=view as unknown as {executeJavaScript(source:string):Promise<{x:number;y:number}|null>}
    return guest.executeJavaScript("(()=>{const b=document.querySelector('#add');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
  })
  await expect.poll(buttonPosition).not.toBeNull()
  await pressInPanel(f, panel, '#add')
  const notice=frame.locator('[data-source-undo-notice]')
  await expect(notice).toContainText('Added Jane Doe.')
  expect(readFileSync(filename,'utf8')).toContain('Jane Doe')
  await notice.getByRole('button',{name:'Undo'}).click()
  await expect.poll(()=>readFileSync(filename,'utf8')).toBe(original)
  await expect(notice).toHaveCount(0)

  const cli=(...args:string[])=>cateRun(f,f.terminal,...args,'--json')
  const write=async (item:string,name:string) => {
    const reply=await cli('source-crm','add-contact','--item',item,'--input',JSON.stringify({name}))
    expect(reply.code,reply.output).toBe(0)
    return parseJson<{change:string}>(reply.output).change
  }
  const first=await write('Suppliers','First CLI contact')
  expect(readFileSync(filename,'utf8')).toContain('First CLI contact')
  const undone=await cli('source-crm','undo',first,'--item','Suppliers')
  expect(undone.code,undone.output).toBe(0)
  expect(readFileSync(filename,'utf8')).toBe(original)

  const made=await cli('data','new','source-crm','Customers')
  expect(made.code,made.output).toBe(0)
  const other=parseJson<{item:{id:string}}>(made.output).item.id
  const connected=await f.page.evaluate(({itemId,path})=>window.electronAPI.extensionItemAction({
    action:'connectSource',workspaceId:window.__cateE2E!.selectedWorkspaceId()!,itemId,sourceId:'contacts',path,access:'read-write',
  }),{itemId:other,path:filename})
  expect(connected).toMatchObject({ok:true})
  const superseded=await write('Suppliers','Older contact')
  await write('Customers','Later contact')
  const before=readFileSync(filename,'utf8')
  expect(before).toContain('Later contact')
  const refused=await cli('source-crm','undo',superseded,'--item','Suppliers')
  expect(refused.code).toBe(1)
  expect(parseRefusal(refused.output)).toMatchObject({code:'changed-since'})
  expect(readFileSync(filename,'utf8')).toBe(before)
})
