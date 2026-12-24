// Test Plan: ui-performance §4.2.4
import { it, expect } from 'vitest'
import { getProfile } from './perfProfiles.mjs'
it('T-U-023 full has exactly nine core and fourteen targeted variant cells',()=>{
  const cells=getProfile('full')
  expect(cells).toHaveLength(23)
  expect(cells.filter(c=>c.variant==='core')).toHaveLength(9)
  for(const c of cells)expect([c.warmup,c.iterations,c.launches]).toStrictEqual(c.variant==='core'?[3,20,3]:[3,10,1])
  expect(getProfile('quick','S-NODE-DRAG')).toStrictEqual([expect.objectContaining({id:'S-NODE-DRAG@core',warmup:3,iterations:10,launches:1})])
  expect(()=>getProfile('quick','TYPO')).toThrow(/scenario/)
})
it('quick accepts named variant cells (scenario@variant) at quick iteration counts, for finding-map cells that are not core',()=>{
  expect(getProfile('quick','S-WHEEL-PAN@worktrees,S-MARQUEE@worktrees,S-RESIZE')).toStrictEqual([
    expect.objectContaining({id:'S-WHEEL-PAN@worktrees',scenario:'S-WHEEL-PAN',variant:'worktrees',warmup:3,iterations:10,launches:1}),
    expect.objectContaining({id:'S-MARQUEE@worktrees',variant:'worktrees',warmup:3,iterations:10,launches:1}),
    expect.objectContaining({id:'S-RESIZE@core',variant:'core'}),
  ])
  expect(()=>getProfile('quick','S-IDLE@worktrees')).toThrow(/variant/)
  expect(()=>getProfile('quick','S-WHEEL-PAN@nope')).toThrow(/variant/)
})
