import { getProfile } from '../scripts/perf/perfProfiles.mjs'
import { withinRefreshPeriods } from '../scripts/perf/perfStats.mjs'
import { seedScenario, prepareGesture, resetScenario } from './fixtures/perfScenarios'
import { measureGesture, runProfile } from './fixtures/perfRun'
import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { makeTestTemp } from '../src/test/testTempFolder'

// The lock-in tests measure one gesture per cell with the world at rest, as the measurement loop does (perfRun):
// once the refresh period is known, once the seeded world has stopped rendering, and after one discarded warmup of
// the same gesture. Without the first, a window can close with refreshPeriodMs 0. Without the second, a window can
// take in the seeded terminals' first shell-activity scan (every 5 s while the window is unfocused), which sets each
// terminal's activity once and re-renders every node: 72 CanvasNode, 7–14 TerminalPanel and 9–18 PanelHost renders
// in one burst, about 3 s after seeding, and none in any window after it.
const SETTLE_QUIET_MS=6000, SETTLE_CAP_MS=30_000
async function settle(page: Page) {
  const start=Date.now(); let quietSince=Date.now()
  while(Date.now()-quietSince<SETTLE_QUIET_MS) {
    if(Date.now()-start>SETTLE_CAP_MS)throw new Error(`the seeded world kept rendering for ${SETTLE_CAP_MS} ms`)
    const renders=await page.evaluate(async()=>{const p=window.__catePerf!;p.beginWindow('settle');await new Promise(r=>setTimeout(r,500));const c=p.endWindow().counters as Record<string,number>;return ['CanvasNode','TerminalPanel','EditorPanel','BrowserPanel','PanelHost'].reduce((n,k)=>n+(c[k]??0),0)})
    if(renders>0)quietSince=Date.now()
  }
}
async function lockInSample(page: Page, id: string) {
  await expect.poll(()=>page.evaluate(()=>{window.__catePerf!.beginWindow('refresh');return window.__catePerf!.endWindow().refreshPeriodMs}),{timeout:10_000,intervals:[1200]}).toBeGreaterThan(0)
  const cell=getProfile('full').find((c:any)=>c.id===id)!
  const world=await seedScenario(page,cell)
  await settle(page)
  await measureGesture(page,`${cell.id}:warmup`,await prepareGesture(page,cell,world)).catch(()=>{})
  await resetScenario(page,world)
  const {sample}=await measureGesture(page,cell.id,await prepareGesture(page,cell,world))
  return {sample,world}
}

test('T-M-002 capture DevTools traces for the three baseline gestures', async () => {
  test.skip(!process.env.CATE_PERF_TRACE_OUT, 'Opt-in evidence capture, separate from timing runs')
  test.setTimeout(180_000)
  const out = process.env.CATE_PERF_TRACE_OUT!
  mkdirSync(out, { recursive: true })
  const { electronApp, mainWindow: page } = await launchApp({ perf: true, visible: true })
  try {
    const cdp = await page.context().newCDPSession(page)
    for (const cell of getProfile('quick', 'S-WHEEL-PAN,S-ZOOM-WHEEL,S-RESIZE')) {
      const world = await seedScenario(page, cell)
      const action = await prepareGesture(page, cell, world)
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking,cc,gpu', transferMode: 'ReturnAsStream' })
      try {
        await page.evaluate(() => performance.mark('cate-gesture-start'))
        await action()
        await page.waitForTimeout(200)
        await page.evaluate(() => performance.mark('cate-gesture-end'))
      } finally {
        const complete = new Promise<any>(resolve => cdp.once('Tracing.tracingComplete', resolve))
        await cdp.send('Tracing.end')
        const { stream } = await complete
        const chunks: Buffer[] = []
        for (;;) {
          const chunk = await cdp.send('IO.read', { handle: stream })
          chunks.push(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'))
          if (chunk.eof) break
        }
        await cdp.send('IO.close', { handle: stream })
        const file = path.join(out, `trace-${cell.scenario}-subphase0.json`)
        writeFileSync(file, Buffer.concat(chunks))
        console.log(`[trace] ${file}`)
      }
    }
    await cdp.detach()
  } finally { await closeApp(electronApp) }
})

test('visible design captures preserve real CSS with instrumentation inert', async () => {
  const { electronApp, mainWindow: page } = await launchApp({ visible: true })
  try {
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
    expect(await page.evaluate(() => window.__catePerf)).toBeUndefined()
    expect(await page.locator('[data-cate-e2e-no-animations]').count()).toBe(0)
    expect(await page.getByText('CATE PERF', { exact: true }).count()).toBe(0)
  } finally { await closeApp(electronApp) }
})

test('T-E-001/036 visible production measurement launch and calibrated dispatch', async () => {
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    await expect.poll(()=>page.evaluate(()=>typeof window.__catePerf?.beginWindow)).toBe('function')
    await page.waitForTimeout(1500)
    const sample=await page.evaluate(()=>new Promise<any>(resolve=>requestAnimationFrame(()=>{
      window.__catePerf!.beginWindow('calibration')
      window.dispatchEvent(new PointerEvent('pointermove'))
      requestAnimationFrame(()=>resolve(window.__catePerf!.endWindow()))
    })))
    expect(sample.input.dispatch.count).toBe(1) // T-E-004: only the one driven input
    expect(sample.input.dispatch.p95).toBeGreaterThanOrEqual(0)
    expect(sample.input.dispatch.p95).toBeLessThan(5)
    expect(sample.refreshPeriodMs).toBeGreaterThan(0)
    expect(sample.refreshPeriodMs).toBeLessThan(50)
    expect(await page.evaluate(()=>document.visibilityState)).toBe('visible')
    expect(await electronApp.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize())).toEqual([1440,900])
    expect(await page.locator('[data-cate-e2e-no-animations]').count()).toBe(0)
  } finally {await closeApp(electronApp)}
})

test('T-E-002/009/010/011 all core drivers complete and produce mechanism probes', async () => {
  test.setTimeout(180_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    const observed:Record<string,number>={}
    for(const cell of getProfile('quick',process.env.CATE_PERF_SCENARIOS??'')) {
      const world=await seedScenario(page,cell)
      expect(world.ids.length).toBe(9)
      const action=await prepareGesture(page,cell,world)
      const {sample,cpu}=await measureGesture(page,cell.id,action)
      expect(sample.frames.count,cell.id).toBeGreaterThan(0)
      expect(cpu.GPU).toBeGreaterThanOrEqual(0);expect(cpu.Tab).toBeGreaterThanOrEqual(0)
      if(cell.scenario==='S-ZOOM-STORE')expect(sample.input.dispatch.count).toBe(0)
      if(cell.scenario==='S-ZOOM-WHEEL')expect(sample.input.dispatch.count).toBeGreaterThan(0)
      for(const [key,value] of Object.entries(sample.counters))observed[key]=(observed[key]??0)+value
      console.log(`[contract] ${cell.id}: ${sample.frames.count} frames, ${sample.input.dispatch.count} inputs`)
    }
    // territoryPaint and nodeIdsSelector were core-cell probes until REQ-018 and
    // REQ-021 removed those paths at the core configuration; territoryPaint is
    // exercised in the worktree-variant contract below, nodeIdsSelector is a
    // retained known-zero (Sub-phase 0 ruling).
    // CanvasGrid and PanelHost rendered per zoom/drag frame until REQ-030 / REQ-031; they are mount-time probes now (cumulative, below).
    for(const probe of ['dragMouseMove','dragPublish','dropZoneRectRead','resizeStoreWrite'])expect(observed[probe],probe).toBeGreaterThan(0)
    expect(observed.territoryPaint??0,'REQ-018: no terrace paint at the core configuration').toBe(0)
    expect(observed.nodeIdsSelector??0,'REQ-021: nodeIdsSelector deleted').toBe(0)
    const cumulative=await page.evaluate(()=>window.__catePerf!.renderCounts())
    for(const probe of ['nodeMount','nodeUnmount','cullPublish','panelsRecordIdentityChange','TerminalPanel','EditorPanel','BrowserPanel','CanvasGrid','PanelHost'])expect(cumulative[probe],probe).toBeGreaterThan(0)
  } finally {await closeApp(electronApp)}
})

test('T-E-003/005/006/007/012 fixture discards warmup and relaunches with indexed samples',async()=>{
  test.setTimeout(180_000)
  const {artifact}=await runProfile({profile:'quick',scenarios:'S-IDLE,S-NODE-DRAG',warmup:3,iterations:3,launches:2,write:false})
  expect(artifact.cells).toHaveLength(2)
  for(const cell of artifact.cells) {
    expect(cell.invalid,JSON.stringify(artifact.excluded)).toBeUndefined()
    expect(cell.iterations).toEqual({n:6,warmupDiscarded:6,launches:2})
    expect(cell.samples.map((s:any)=>s.launch)).toEqual([0,0,0,1,1,1])
    expect(cell.samples.map((s:any)=>s.iter)).toEqual([0,1,2,0,1,2])
  }
})


test('fixture: a launch whose every warmup fails is diagnosed and relaunched once',async()=>{
  test.setTimeout(240_000)
  const out=makeTestTemp('perf-relaunch-')
  let instances=0
  try {
    const {artifact}=await runProfile({profile:'quick',scenarios:'S-IDLE',warmup:1,iterations:1,launches:1,write:false,out,
      prepare:async(page,cell,world)=>{
        const action=await prepareGesture(page,cell,world)
        // The first app instance mis-fires every attempt; the relaunched one works.
        const firstInstance=await page.evaluate(()=>{const w=window as unknown as {__perfRelaunchProbe?:boolean};const fresh=!w.__perfRelaunchProbe;w.__perfRelaunchProbe=true;return fresh})
        const instance=firstInstance?++instances:instances
        return async()=>{await action();if(instance===1)throw new Error('deliberate warmup misfire')}
      }})
    const cell=artifact.cells[0]
    expect(cell.iterations).toEqual({n:1,warmupDiscarded:2,launches:1,relaunches:1})
    expect(cell.invalid).toBeUndefined()
    expect(artifact.excluded).toEqual([expect.objectContaining({cell:'S-IDLE@core',launch:0,iter:-1,reason:expect.stringContaining('deliberate')})])
    const files=readdirSync(path.join(out,artifact.env.machineTag,'diagnostics'))
    expect(files.some(f=>f.startsWith('S-IDLE@core__launch0__') && f.endsWith('.png'))).toBe(true)
    expect(files.some(f=>f.startsWith('S-IDLE@core__launch0__') && f.endsWith('.json'))).toBe(true)
  } finally {rmSync(out,{recursive:true,force:true})}
})

test('T-E-008 a below-dead-zone drag is excluded, with its failure recorded',async()=>{
  const {artifact}=await runProfile({profile:'quick',scenarios:'S-NODE-DRAG',warmup:0,iterations:1,launches:1,write:false,
    prepare:async(page,_cell,world)=>{
      const {tabGrabPoint}=await import('./fixtures/electron-app')
      const point=await tabGrabPoint(page,world.ids[0])
      const before=await page.evaluate(id=>window.__cateE2E!.nodes().find(n=>n.id===id)!.origin.x,world.ids[0])
      await page.mouse.move(point.x,point.y)
      return async()=>{
        await page.mouse.down();await page.mouse.move(point.x+2,point.y);await page.mouse.up()
        const after=await page.evaluate(id=>window.__cateE2E!.nodes().find(n=>n.id===id)!.origin.x,world.ids[0])
        expect(after-before,'drag must move 400px').toBe(400)
      }
    }})
  expect(artifact.cells[0].samples).toHaveLength(0)
  expect(artifact.cells[0].invalid).toEqual({reason:'too-many-excluded'})
  expect(artifact.excluded).toEqual([expect.objectContaining({cell:'S-NODE-DRAG@core',launch:0,iter:0,reason:expect.stringContaining('400')})])
})

test('variant drivers complete, and UI/minimap/agent probes are exercised',async()=>{
  test.setTimeout(180_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    for(const cell of getProfile('full').filter((c:any)=>c.variant!=='core')) {
      const world=await seedScenario(page,cell)
      await measureGesture(page,cell.id,await prepareGesture(page,cell,world))
      console.log(`[contract] ${cell.id} completed`)
    }
    await page.evaluate(()=>window.__cateE2E!.createCateAgentPanel({x:100,y:100}))
    await expect.poll(()=>page.evaluate(()=>window.__catePerf!.renderCounts().CateAgentPanel??0)).toBeGreaterThan(0)
    const counts=await page.evaluate(()=>window.__catePerf!.renderCounts())
    expect(counts.minimapNodeValues).toBeGreaterThan(0)
    expect(counts.territoryWakeUI??0,'REQ-027: the marquee variants no longer wake the terrace through the UI store (the probe itself is proven by T-U-079)').toBe(0)
    expect(counts.territoryPaint,'terrace painted in the worktree variants').toBeGreaterThan(0)
  } finally {await closeApp(electronApp)}
})

// ---------------------------------------------------------------------------
// Stage A.1 lock-in (REQ-040 c1, T-E-014…T-E-018): the path ran AND the fix held.
// ---------------------------------------------------------------------------
test('T-E-014/016/017 A.1 mechanisms hold at the core and worktree configurations',async()=>{
  test.setTimeout(240_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    const run=async(id:string)=>(await lockInSample(page,id)).sample
    const perSec=(s:any,k:string)=>(s.counters[k]??0)/(s.durationMs/1000)
    // T-E-016 (REQ-018): no territory paint at all without worktrees — and the pan ran (cull evaluated per frame).
    const pan=await run('S-WHEEL-PAN@core')
    expect(perSec(pan,'canvasCullEval'),'pan path ran').toBeGreaterThan(10)
    expect(pan.counters.territoryPaint,'REQ-018 territoryPaint@core').toBe(0)
    expect(pan.counters.nodeIdsSelector,'REQ-021 nodeIdsSelector@core').toBe(0)
    expect(await page.evaluate(()=>window.__catePerf!.territoryBackend())).toBe('none')
    // T-E-014 (REQ-016): with worktrees, at most one paint per frame.
    const wt=await run('S-WHEEL-PAN@worktrees')
    expect(wt.counters.territoryPaint,'terrace painted').toBeGreaterThan(0)
    expect(wt.counters.territoryPaint,'REQ-016 ≤ 1 paint per frame').toBeLessThanOrEqual(wt.frames.count)
    // T-E-017 (REQ-019): a store-driven zoom mounts/unmounts ≤ 1 node per second while the cull still evaluates.
    const zoom=await run('S-ZOOM-STORE@core')
    expect(perSec(zoom,'canvasCullEval'),'zoom path ran').toBeGreaterThan(10)
    expect(perSec(zoom,'nodeMount'),'REQ-019 nodeMount/s').toBeLessThanOrEqual(1)
    expect(perSec(zoom,'nodeUnmount'),'REQ-019 nodeUnmount/s').toBeLessThanOrEqual(1)
  } finally {await closeApp(electronApp)}
})

test('T-E-015 ten terrace remounts with 2+ worktrees leave glContexts() at its starting value',async()=>{
  test.setTimeout(180_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    const cell=getProfile('full').find((c:any)=>c.id==='S-WHEEL-PAN@worktrees')!
    await seedScenario(page,cell)
    await expect.poll(()=>page.evaluate(()=>window.__catePerf!.territoryBackend())).toBe('gl')
    const start=await page.evaluate(()=>window.__catePerf!.glContexts())
    expect(start).toBeGreaterThanOrEqual(1)
    for(let i=0;i<10;i++) {
      await page.evaluate(()=>window.__cateE2E!.perfConfigure({minimapOpen:false,territoryVisible:false}))
      await expect.poll(()=>page.evaluate(()=>window.__catePerf!.glContexts()),{message:`remount ${i}: context released`}).toBe(start-1)
      await page.evaluate(()=>window.__cateE2E!.perfConfigure({minimapOpen:false,territoryVisible:true}))
      await expect.poll(()=>page.evaluate(()=>window.__catePerf!.glContexts()),{message:`remount ${i}: context recreated`}).toBe(start)
    }
  } finally {await closeApp(electronApp)}
})

test('T-E-018 a cold open of a 20-node canvas mounts every visible node within 4 frames of the first, six per frame',async()=>{
  test.setTimeout(180_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    const cell=getProfile('full').find((c:any)=>c.id==='S-ZOOM-STORE@nodes-20')!
    await seedScenario(page,cell)
    await page.evaluate(()=>window.__cateE2E!.setViewport({x:-60000,y:-60000}))
    await expect.poll(()=>page.locator('[data-node-id]').count()).toBeLessThanOrEqual(1) // only the focused node stays
    const perFrame=await page.evaluate(()=>new Promise<number[]>(resolve=>{const counts:number[]=[];window.__cateE2E!.resetViewport();const tick=()=>{counts.push(document.querySelectorAll('[data-node-id]').length);if(counts.length<12)requestAnimationFrame(tick);else resolve(counts)};requestAnimationFrame(tick)}))
    const first=perFrame.findIndex(c=>c>1), last=perFrame.findIndex(c=>c===20)
    expect(first,JSON.stringify(perFrame)).toBeGreaterThanOrEqual(0)
    expect(last,JSON.stringify(perFrame)).toBeGreaterThan(first) // staged, not all in one frame
    expect(last-first,JSON.stringify(perFrame)).toBeLessThanOrEqual(4)
    for(let i=first;i<last;i++)expect(perFrame[i+1]-perFrame[i],JSON.stringify(perFrame)).toBeLessThanOrEqual(6)
  } finally {await closeApp(electronApp)}
})

// ---------------------------------------------------------------------------
// Stage A.2 lock-in (REQ-040 c1, T-E-024…T-E-028).
// ---------------------------------------------------------------------------
test('T-E-024/025/026/027/028 A.2 mechanisms hold at the core and worktree configurations',async()=>{
  test.setTimeout(420_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    const run=(id:string)=>lockInSample(page,id)
    const perSec=(s:any,k:string)=>(s.counters[k]??0)/(s.durationMs/1000)
    // T-E-024 (REQ-024) + T-E-028 (REQ-028): a store-driven zoom re-renders neither CanvasNode nor TerminalPanel per frame.
    const {sample:zoom}=await run('S-ZOOM-STORE@core')
    expect(perSec(zoom,'canvasCullEval'),'zoom path ran').toBeGreaterThan(10)
    console.log(`[lock-in] S-ZOOM-STORE@core TerminalPanel=${zoom.counters.TerminalPanel??0} CanvasNode=${zoom.counters.CanvasNode??0} frames=${zoom.frames.count} durationMs=${zoom.durationMs.toFixed(1)} refreshPeriodMs=${zoom.refreshPeriodMs}`)
    expect(perSec(zoom,'CanvasNode'),'REQ-024 CanvasNode renders/s ≤ 1 per node (9 nodes)').toBeLessThanOrEqual(9)
    expect(perSec(zoom,'TerminalPanel'),'REQ-028 TerminalPanel renders/s ≤ 1 per terminal (7)').toBeLessThanOrEqual(7)
    // T-E-025 (REQ-025) + T-E-026 (REQ-026): one publish per frame, rects read at most once per zone per frame.
    const {sample:drag}=await run('S-NODE-DRAG@core')
    expect(perSec(drag,'dragMouseMove'),'drag path ran').toBeGreaterThan(10)
    // REQ-040 c1 as written: dragPublish ≤ 1.05 × the frames counted in the same window. The publish
    // count is not compared with the nominal refresh rate: that rate is measured in another window, and one
    // publish at the window's edge moves a per-second figure past it (60.09/s against 59.88 Hz, 1 run in 5).
    console.log(`[lock-in] S-NODE-DRAG@core dragPublish=${drag.counters.dragPublish} frames=${drag.frames.count} ratio=${(drag.counters.dragPublish/drag.frames.count).toFixed(4)} perSec=${perSec(drag,'dragPublish').toFixed(2)} refreshHz=${(1000/drag.refreshPeriodMs).toFixed(2)}`)
    expect(drag.counters.dragPublish,'REQ-040 c1 dragPublish ≤ 1.05 × frames').toBeLessThanOrEqual(1.05*drag.frames.count)
    // T-E-026 (REQ-026 c4) at 3, 9 and 20 nodes: rect reads per frame ≤ the zone count — one mini-dock zone per
    // node plus the four window dock zones — never a multiple of the move count. No allowance.
    const rectReads=async(sample:any,label:string)=>{
      const zones=await page.evaluate(()=>window.__cateE2E!.nodes().length)+4
      expect(perSec(sample,'dragMouseMove'),`${label}: drag path ran`).toBeGreaterThan(10)
      expect(sample.counters.dropZoneRectRead,`${label}: rects were read`).toBeGreaterThan(0)
      expect(sample.counters.dropZoneRectRead/Math.max(1,sample.frames.count),`${label}: rect reads per frame ≤ ${zones} zones`).toBeLessThanOrEqual(zones)
    }
    await rectReads(drag,'S-NODE-DRAG@core (9 nodes)')
    await rectReads((await run('S-NODE-DRAG@nodes-3')).sample,'S-NODE-DRAG@nodes-3')
    await rectReads((await run('S-NODE-DRAG@nodes-20')).sample,'S-NODE-DRAG@nodes-20')
    // T-E-027 (REQ-027): a marquee under worktrees never wakes the terrace through the UI store, and the marquee completed.
    const {sample:marquee}=await run('S-MARQUEE@worktrees')
    expect(marquee.counters.territoryWakeUI,'REQ-027 territoryWakeUI').toBe(0)
    expect(marquee.frames.count).toBeGreaterThan(10)
  } finally {await closeApp(electronApp)}
})

// ---------------------------------------------------------------------------
// Stage A.3 lock-in (REQ-040 c1/c2, T-E-029, T-E-030, T-E-034): the path ran AND
// the fix held, and the frame bound in refresh periods (never ms or fps).
// ---------------------------------------------------------------------------
test('T-E-029/030/034 A.3 mechanisms hold and the core gestures keep the Spec §7.6 frame bar in refresh periods',async()=>{
  test.setTimeout(300_000)
  const {electronApp,mainWindow:page}=await launchApp({perf:true,visible:true})
  try {
    const run=async(id:string)=>(await lockInSample(page,id)).sample
    const perSec=(s:any,k:string)=>(s.counters[k]??0)/(s.durationMs/1000)
    // T-E-029 (REQ-029): the resize completed (the driver asserts it) and geometry writes are ≤ one per frame.
    const resize=await run('S-RESIZE@core')
    expect(perSec(resize,'resizeStoreWrite'),'resize path ran').toBeGreaterThan(10)
    console.log(`[lock-in] S-RESIZE@core resizeStoreWrite=${resize.counters.resizeStoreWrite} frames=${resize.frames.count} durationMs=${resize.durationMs.toFixed(1)} perSec=${perSec(resize,'resizeStoreWrite').toFixed(2)} refreshHz=${(1000/resize.refreshPeriodMs).toFixed(2)}`)
    // REQ-040 c1, expressed as the drag clause is: resizeStoreWrite ≤ 1.05 × the frames counted in the same
    // window. A per-second rate against the nominal refresh rate is not asserted: the driver fixes the write count, so
    // that rate depends only on the window's length and one count (≈1/s) sits inside the refresh reading's jitter.
    console.log(`[lock-in] S-RESIZE@core ratio=${(resize.counters.resizeStoreWrite/resize.frames.count).toFixed(4)}`)
    expect(resize.counters.resizeStoreWrite,'REQ-040 c1 resizeStoreWrite ≤ 1.05 × frames').toBeLessThanOrEqual(1.05*resize.frames.count)
    // T-E-030 (REQ-030) + REQ-031: a store-driven zoom re-renders neither the grid nor any PanelHost.
    const zoom=await run('S-ZOOM-STORE@core')
    expect(perSec(zoom,'canvasCullEval'),'zoom path ran').toBeGreaterThan(10)
    expect(zoom.counters.CanvasGrid??0,'REQ-030 CanvasGrid renders').toBe(0)
    expect(perSec(zoom,'PanelHost'),'REQ-031 PanelHost renders/s during zoom').toBeLessThanOrEqual(9)
    // REQ-040 c2: frame bounds in refresh periods — frames.p50 ≤ 1.1 periods on the core gestures measured here.
    for(const [name,sample] of [['S-RESIZE@core',resize],['S-ZOOM-STORE@core',zoom]] as const) {
      expect(withinRefreshPeriods(sample.frames.p50,sample.refreshPeriodMs,1.1),`${name} frames.p50 ${sample.frames.p50}ms vs 1.1 × ${sample.refreshPeriodMs}ms`).toBe(true)
      expect(withinRefreshPeriods(sample.frames.p95,sample.refreshPeriodMs,2),`${name} frames.p95 ${sample.frames.p95}ms vs 2 × ${sample.refreshPeriodMs}ms`).toBe(true)
    }
  } finally {await closeApp(electronApp)}
})
