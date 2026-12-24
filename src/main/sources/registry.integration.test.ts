// Test Plan: extension-sources §4.1.4
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { workspaceAction } from '../actions/workspaceAction'
import { closeWorkspaces, done, knownExtension, openWorkspace, USER } from '../extensionData/testWorkspace'

afterEach(closeWorkspaces)
test('T-I-001 two open workspaces connect independent items to the same CSV and concurrent actions see both writes',async ()=>{
  const scratch=realpathSync(mkdtempSync(join(tmpdir(),'shared-workbook-')))
  try {
    const source=join(scratch,'contacts.csv')
    const contract=JSON.stringify({format:'csv',delimiter:',',identifier:'name',fields:{name:{type:'text',column:'Name'}}})
    writeFileSync(source,'Name\r\nOriginal\r\n')
    writeFileSync(join(scratch,'contacts.json'),contract)
    writeFileSync(join(scratch,'actions.mjs'),`export default {async add({name},{people}){
      const previous=await people.read()
      return {plan:{people:[{op:'add',fields:{name}}]},result:previous}
    }}`)
    const ext=knownExtension(NOTES_MANIFEST)
    ext.declaration.sources={people:{kind:'spreadsheet',formats:['csv'],title:'People',meaning:'People',access:'read-write',contract:'contacts.json'}}
    ext.declaration.actions={add:{access:'write',uses:['people'],title:'Add',description:'Add a person',
      inputs:{name:{type:'text',required:true,meaning:'Name'}},returns:{type:'records',of:'people',meaning:'Previous contacts'},examples:[]}}
    ext.readSourceContract=async()=>contract
    ext.installedCodeFolder=async()=>scratch
    const prepare = async (name:string) => {
      const ws=await openWorkspace([ext],{approvedSourcePaths:async()=>[source]})
      const itemId=done(await ws.items.run(USER,'new',{extension:ext.id,name})).item.id
      await ws.items.connectSource(itemId,'people',source,'read-write')
      const {bindings,folder}=await ws.items.sourceContext(itemId)
      return {workspaceRoot:ws.dir,itemId,itemFolder:folder,by:{kind:'user' as const,through:ext.id},bindings}
    }
    const a=await prepare('First'), b=await prepare('Second')
    const call=(workspace:typeof a,name:string)=>workspaceAction({schema:ext.declaration,codeFolder:scratch,workspace,
      name:'add',input:{name},describe:false,readOnly:false,dryRun:false})
    const replies=await Promise.all([call(a,'Ada'),call(b,'Bela')])
    expect(replies.map(r => (r.result as { id: string }[]).map(row => row.id))).toStrictEqual([['Original'],['Original','Ada']])
    expect(readFileSync(source,'utf8')).toBe('Name\r\nOriginal\r\nAda\r\nBela\r\n')
  } finally { rmSync(scratch,{recursive:true,force:true}) }
})
