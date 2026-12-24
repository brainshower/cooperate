// Test Plan: ui-performance §4.1
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

let now: number
let raf: FrameRequestCallback[]
let host: EventTarget & { electronAPI: { isPerf: boolean }; __catePerf?: any }
let observers: Array<{ callback: (list: any) => void; options: any; records: PerformanceEntry[] }>
async function load(enabled = true) {
  host.electronAPI.isPerf = enabled
  const mod = await import('./perfClient')
  mod.initPerfClient()
  return mod
}
function tick(t: number) { now=t; const q=raf.splice(0); q.forEach(cb=>cb(t)) }
function event(type: string, timestamp=now) {
  const e=new Event(type); Object.defineProperty(e,'timeStamp',{value:timestamp}); host.dispatchEvent(e)
}
beforeEach(()=>{
  vi.resetModules(); now=0; raf=[]; observers=[]
  host=Object.assign(new EventTarget(),{electronAPI:{isPerf:true}})
  vi.stubGlobal('window',host)
  vi.stubGlobal('document',{body:{classList:{contains:()=>false}}})
  vi.stubGlobal('performance',{now:()=>now})
  vi.stubGlobal('requestAnimationFrame',(cb: FrameRequestCallback)=>{raf.push(cb);return raf.length})
  vi.stubGlobal('PerformanceObserver',class {
    entry: any
    constructor(callback: any) { this.entry={callback,records:[]}; observers.push(this.entry) }
    observe(options: any) {this.entry.options=options}
    takeRecords(){return this.entry.records.splice(0)}
  })
})
afterEach(()=>vi.unstubAllGlobals())
describe('bracketed perf windows',()=>{
  it('T-U-001/003 captures only consecutive in-window intervals and dropped frames',async()=>{
    const m=await load(); for(let i=1;i<=61;i++)tick(i*10)
    host.__catePerf.beginWindow('x'); tick(620); tick(630); tick(650); tick(680)
    const s=host.__catePerf.endWindow()
    expect(s.frames).toStrictEqual({count:3,p50:20,p95:29,p99:29.8,max:30,dropped:2})
    expect(s.refreshPeriodMs).toBe(10)
    expect(s.label).toBe('x'); expect(m.getFps()).toBe(0)
  })
  it('T-U-002 restarts accumulators and keeps the HUD reset independent',async()=>{
    const m=await load(); host.__catePerf.beginWindow('old'); tick(10);tick(20);event('wheel')
    m.perfCount('a'); host.__catePerf.beginWindow('new'); tick(30); m.resetPerfWindow(); tick(40); m.perfCount('a',2)
    const s=host.__catePerf.endWindow(); expect(s.frames.count).toBe(1);expect(s.input.dispatch.count).toBe(0);expect(s.counters.a).toBe(2)
  })
  it('T-U-004 restarts calibration after input',async()=>{
    await load(); for(let i=1;i<=40;i++)tick(i*10);event('wheel')
    host.__catePerf.beginWindow('x');expect(host.__catePerf.endWindow().refreshPeriodMs).toBe(0)
    for(let i=1;i<=61;i++)tick(400+i*20)
    host.__catePerf.beginWindow('x');expect(host.__catePerf.endWindow().refreshPeriodMs).toBe(20)
  })
  it('T-U-005 resets the rolling frame accumulator',async()=>{
    const m=await load();tick(1);tick(501);m.resetPerfWindow();tick(1001);tick(2001);expect(m.getFps()).toBe(2)
  })
  it('keeps a published HUD FPS value when the HUD resets before a bucket completes',async()=>{
    const m=await load()
    for(let i=1;i<=60;i++)tick(i*16)
    m.resetPerfWindow()
    expect(m.getFps()).toBeGreaterThan(55)
    for(let i=61;i<=120;i++)tick(i*16)
    m.resetPerfWindow()
    expect(m.getFps()).toBeGreaterThan(55)
  })
  it('T-U-006/015 is inert without the perf flag',async()=>{
    const m=await load(false); m.perfCount('x');m.beginWindow('x');m.endWindow()
    expect(host.__catePerf).toBeUndefined();expect(raf).toHaveLength(0);expect(observers).toHaveLength(0);expect(m.getRenderCounts().size).toBe(0)
  })
  it('T-U-007 rejects an unpaired end',async()=>{
    await load();expect(()=>host.__catePerf.endWindow()).toThrow(/beginWindow/)
  })
  it('retains zero-activity probes so a later rise from zero remains comparable', async () => {
    await load(); host.__catePerf.beginWindow('idle')
    expect(host.__catePerf.endWindow().counters).toMatchObject({ territoryPaint: 0, nodeMount: 0, CateAgentPanel: 0, panelsRecordIdentityChange: 0 })
  })
  it('finishes the last input frame and delayed Event Timing before closing a window', async () => {
    const m = await load(); host.__catePerf.beginWindow('last-input'); now = 10; event('pointerup')
    expect(() => m.endWindow()).toThrow(/finishWindow/)
    const result = m.finishWindow()
    tick(30)
    observers.find(o => o.options.type === 'event')!.records.push({ name: 'pointerup', startTime: 10, duration: 40 } as PerformanceEntry)
    tick(50)
    const s = await result
    expect(s.input.toFrame).toMatchObject({ count: 1, p95: 20 })
    expect(s.input.gestureBoundary).toMatchObject({ reported: 1, max: 40 })
  })
  it('T-U-008/009/011 measures continuous input dispatch and next frame, flags skew',async()=>{
    await load(); host.__catePerf.beginWindow('x');now=10
    for(const type of ['pointerdown','pointermove','pointerup','mousedown','mousemove','mouseup','wheel'])event(type,8)
    const finished=host.__catePerf.finishWindow();tick(20);tick(36);const s=await finished
    expect(s.input.dispatch).toMatchObject({count:7,p95:2});expect(s.input.toFrame.p95).toBe(12);expect(s.input.byType.wheel).toBe(1)
    host.__catePerf.beginWindow('skew');event('wheel',now+10);tick(now+16);expect(host.__catePerf.endWindow().input.clockSkew).toBe(true)
  })
  it('T-U-010 drains pending discrete Event Timing records and caps unreported at 16ms',async()=>{
    await load();host.__catePerf.beginWindow('x');now=10;event('pointerdown');now=20;event('pointerup')
    observers.find(o=>o.options.type==='event')!.records.push({name:'pointerdown',startTime:10,duration:40} as PerformanceEntry)
    const finished=host.__catePerf.finishWindow();tick(36);tick(52)
    const s=await finished;expect(s.input.gestureBoundary).toMatchObject({count:2,reported:1,p50:28,max:40})
  })
  it('T-U-012 listeners are passive capture and run before subsequent input handlers',async()=>{
    const spy=vi.spyOn(host,'addEventListener');await load()
    expect(spy.mock.calls.filter(([name])=>name==='wheel')[0][2]).toStrictEqual({capture:true,passive:true})
    host.addEventListener('wheel',()=>{now+=50});host.__catePerf.beginWindow('x');event('wheel');tick(now+16);expect(host.__catePerf.endWindow().input.dispatch.max).toBe(0)
  })
  it('T-U-013 tracks multiple territory backends and unreleased contexts',async()=>{
    const m=await load();const a={}, b={};m.setTerritoryBackend(a,'gl');m.setTerritoryBackend(b,'cpu');m.perfGLContextCreated();m.perfGLContextCreated();m.perfGLContextReleased()
    expect(host.__catePerf.glContexts()).toBe(1);expect(host.__catePerf.territoryBackend()).toBe('cpu')
    m.setTerritoryBackend(b,'none');expect(host.__catePerf.territoryBackend()).toBe('gl');m.setTerritoryBackend(a,'none');expect(host.__catePerf.territoryBackend()).toBe('none')
  })
})
