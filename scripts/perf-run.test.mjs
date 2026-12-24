// Test Plan: ui-performance §4.2
import { afterEach, expect, vi, test } from 'vitest'
import { writeFileSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseArgs, launchOptions, enforceBaseline, treeRssKB } from './perf-run.mjs'
import { makeTestTemp } from './testTempFolder.mjs'
const dirs=[]
afterEach(()=>{dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true}));vi.unstubAllEnvs()})
test('T-U-030 translates baseline options into a serial visible perf run',()=>{
  const o=parseArgs(['baseline','--','--label','x']);const launch=launchOptions(o)
  expect(o.profile).toBe('full');expect(launch.args).toContain('--workers=1');expect(launch.args).toContain('e2e/canvas-gestures-perf.spec.ts')
  expect(launch.env).toMatchObject({CATE_PERF_LABEL:'x',CATE_PERF_PROFILE:'full',CATE_PERF_VISIBLE:'1'})
})
test('T-U-031/032 refuses dirty baselines unless explicitly recorded',()=>{
  expect(()=>enforceBaseline({label:'x'},[' M file.ts'])).toThrow(/file.ts/)
  expect(enforceBaseline({label:'x',allowDirty:true},[' M file.ts'])).toBe(true)
})
test('T-U-107 refuses hidden standard labels',()=>{
  for(const label of ['subphase-0-baseline','A.1-checkpoint','A-gate'])expect(()=>enforceBaseline({label},[],false)).toThrow(/hidden/)
})
test('T-U-033 RAM accounting includes every descendant but no unrelated process',()=>{
  expect(treeRssKB([{pid:1,ppid:0,rssKB:5},{pid:2,ppid:1,rssKB:10},{pid:3,ppid:2,rssKB:20},{pid:4,ppid:0,rssKB:1000}],1)).toBe(35)
})
test('T-I-001 compares artifact files without launching Electron and writes markdown',()=>{
  const dir=makeTestTemp('compare-');dirs.push(dir)
  const a={runId:'x',gitSha:'abc',gitBranch:'phase-10',dirty:false,label:'x',profile:'quick',env:{arch:'arm64',cpu:'Apple M2',os:'darwin',electron:'41',dpr:2,refreshHz:60,displays:1,windowVisible:true,machineTag:'arm64-apple-m2'},excluded:[],cells:[{id:'S-IDLE@core',config:{},iterations:{n:3},samples:[0,1,2].map(iter=>({iter,launch:0,'frames.p95':10})),summary:{'frames.p95':{n:3,mean:10,median:10,iqr:0,mad:0,min:10,max:10,drift:false,wide:false}}}]}
  const b=path.join(dir,'before.json'),c=path.join(dir,'current.json');writeFileSync(b,JSON.stringify(a));writeFileSync(c,JSON.stringify(a))
  const result=spawnSync(process.execPath,['scripts/perf-run.mjs','compare','--baseline',b,'--current',c],{encoding:'utf8'})
  expect(result.status,result.stderr).toBe(0);expect(result.stdout).toContain('NO_CHANGE');expect(readFileSync(c.replace('.json','.compare.md'),'utf8')).toContain('Resolution')
})
