import { URL } from 'node:url'
import { beforeAll, afterAll, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { probes, capture } from './referenceCases.mjs'
import { jsonConnector } from './recordsFile'

const expected = JSON.parse(readFileSync(new URL('./referenceResults.json', import.meta.url),'utf8'))
let dir
beforeAll(()=>{dir=mkdtempSync(join(tmpdir(),'file-contract-parity-'))})
afterAll(()=>rmSync(dir,{recursive:true,force:true}))
// The POC took a date with a time of day; a date is a calendar day here (REQ-010 c6; Matt, 2026-11-28).
const timed=(name,rows,field)=>{for(const format of ['json','yaml']){const want=expected[name+' ('+format+')'];if(want)want.problems=[...want.problems,...rows.map(([id,row])=>({id,row,field,problem:'not a date'}))].sort((a,b)=>a.row-b.row)}}
timed('calendar and timezone dates',[6,7,8,9].map(i=>['r'+i,i]),'day')
timed('YAML exact date timestamps',[['b',1]],'due')
it.each(probes.map(probe=>[probe.name,probe]))('independent POC contract matches %s', async (name,probe)=>{
  const file=join(dir,'source.'+probe.contract.format)
  writeFileSync(file,probe.text)
  expect(await capture(jsonConnector(file,probe.contract),probe)).toEqual(expected[name])
  expect(readFileSync(file,'utf8')).toBe(probe.text)
})
