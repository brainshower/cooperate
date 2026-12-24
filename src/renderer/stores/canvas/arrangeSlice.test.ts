// Test Plan: sections-and-arranging-execution §4.13
import { expect, vi, test } from 'vitest'
import { createCanvasStore } from '../canvasStore'
import { resolveScope } from '../../../shared/arrangeScope'
import { planLayout } from '../../../shared/arrangeLayout'
test('preserves internal offsets and records one history step for a reviewed whole-canvas move', () => {
  const store = createCanvasStore(),
    state = store.getState()
  const a = state.addNode('a', 'editor', { x: 800, y: 90 }, { width: 300, height: 200 })
  const b = state.addNode('b', 'editor', { x: 1200, y: 90 }, { width: 300, height: 200 })
  state.addNode('c', 'editor', { x: 0, y: 0 }, { width: 300, height: 200 })
  store.setState({
    sections: [
      {
        id: 's',
        name: 'A',
        memberNodeIds: [a, b],
        bounds: { x: 750, y: 20, w: 800, h: 500 },
        colorKey: 'blue',
        appearance: 'outline',
      },
    ],
  })
  const s = store.getState()
  const proposal = planLayout(s, resolveScope(s, { entire: true }), 'compact')!
  expect(proposal.areas).toBe(1)
  expect(proposal.nodes[b].origin.x - proposal.nodes[a].origin.x).toBe(400)
  s.pushHistory()
  store.setState({ nodes: proposal.nodes, sections: proposal.sections })
  state.undo()
  expect(store.getState().sections).toStrictEqual(s.sections)
  expect(store.getState().nodes).toStrictEqual(s.nodes)
})

vi.mock('../../canvas/smartArrange', () => ({ relatedEdges: () => [] }))
vi.mock('../../canvas/windowTitles', () => ({ windowTitle: () => undefined }))
vi.mock('../../lib/workspace/workspaceControl', () => ({
  watchingWorkspace:()=>false, thisWindowWorkspaceId:()=>undefined,
}))
vi.mock('../../stores/shortcutStore',()=>({getResolvedShortcuts:()=>({})}))

test('T-I-010 a peer move invalidates the outstanding proposal without consuming history', async()=>{
 const {arrange}=await import('../../canvas/sectionCommands')
 const store=createCanvasStore(),s=store.getState()
 const a=s.addNode('a','editor',{x:100,y:100},{width:260,height:200})
 const b=s.addNode('b','editor',{x:1500,y:1200},{width:260,height:200})
 store.setState({sections:[{id:'s',name:'A',memberNodeIds:[a],bounds:{x:50,y:0,w:400,h:400},colorKey:'pink',appearance:'outline'}]})
 arrange(store,'compact',{entire:true})
 const {arrangePrompt,history,nodes}=store.getState()
 expect(arrangePrompt).toBeTruthy()
 const peer={x:2700,y:600}
 s.applySharedNodes({...nodes,[b]:{...nodes[b],origin:peer}})
 arrangePrompt!.accept()
 expect(store.getState().nodes[b].origin).toStrictEqual(peer)
 expect(store.getState().history).toBe(history)
})

test('T-I-010 an unchanged whole-canvas layout opens no dialog, and a section with a pinned member is counted and moved whole', async () => {
  const { arrange } = await import('../../canvas/sectionCommands')
  const { t } = await import('../../../shared/i18n')
  const store = createCanvasStore(), s = store.getState()
  s.setContainerSize({ width: 1600, height: 1000 })
  const a = s.addNode('a', 'editor', { x: 100, y: 100 }, { width: 260, height: 200 })
  const pinned = s.addNode('p', 'editor', { x: 3000, y: 100 }, { width: 260, height: 200 })
  // The loose window sets the left edge and the section the top, so both must move.
  const loose = s.addNode('l', 'editor', { x: -1000, y: 600 }, { width: 260, height: 200 })
  // A pinned loose window is locked to the canvas: never counted, never moved.
  const anchored = s.addNode('w', 'editor', { x: 1200, y: 1400 }, { width: 260, height: 200 })
  const nodes = store.getState().nodes
  store.setState({
    nodes: { ...nodes, [pinned]: { ...nodes[pinned], isPinned: true }, [anchored]: { ...nodes[anchored], isPinned: true } },
    sections: [
      { id: 'free', name: 'Free', memberNodeIds: [a], bounds: { x: 50, y: 0, w: 400, h: 400 }, colorKey: 'pink', appearance: 'outline' },
      { id: 'held', name: 'Held', memberNodeIds: [pinned], bounds: { x: 2950, y: 0, w: 400, h: 400 }, colorKey: 'blue', appearance: 'outline' },
    ],
  })
  arrange(store, 'compact', { entire: true })
  const prompt = store.getState().arrangePrompt!
  // Both sections and the unpinned loose window are units (INV-03).
  expect(prompt.body).toBe(t('canvas:section.confirmBody', {
    items: [t('canvas:section.areas', { count: 2 }), t('canvas:section.windows', { count: 1 })].join(', '),
  }))
  const held = store.getState().sections[1]
  prompt.accept()
  store.setState({ arrangePrompt: null })
  const moved = store.getState().sections[1]
  expect(moved.bounds).not.toStrictEqual(held.bounds)
  // The pinned member keeps its offset within its section and stays pinned.
  expect(store.getState().nodes[pinned]).toMatchObject({
    isPinned: true,
    origin: { x: 3000 + moved.bounds.x - held.bounds.x, y: 100 + moved.bounds.y - held.bounds.y },
  })
  expect(store.getState().nodes[anchored].origin).toStrictEqual({ x: 1200, y: 1400 })
  expect(store.getState().nodes[loose].origin).not.toStrictEqual({ x: -1000, y: 600 })
  // Arranging the result again changes nothing: no dialog, no commit, no history.
  const after = { nodes: store.getState().nodes, history: store.getState().history }
  arrange(store, 'compact', { entire: true })
  expect(store.getState().arrangePrompt ?? null).toBeNull()
  expect(store.getState().nodes).toBe(after.nodes)
  expect(store.getState().history).toBe(after.history)
})
