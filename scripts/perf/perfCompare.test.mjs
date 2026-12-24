// Test Plan: ui-performance §4.2.7, ui-performance §4.2.8
import { it, expect } from 'vitest'
import { buildCell } from './perfArtifact.mjs'
import { classify, compareArtifacts, formatReport } from './perfCompare.mjs'
function artifact(v=20) {
  return {runId:'x',gitSha:'abcdef',gitBranch:'phase-10',dirty:false,label:'x',profile:'quick',env:{arch:'arm64',cpu:'Apple M2',os:'darwin',electron:'41',dpr:2,refreshHz:60,displays:1,windowVisible:true,machineTag:'arm64-apple-m2'},cells:[buildCell({id:'S-NODE-DRAG@core',config:{nodeCount:9,minimapOpen:false,worktreeCount:0,territoryBackend:'gl'},warmupDiscarded:3,launches:1,excluded:[],samples:Array.from({length:20},(_,iter)=>({launch:0,iter,'frames.p95':v}))})],excluded:[]}
}
it('T-U-034/037 implements all five classifications',()=>{
  expect(classify(-5,[-6,-4],1)).toBe('IMPROVED');expect(classify(5,[4,6],1)).toBe('REGRESSED')
  expect(classify(-0.5,[-0.7,-0.2],1)).toBe('NEGLIGIBLE');expect(classify(0,[-0.5,0.5],1)).toBe('NO_CHANGE');expect(classify(-1,[-4,2],1)).toBe('INCONCLUSIVE')
})
it('T-U-035/104 rejects machine and visibility mismatch',()=>{
  const b=artifact();b.env.cpu='Intel'
  expect(compareArtifacts(artifact(),b)).toMatchObject({exitCode:2,error:'machine-mismatch'})
  b.env.cpu='Apple M2';b.env.windowVisible=false
  expect(compareArtifacts(artifact(),b)).toMatchObject({exitCode:2,error:'visibility-mismatch'})
})
it('T-U-036 exits on regressions, invalidity, or unmet expectations',()=>{
  expect(compareArtifacts(artifact(),artifact()).exitCode).toBe(0)
  expect(compareArtifacts(artifact(),artifact(30)).exitCode).toBe(1)
  expect(compareArtifacts(artifact(),artifact(),{expect:['S-NODE-DRAG@core:frames.p95:improve']}).exitCode).toBe(3)
  expect(compareArtifacts(artifact(),artifact(10),{expect:['S-NODE-DRAG@core:frames.p95:improve']}).exitCode).toBe(0)
  const b=artifact();b.cells[0].invalid={reason:'clock-skew'};expect(compareArtifacts(artifact(),b).exitCode).toBe(2)
})
it('an invalid cell still exits 2 but its retained samples are compared, marked, and never an --expect success',()=>{
  const b=artifact();b.cells[0].invalid={reason:'too-many-excluded'}
  const result=compareArtifacts(b,artifact(10),{expect:['S-NODE-DRAG@core:frames.p95:improve']})
  expect(result.exitCode).toBe(2)
  expect(result.rows.length).toBeGreaterThan(0)
  expect(result.rows.every(r=>r.invalidCell?.startsWith('too-many-excluded'))).toBe(true)
  expect(result.notes.some(n=>n.startsWith('INVALID CELL S-NODE-DRAG@core'))).toBe(true)
  expect(formatReport(result)).toContain('(INVALID CELL)')
  expect(formatReport(result)).toContain('(not claimable)')
})
it('T-U-038 compares common cells and reports profile and dirty differences',()=>{
  const b=artifact();b.profile='full';b.dirty=true;b.cells.push({...b.cells[0],id:'S-IDLE@core'})
  const r=compareArtifacts(artifact(),b);expect(r.rows).toHaveLength(1);expect(formatReport(r)).toContain('profiles differ');expect(formatReport(r)).toContain('dirty')
})
it('T-U-040 rejects drift unless explicitly allowed',()=>{
  const b=artifact();const cell=b.cells[0]
  b.cells[0]=buildCell({...cell,samples:cell.samples.map((s,i)=>({...s,'frames.p95':i+1}))})
  expect(compareArtifacts(b,b)).toMatchObject({exitCode:2,error:expect.stringContaining('drift')})
  expect(compareArtifacts(b,b,{allowDrift:true}).exitCode).toBe(0)
})
it('T-U-103 cross-machine is report-only with no classification',()=>{
  const b=artifact(40);b.env.cpu='Intel';b.env.arch='x64'
  const r=compareArtifacts(artifact(),b,{crossMachine:true});expect(r.exitCode).toBe(0);expect(r.rows[0].classification).toBeUndefined();expect(formatReport(r)).not.toContain('REGRESSED')
})
