// Test Plan: ui-performance §4.2.3
import { it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { buildCell, validateArtifact, writeArtifact, machineTag, DEFAULT_OUT } from './perfArtifact.mjs'
import { makeTestTemp } from '../testTempFolder.mjs'
const dirs=[]
afterEach(()=>dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true})))
export function fixture(values=Array(20).fill(20)) {
  const samples=values.map((v,iter)=>({launch:0,iter,'frames.p95':v,'input.dispatch.p95':v/2,'cpu.gpuPeak':5}))
  return {runId:'2026-09-28T12:00:00.000Z-abcdef1',gitSha:'abcdef123',gitBranch:'phase-10',dirty:false,label:'test',profile:'quick',env:{arch:'arm64',cpu:'Apple M2',os:'darwin 25',electron:'41',dpr:2,refreshHz:60,displays:1,windowVisible:true,machineTag:'arm64-apple-m2'},cells:[buildCell({id:'S-NODE-DRAG@core',config:{nodeCount:9,minimapOpen:false,worktreeCount:0,territoryBackend:'gl'},samples,warmupDiscarded:3,launches:1,excluded:[]})],excluded:[]}
}
it('T-U-025/026 validates every environment field',()=>{
  expect(()=>validateArtifact(fixture())).not.toThrow()
  for(const field of Object.keys(fixture().env)) {
    const a=fixture();delete a.env[field];expect(()=>validateArtifact(a)).toThrow(field)
  }
})
it('T-U-027/028 writes indexed immutable history with a slugified machine tag',()=>{
  const dir=makeTestTemp('artifact-');dirs.push(dir)
  expect(machineTag('arm64','Apple M2')).toBe('arm64-apple-m2')
  expect(DEFAULT_OUT.split(path.sep).slice(-2)).toStrictEqual(['test-results', 'performance'])
  const a=fixture(), first=writeArtifact(a,dir);a.runId='2026-09-28T12:00:01.000Z-abcdef1';const second=writeArtifact(a,dir)
  expect(first).not.toBe(second);expect(existsSync(first)).toBe(true)
  const index=JSON.parse(readFileSync(path.join(dir,a.env.machineTag,'index.json'),'utf8'));expect(index.test).toBe(path.basename(second))
  expect(()=>writeArtifact(a,dir)).toThrow(/exist/)
})
it('T-U-022 excludes misfires, rejecting over 20 percent, and rejects skew',()=>{
  const a=fixture();const c=a.cells[0]
  expect(buildCell({...c,excluded:Array(6).fill({}),warmupDiscarded:3,launches:1}).invalid.reason).toBe('too-many-excluded')
  expect(buildCell({...c,excluded:Array(5).fill({}),warmupDiscarded:3,launches:1}).invalid).toBeUndefined()
  expect(buildCell({...c,excluded:[],clockSkew:true,warmupDiscarded:3,launches:1}).invalid.reason).toBe('clock-skew')
})
it('T-U-029/039 known summaries and within-launch drift derive from raw values',()=>{
  const c=fixture(Array.from({length:20},(_,i)=>i+1)).cells[0]
  expect(c.summary['frames.p95']).toMatchObject({n:20,mean:10.5,median:10.5,iqr:9.5,mad:5,min:1,max:20,drift:true,wide:false})
  expect(fixture([1,2,3]).cells[0].summary['frames.p95'].drift).toBe(false)
})
it('T-U-041/042 reports wide distributions and launch variance',()=>{
  expect(fixture([1,1,1,10,10]).cells[0].summary['frames.p95'].wide).toBe(true)
  const a=fixture(),c=a.cells[0]
  const samples=[...Array.from({length:20},(_,iter)=>({launch:0,iter,'frames.p95':1})),...Array.from({length:3},(_,iter)=>({launch:1,iter,'frames.p95':100}))]
  expect(buildCell({...c,samples,excluded:[],launches:2,warmupDiscarded:6}).summary['frames.p95'].launchVariance).toBe(true)
})

it('refuses hidden standard artifacts before writing a file',()=>{
  const dir=makeTestTemp('hidden-');dirs.push(dir)
  const a=fixture();a.label='subphase-0-baseline';a.env.windowVisible=false
  expect(()=>writeArtifact(a,dir)).toThrow(/hidden/)
  expect(existsSync(path.join(dir,a.env.machineTag))).toBe(false)
})

it('rejects summaries and drift flags that disagree with the raw samples', () => {
  for (const field of ['median', 'n', 'drift']) {
    const a = fixture()
    a.cells[0].summary['frames.p95'][field] = field === 'drift' ? true : 999
    expect(() => validateArtifact(a)).toThrow(/summary.*frames.p95/)
  }
  const a = fixture()
  delete a.cells[0].summary['frames.p95']
  expect(() => validateArtifact(a)).toThrow(/summary.*frames.p95/)
})
