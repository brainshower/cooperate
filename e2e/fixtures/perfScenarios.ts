import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { seedTerminals, seedWorktreeWorld } from './perfSeed'
import { tabGrabPoint } from './electron-app'

export interface PerfScenarioCell { id: string; scenario: string; variant: string; warmup: number; iterations: number; launches: number }
export interface World { ids: string[]; extraTab: string; nodeCount: number; box: {x:number;y:number;width:number;height:number} }
export async function seedScenario(page: Page, cell: PerfScenarioCell): Promise<World> {
  const nodeCount=cell.variant==='nodes-3'?3:cell.variant==='nodes-20'?20:9
  await page.evaluate(({minimapOpen,territoryVisible})=>{
    // The Select tool is every cell's precondition. The measurement window is visible and takes keyboard focus, so a
    // Space typed on the machine during a run toggles the hand tool, which makes every node inert.
    const h=window.__cateE2E!;h.showCanvas();h.clearCanvas();h.setZoom(1);h.resetViewport();h.perfConfigure({minimapOpen,territoryVisible});h.setCanvasTool?.('select')
  },{minimapOpen:cell.variant==='minimap',territoryVisible:process.env.CATE_PERF_TERRITORY_OFF!=='1'})
  await page.waitForTimeout(250)
  if(cell.variant==='worktrees')await seedWorktreeWorld(page,nodeCount-2,2,false)
  else await seedTerminals(page,nodeCount-2)
  await page.evaluate(()=>{window.__cateE2E!.createEditor({x:40,y:520});window.__cateE2E!.createBrowser({x:400,y:520},'about:blank')})
  await expect.poll(()=>page.evaluate(()=>window.__cateE2E!.nodes().length)).toBe(nodeCount)
  const ids=await page.evaluate(()=>window.__cateE2E!.nodes().map(n=>n.id))
  // Keep the measured shared edge unobstructed. Lower rows may overlap in the
  // 20-node stress variant; all nodes intersect the visible canvas/cull area.
  await restoreGeometry(page,ids)
  await page.waitForTimeout(400)
  const extraTab=await page.evaluate(id=>window.__cateE2E!.perfAddTab(id),ids[2])
  await page.waitForTimeout(350)
  const box=await page.locator('[data-canvas-container]').first().boundingBox()
  if(!box)throw new Error('Canvas missing')
  // Clear incidental mouse hover before the measurement; store-zoom must have no input.
  await page.mouse.move(box.x+box.width-20,box.y+box.height-20)
  return {ids,extraTab,nodeCount,box}
}

export async function prepareGesture(page: Page, cell: PerfScenarioCell, world: World): Promise<() => Promise<void>> {
  const {ids,box}=world
  const bg=await page.evaluate(box=>{
    for(let y=box.y+box.height-80;y>box.y+20;y-=40)for(let x=box.x+box.width-80;x>box.x+20;x-=40) {
      const el=document.elementFromPoint(x,y)
      if(el?.closest('[data-canvas-container]') && !el.closest('[data-node-id], [data-resize-frame-for], button, input, [data-minimap]'))return {x,y}
    }
    throw new Error('No unobstructed canvas background')
  },box)
  const state=await page.evaluate(()=>({nodes:window.__cateE2E!.nodes(),...window.__cateE2E!.perfState(),zoom:window.__cateE2E!.zoom()}))
  const sourceId=ids[0]
  let grab=bg
  if(cell.scenario==='S-NODE-DRAG') {
    // Visible launches retain real transitions; wait for a pressable tab before
    // opening the measurement window. Never retry a gesture inside the window.
    await expect.poll(async()=>{
      try { grab=await tabGrabPoint(page,sourceId);return true } catch { return false }
    },{message:`Node ${sourceId} must have a pressable tab`}).toBe(true)
  }
  if(cell.scenario==='S-TAB-DETACH') {
    const r=await page.locator(`[data-node-id="${ids[2]}"] [data-tab-panel-id="${world.extraTab}"]`).boundingBox()
    if(!r)throw new Error('Detach tab missing');grab={x:r.x+20,y:r.y+r.height/2}
  }
  if(cell.scenario==='S-RESIZE') {
    const r=await page.locator(`[data-resize-frame-for="${ids[1]}"] [data-resize-overlay="left"]`).boundingBox()
    if(!r)throw new Error('Resize edge missing');grab={x:r.x+r.width/2,y:r.y+r.height/2}
  }
  if(cell.scenario==='S-DRAG-PAN')grab={x:bg.x-180,y:bg.y-80}
  if(cell.scenario==='S-MARQUEE')grab={x:box.x+10,y:box.y+60}
  if(!['S-IDLE','S-ZOOM-STORE'].includes(cell.scenario))await page.mouse.move(grab.x,grab.y)
  return async()=>{
    const h=()=>page.evaluate(()=>({nodes:window.__cateE2E!.nodes(),...window.__cateE2E!.perfState(),zoom:window.__cateE2E!.zoom()}))
    switch(cell.scenario) {
      case 'S-IDLE': await page.waitForTimeout(2000);break
      case 'S-WHEEL-PAN': {
        for(let i=0;i<150;i++)await page.mouse.wheel(0.5,2)
        await expect.poll(async()=>Math.abs((await h()).viewportOffset.y-state.viewportOffset.y)).toBeGreaterThanOrEqual(240)
        break
      }
      case 'S-DRAG-PAN': {
        await page.mouse.down({button:'right'});await page.mouse.move(grab.x+150,grab.y,{steps:60});await page.mouse.up({button:'right'})
        await expect.poll(async()=>Math.abs((await h()).viewportOffset.x-state.viewportOffset.x-150)).toBeLessThanOrEqual(15);break
      }
      case 'S-ZOOM-STORE': {
        await page.evaluate(()=>new Promise<void>(resolve=>{let i=0;const step=()=>{window.__cateE2E!.setZoom(1+0.4*Math.sin(i/7));if(++i===90)resolve();else requestAnimationFrame(step)};requestAnimationFrame(step)}))
        expect((await h()).zoom).toBeCloseTo(1+0.4*Math.sin(89/7),6);break
      }
      case 'S-ZOOM-WHEEL': {
        await page.keyboard.down('Meta')
        try {for(let i=0;i<40;i++)await page.mouse.wheel(0,-3)}finally{await page.keyboard.up('Meta')}
        await expect.poll(async()=>(await h()).zoom).toBeGreaterThan(state.zoom);break
      }
      case 'S-NODE-DRAG': {
        await page.mouse.down();await page.mouse.move(grab.x+400,grab.y,{steps:80});await page.mouse.up()
        const before=state.nodes.find(n=>n.id===sourceId)!
        await expect.poll(async()=>{const n=(await h()).nodes.find(n=>n.id===sourceId);return n?Math.abs(n.origin.x-before.origin.x-400):Infinity}).toBeLessThanOrEqual(20);break
      }
      case 'S-TAB-DETACH': {
        await page.mouse.down();await page.mouse.move(bg.x,bg.y,{steps:80});await page.mouse.up()
        await expect.poll(async()=>page.evaluate(panel=>window.__cateE2E!.nodeForPanel(panel),world.extraTab)).not.toBe(ids[2])
        const after=await h();expect(after.nodes.length).toBe(state.nodes.length+1)
        expect(await page.evaluate(panel=>window.__cateE2E!.nodeForPanel(panel),world.extraTab)).toBeTruthy();break
      }
      case 'S-RESIZE': {
        await page.mouse.down();await page.mouse.move(grab.x+150,grab.y,{steps:60});await page.mouse.up()
        await expect.poll(async()=>{const after=await h();return [ids[0],ids[1]].map((id,i)=>{const n=after.nodes.find(n=>n.id===id)!,b=state.nodes.find(n=>n.id===id)!;return Math.abs(n.size.width-b.size.width-(i===0?150:-150))}).reduce((a,b)=>Math.max(a,b),0)}).toBeLessThanOrEqual(20);break
      }
      case 'S-MARQUEE': {
        await page.mouse.down();await page.mouse.move(box.x+990,box.y+300,{steps:60});await page.mouse.up()
        await expect.poll(async()=>(await h()).selection.slice().sort()).toEqual(ids.slice(0,2).sort());break
      }
      default:throw new Error(`Unknown scenario ${cell.scenario}`)
    }
  }
}

async function restoreGeometry(page: Page, ids: string[]): Promise<void> {
  await page.evaluate(ids=>{
    const h=window.__cateE2E!
    ids.forEach((id,i)=>{
      const origin=i<2?{x:20+i*480,y:80}:i<10?{x:20+((i-2)%4)*260,y:340+Math.floor((i-2)/4)*230}:{x:280+((i-10)%3)*260,y:340+Math.floor((i-10)/3)%2*230}
      h.moveNode(id,origin);h.resizeNode(id,{width:i<2?480:250,height:200})
    })
    h.setZoom(1);h.resetViewport()
  },ids)
}

/** Restore between repetitions without paying panel startup in every sample. */
export async function resetScenario(page: Page, world: World): Promise<void> {
  await page.waitForTimeout(250) // gesture timers / zoom settle, outside the window
  const detached=await page.evaluate(({panel,node})=>window.__cateE2E!.nodeForPanel(panel)!==node,{panel:world.extraTab,node:world.ids[2]})
  if(detached) {
    await page.evaluate(panel=>window.__cateE2E!.closePanel(panel),world.extraTab)
    await expect.poll(()=>page.evaluate(()=>window.__cateE2E!.nodes().length)).toBe(world.nodeCount)
    world.extraTab=await page.evaluate(id=>window.__cateE2E!.perfAddTab(id),world.ids[2])
  }
  await restoreGeometry(page,world.ids)
  await page.evaluate(()=>window.__cateE2E!.setCanvasTool?.('select')) // keep the Select tool, as in seedScenario
  await page.waitForTimeout(250)
}
