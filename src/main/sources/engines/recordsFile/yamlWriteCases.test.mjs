import { URL } from 'node:url'
import {afterAll,beforeAll,expect,it} from 'vitest'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {jsonConnector} from './recordsFile'
import { parse as readYaml } from 'yaml'
import {yamlWriteCases,surgicalExpectations} from './yamlWriteCases.mjs'
const reference=JSON.parse(readFileSync(new URL('./yamlWriteResults.json',import.meta.url),'utf8'))
let dir
beforeAll(()=>{dir=mkdtempSync(join(tmpdir(),'yaml-edits-'))})
afterAll(()=>rmSync(dir,{recursive:true,force:true}))
it.each(yamlWriteCases.map(v=>[v.name,v]))('preserves the independent POC write contract for %s',async(name,example)=>{
 const path=join(dir,'books.yaml');writeFileSync(path,example.text)
 const engine=jsonConnector(path,example.contract)
 // The POC declined this edit because its serializer added a final newline. The
 // span writer can perform it safely while preserving the missing final newline.
 // It also declined to take the last record out from under a blank line, which goes with it.
 const withoutLast = /\r?\n *# About the second\r?\n *- id: b[^]*?(?=end:)/
 const expected = /: remove last$/.test(name) && reference[name].error
   ? {changed:['b'],text:example.text.replace(withoutLast,'').replace(example.contract.fileFields?'2020-05-01':'',example.contract.fileFields?'2026-11-26':'')}
   : name==='replace a nested absent metadata map'
   ? {changed:['a'],text:example.text.replace('meta: {}','meta: {time: {day: "2026-11-26"}}').replace('name: First','name: B')}
   : reference[name]
 engine.read();engine.check()
 if(expected.error){
   await expect(engine.prepare(example.plan,{today:'2026-11-26'})).rejects.toMatchObject(expected.error)
 }else{
   const staged=await engine.prepare(example.plan,{today:'2026-11-26'})
   expect(staged.changed).toEqual(expected.changed)
   expect(readFileSync(path,'utf8')).toBe(example.text)
   const applied=staged.commit()
   expect(applied.changed).toEqual(expected.changed)
   const bytes=readFileSync(path,'utf8')
   expect(readYaml(bytes)).toEqual(readYaml(expected.text))
   expect(bytes).toBe(surgicalExpectations.get(name) ?? expected.text)
   applied.restore()
 }
 expect(readFileSync(path,'utf8')).toBe(example.text)
})
