import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { arch, cpus, release, platform } from 'node:os'
import { execFileSync } from 'node:child_process'
import { getProfile } from '../../scripts/perf/perfProfiles.mjs'
import { buildCell, machineTag, writeArtifact, DEFAULT_OUT } from '../../scripts/perf/perfArtifact.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cpuInterval } from '../../scripts/perf/perfCpu.mjs'
import { launchApp, closeApp } from './electron-app'
import { prepareGesture, seedScenario, resetScenario, type PerfScenarioCell } from './perfScenarios'
import type { PerfWindowSample } from '../../src/renderer/lib/perf/perfClient'

export async function measureGesture(page: Page, label: string, action: () => Promise<void>) {
  const cpu:Record<string,number>={}
  let sampling:Promise<void>|undefined, error:unknown
  let previous=await page.evaluate(()=>window.electronAPI.perfSampleCpu())
  if(!previous)throw new Error('Fresh CPU sampler is disabled')
  const poll=async()=>{
    const current=await page.evaluate(()=>window.electronAPI.perfSampleCpu())
    if(!current)throw new Error('Fresh CPU sampler is disabled')
    for(const [type,value] of Object.entries(cpuInterval(previous,current)))cpu[type]=Math.max(cpu[type]??0,value as number)
    previous=current
  }
  await page.evaluate(label=>window.__catePerf!.beginWindow(label),label)
  // Prime with cumulative values, then retain only CPU accrued during this run.
  const timer=setInterval(()=>{if(!sampling)sampling=poll().catch(e=>{error=e}).finally(()=>{sampling=undefined})},400)
  let sample:PerfWindowSample
  try {await action()}
  finally {
    clearInterval(timer)
    sample=await page.evaluate(()=>window.__catePerf!.finishWindow())
    await sampling
    await poll() // a fresh final interval also covers gestures shorter than 400ms
  }
  if(sample!.input.toFrame.count!==sample!.input.dispatch.count)throw new Error('Input presentation did not finish within the window')
  if(error)throw error
  if(!('GPU' in cpu) || !('Tab' in cpu))throw new Error('CPU sampler has no GPU/renderer snapshot')
  return {sample:sample!,cpu}
}
export function sampleMetrics(sample: PerfWindowSample,cpu:Record<string,number>) {
  return {
    'frames.p50':sample.frames.p50,'frames.p95':sample.frames.p95,'frames.max':sample.frames.max,'frames.dropped':sample.frames.dropped,
    'input.dispatch.p95':sample.input.dispatch.p95,'input.toFrame.p95':sample.input.toFrame.p95,'input.gestureBoundary.p95':sample.input.gestureBoundary.p95,
    'longTasks.count':sample.longTasks.count,'longTasks.maxMs':sample.longTasks.maxMs,'cpu.gpuPeak':cpu.GPU,'cpu.rendererPeak':cpu.Tab,
    ...Object.fromEntries(Object.entries(cpu).filter(([type])=>!['GPU','Tab'].includes(type)).map(([type,value])=>[`cpu.${type.toLowerCase()}Peak`,value])),
    ...Object.fromEntries(Object.entries(sample.counters).map(([key,value])=>[`counter.${key}`,value/(sample.durationMs/1000)])),
  }
}
export interface RunOptions { profile?: string; scenarios?: string; label?:string; out?:string; warmup?:number; iterations?:number; launches?:number; write?:boolean; prepare?: typeof prepareGesture }
export async function runProfile(options: RunOptions={}) {
  const profile=options.profile??process.env.CATE_PERF_PROFILE??'full', label=options.label??process.env.CATE_PERF_LABEL??'perf-loop'
  const cells:PerfScenarioCell[]=getProfile(profile,options.scenarios??process.env.CATE_PERF_SCENARIOS??'')
  const allCells:any[]=[],excluded:any[]=[]
  let env:any
  const started=Date.now()
  for(const definition of cells) {
    const cell={...definition,warmup:options.warmup??definition.warmup,iterations:options.iterations??Number(process.env.CATE_PERF_ITERATIONS||definition.iterations),launches:options.launches??Number(process.env.CATE_PERF_LAUNCHES||definition.launches)}
    const samples:any[]=[],cellExcluded:any[]=[]
    let config:any,clockSkew=false
    let relaunches=0
    for(let launch=0;launch<cell.launches;launch++) for(let attempt=0;;attempt++) {
      const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
      let broken=false
      try {
        const electron=await electronApp.evaluate(({screen})=>({electron:process.versions.electron,displays:screen.getAllDisplays().length}))
        await expect.poll(()=>page.evaluate(()=>{window.__catePerf!.beginWindow('refresh');return window.__catePerf!.endWindow().refreshPeriodMs}),{timeout:10_000,intervals:[1200]}).toBeGreaterThan(0)
        const timing=await page.evaluate(()=>{window.__catePerf!.beginWindow('refresh');const s=window.__catePerf!.endWindow();return {refreshHz:1000/s.refreshPeriodMs,dpr:devicePixelRatio,windowVisible:document.visibilityState==='visible'}})
        if(!timing.windowVisible || timing.refreshHz<=20)throw new Error('window-not-presenting')
        env={arch:arch(),cpu:cpus()[0].model,os:`${platform()} ${release()}`,...electron,...timing,machineTag:machineTag(arch(),cpus()[0].model)}
        const world=await seedScenario(page,cell)
        let warmupFailures=0
        for(let iter=0-cell.warmup;iter<cell.iterations;iter++) {
          // A launch whose every warmup mis-fires is a broken launch, not a
          // measurement of the app (Sub-phase 0 lost one launch each of
          // S-TAB-DETACH@core and S-RESIZE@core this way, all 23 attempts
          // no-ops). Record diagnostics, relaunch once, and record the relaunch;
          // the failed warmups stay in `excluded`.
          if(iter===0 && cell.warmup>0 && warmupFailures===cell.warmup && attempt===0) {
            broken=true
            await captureLaunchDiagnostics(page,cell.id,launch,options.out??process.env.CATE_PERF_OUT??DEFAULT_OUT,env.machineTag).catch(e=>console.warn(`[perf] diagnostics failed: ${e}`))
            break
          }
          if(iter > -cell.warmup)await resetScenario(page,world)
          const backend=await page.evaluate(()=>window.__catePerf!.territoryBackend())
          config={nodeCount:world.nodeCount,minimapOpen:cell.variant==='minimap',worktreeCount:cell.variant==='worktrees'?2:0,territoryBackend:backend}
          try {
            const action=await (options.prepare??prepareGesture)(page,cell,world)
            const {sample,cpu}=await measureGesture(page,cell.id,action)
            if(sample.input.clockSkew){clockSkew=true;throw new Error('clock-skew')}
            if(cell.scenario==='S-ZOOM-WHEEL' && !sample.input.dispatch.count)throw new Error('Wheel zoom produced no input')
            if(cell.scenario==='S-ZOOM-STORE' && sample.input.dispatch.count)throw new Error('Store zoom contaminated by input')
            if(iter>=0)samples.push({launch,iter,...sampleMetrics(sample,cpu)})
          } catch(e) {
            const exclusion={cell:cell.id,launch,iter,reason:e instanceof Error?e.message:String(e)}
            excluded.push(exclusion)
            if(iter>=0)cellExcluded.push(exclusion)
            else warmupFailures++
          }
        }
      } finally {await closeApp(electronApp)}
      if(!broken)break
      relaunches++
      console.log(`[perf] ${cell.id} launch ${launch}: every warmup failed; relaunching once (diagnostics recorded)`)
    }
    allCells.push(buildCell({id:cell.id,config,samples,excluded:cellExcluded as never[] /* buildCell's untyped `excluded=[]` default infers never[] */,clockSkew,warmupDiscarded:cell.warmup*(cell.launches+relaunches),launches:cell.launches,relaunches}))
    console.log(`[perf] ${cell.id}: ${samples.length} retained, ${cellExcluded.length} excluded`)
  }
  const git=(...args:string[])=>execFileSync('git',args,{encoding:'utf8'}).trim()
  const gitSha=process.env.CATE_PERF_GIT_SHA??git('rev-parse','HEAD')
  const artifact={runId:`${new Date().toISOString()}-${gitSha.slice(0,7)}`,gitSha,gitBranch:process.env.CATE_PERF_GIT_BRANCH??git('branch','--show-current'),dirty:process.env.CATE_PERF_DIRTY?process.env.CATE_PERF_DIRTY==='true':!!git('status','--porcelain'),label,profile,env,cells:allCells,excluded,durationMs:Date.now()-started,overrides:{iterations:options.iterations??process.env.CATE_PERF_ITERATIONS,launches:options.launches??process.env.CATE_PERF_LAUNCHES}}
  const file=options.write===false?undefined:writeArtifact(artifact,options.out??process.env.CATE_PERF_OUT)
  return {artifact,file}
}

/** Screenshot + DOM/store state of a launch whose warmups all failed, beside the artifacts. */
async function captureLaunchDiagnostics(page: Page, cellId: string, launch: number, out: string, tag: string): Promise<void> {
  const dir=path.join(path.resolve(out),tag,'diagnostics')
  mkdirSync(dir,{recursive:true})
  const stamp=new Date().toISOString().replace(/[:.]/g,'-')
  const base=path.join(dir,`${cellId}__launch${launch}__${stamp}`)
  await page.screenshot({path:`${base}.png`})
  const state=await page.evaluate(()=>{
    const h=window.__cateE2E!
    const nodes=h.nodes().map(n=>({...n,zIndex:getComputedStyle(document.querySelector(`[data-node-id="${n.id}"]`) as HTMLElement ?? document.body).zIndex}))
    return {nodes,perf:h.perfState(),zoom:h.zoom(),drag:h.dragSnapshot(),bodyClass:document.body.className,activeElement:document.activeElement?.tagName,visibility:document.visibilityState,focus:document.hasFocus(),styleCount:document.head.querySelectorAll('style').length}
  })
  writeFileSync(`${base}.json`,JSON.stringify(state,null,2))
  console.log(`[perf] diagnostics: ${base}.{png,json}`)
}
