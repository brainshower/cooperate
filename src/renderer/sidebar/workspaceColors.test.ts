import { expect, vi, test } from 'vitest'
import {actorMenuColor,workspaceColorItems} from './workspaceColors'
test('phase17 reads the exact retained actor and marks its current color',async()=>{
  const actorList=vi.fn(async()=>[{id:'ended-terminal-agent',color:'#d05c5c'}])
  vi.stubGlobal('window',{electronAPI:{actorList}})
  try{
    const color=await actorMenuColor('ws','ended-terminal-agent')
    expect(actorList).toHaveBeenCalledWith('ws','ended-terminal-agent')
    const selected=workspaceColorItems({color}).find(item=>item.id===`color:${color}`)!
    expect(selected.enabled).toBe(false)
    expect(selected.label).toContain('✓')
  }finally{vi.unstubAllGlobals()}
})
