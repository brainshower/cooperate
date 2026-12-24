import {expect,it} from 'vitest'
import {runCorpus} from './shared.corpus'
it('T-S-014 parses real office documents and terminates unfinishable parsers without altering input',async()=>{
  const r=await runCorpus('document')
  expect(r.failed).toBe(0);expect(r.damaged).toBe(0);expect(r.timedOut).toBe(0)
  expect(r.percentWorking).toBe(100)
  for(const file of r.files)expect(file.status,file.name).toBe(file.accepted?'working':'refused')
},180_000)
