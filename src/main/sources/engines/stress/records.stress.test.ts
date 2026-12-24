import {expect,it} from 'vitest'
import {runCorpus} from './shared.corpus'
it('T-S-015/016 serializes concurrent record writes and recovers interrupted or seeded multi-record plans',async()=>{
  const r=await runCorpus('records')
  expect(r.damaged+r.failed+r.timedOut).toBe(0)
  expect(r.percentWorking).toBe(100)
  expect(r.files.find(f=>f.name==='random-sequences')?.steps).toBe(2400)
},1_200_000)
