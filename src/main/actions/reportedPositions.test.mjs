import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { workspaceAction } from './workspaceAction'

let root
beforeEach(()=>{root=realpathSync(mkdtempSync(join(tmpdir(),'reported-position-')))})
afterEach(()=>rmSync(root,{recursive:true,force:true}))

for(const format of ['csv','xlsx','json','yaml','markdown']){
  test(format+' refuses an unreported position and a changed occupant across fresh installed-action adapters; a checked repair can be undone',async()=>{
    const folder=format==='markdown',source=join(root,folder?'notes':'book.'+format)
    const kind=folder?'markdown-folder':format==='csv'||format==='xlsx'?'spreadsheet':'records-file'
    const descriptor={title:'Books',kind,meaning:'Rows',access:'read-write',contract:'source.json',...(folder?{}:{formats:[format]})}
    const contract={format,identifier:'id',fields:{id:{type:'text',required:true},name:{type:'text'}}}
    if(kind==='spreadsheet')Object.assign(contract,{sheet:'Books',headerRow:1,fields:{id:{type:'text',column:'ID',required:true}, name:{type:'text',column:'Title'}}})
    if(folder)mkdirSync(source)
    function save(label) {
      if(format==='csv')writeFileSync(source,'ID,Title\r\ndup,'+label+'\r\ndup,Other\r\n')
      else if(format==='xlsx'){
        const book=XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['ID','Title'],['dup',label],['dup','Other']]),'Books')
        writeFileSync(source,XLSX.write(book,{bookType:'xlsx',type:'buffer'}))
      }else if(folder){
        writeFileSync(join(source,'a.md'),'---\nid: dup\nname: '+label+'\n---\ntext')
        writeFileSync(join(source,'b.md'),'---\nid: dup\nname: Other\n---\ntext')
      }else{
        const rows=[{id:'dup',name:label},{id:'dup',name:'Other'}]
        writeFileSync(source,format==='json'?JSON.stringify(rows):rows.map(r=>'- id: dup\n  name: '+r.name+'\n').join(''))
      }
    }
    save('Old')
    writeFileSync(join(root,'source.json'),JSON.stringify(contract))
    writeFileSync(join(root,'actions.mjs'),`export default {
      fix: ({row})=>({plan:{books:[{op:'set',row,fields:{id:'repaired'}}]}}),
      listProblems: (_,{books})=>({result:books.check()}),
      repairFirst: (_,{books})=>{const [issue]=books.check();return {plan:{books:[{op:'set',row:issue.row,fields:{id:'checked'}}]}}}
    }`)
    const opts={schema:{id:'test',sources:{books:descriptor},actions:{
      fix:{uses:['books'],access:'write',inputs:{row:{type:folder?'text':'number'}}},listProblems:{uses:['books'],access:'read'},
      repairFirst:{uses:['books'],access:'write'}
    }},codeFolder:root,workspace:{workspaceRoot:root,itemId:'item',itemFolder:join(root,'item'),
      by:{kind:'user',through:'test'},bindings:{books:{entryId:'example',path:source,access:'read-write',tested:true,folder}}},readOnly:false}
    const call=(name,input={})=>workspaceAction({...opts,name,input})
    await expect(call('fix',{row:folder?'a.md':2})).rejects.toMatchObject({code:'invalid-plan'})
    const old=(await call('refresh')).result.books.problems[0].row
    save('Different occupant')
    const current=readFileSync(folder?join(source,'a.md'):source)
    await expect(call('fix',{row:old})).rejects.toMatchObject({code:'changed-since'})
    expect(readFileSync(folder?join(source,'a.md'):source)).toStrictEqual(current)
    const reported=await call('listProblems')
    expect(reported.result[0].row).toBe(old)
    const done=await call('fix',{row:old});expect(done.changed).toStrictEqual(expect.arrayContaining(['books:repaired']))
    await call('undo',{change:done.change});expect(readFileSync(folder?join(source,'a.md'):source)).toStrictEqual(current)
    save('Current action checked this')
    const live=await call('repairFirst');expect(live.changed).toContain('books:checked')
  })
}
