export const SCENARIOS = ['S-IDLE','S-WHEEL-PAN','S-DRAG-PAN','S-ZOOM-STORE','S-ZOOM-WHEEL','S-NODE-DRAG','S-TAB-DETACH','S-RESIZE','S-MARQUEE']
const variants = {
  'nodes-3':['S-NODE-DRAG','S-TAB-DETACH','S-RESIZE','S-ZOOM-STORE'],
  'nodes-20':['S-NODE-DRAG','S-TAB-DETACH','S-RESIZE','S-ZOOM-STORE'],
  minimap:['S-WHEEL-PAN','S-ZOOM-STORE'],
  worktrees:['S-WHEEL-PAN','S-ZOOM-STORE','S-NODE-DRAG','S-MARQUEE'],
}
export function getProfile(profile='full',filter='') {
  if (!['full','quick'].includes(profile)) throw new Error(`Unknown profile: ${profile}`)
  // A filter entry is a scenario id (its core cell, plus its variants under
  // `full`) or an explicit `scenario@variant` cell, so a per-commit quick compare
  // can run exactly the finding-map cells a requirement targets (Spec §7.4).
  const entries=(filter ? filter.split(',') : SCENARIOS).map(entry=>{
    const [scenario,variant]=entry.split('@')
    if (!SCENARIOS.includes(scenario)) throw new Error(`Unknown scenario: ${scenario}`)
    if (variant!==undefined && !(variants[variant]?.includes(scenario))) throw new Error(`Unknown variant cell: ${entry} (no such variant for that scenario)`)
    return {scenario,variant}
  })
  const cell=(scenario,variant)=>({id:`${scenario}@${variant}`,scenario,variant,warmup:3,iterations:profile==='full' && variant==='core'?20:10,launches:profile==='full' && variant==='core'?3:1})
  const cells=entries.map(({scenario,variant})=>cell(scenario,variant??'core'))
  const ids=entries.filter(e=>e.variant===undefined).map(e=>e.scenario)
  if(profile==='full') for(const [variant,scenarios] of Object.entries(variants)) for(const scenario of scenarios) if(ids.includes(scenario))cells.push(cell(scenario,variant))
  return cells
}
