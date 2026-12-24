import { describe, expect, it, test } from 'vitest'
import { panelCloseDenial, type CloseSnapshot } from './panelClosePolicy'

function fixture(): CloseSnapshot {
  return { callerId: 'lead', callerPanelId: 'lead-panel', panels: [
    { panelId: 'larry', name: 'Larry', parentCanvasId: undefined, ownerId: 'lead', otherLock: false,
      hostActorIds: ['worker'], chatCount: 1, runningActorIds: [], targetedBy: [] },
  ] }
}
describe('explicit agent panel close', () => {
  it('allows a named idle or ended worker owned exclusively by its parent', () => {
    expect(panelCloseDenial(fixture(), 'larry')).toBeUndefined()
  })
  it.each(['working', 'waiting'])('refuses a %s worker without termination intent', () => {
    const f = fixture(); f.panels[0].runningActorIds = ['worker']
    expect(panelCloseDenial(f, 'larry')).toMatchObject({ code: 'agent-running', actorId: 'worker' })
    expect(panelCloseDenial(f, 'larry', new Set(['worker']))).toBeUndefined()
  })
  it('never lets termination intent bypass ownership or other locks', () => {
    const f = fixture(); f.panels[0].ownerId = 'human'
    expect(panelCloseDenial(f, 'larry', new Set(['worker']))).toMatchObject({ code: 'panel-not-owned' })
    f.panels[0].ownerId = 'lead'; f.panels[0].otherLock = true
    expect(panelCloseDenial(f, 'larry')).toMatchObject({ code: 'panel-shared' })
  })
  it('protects another participant and hosts with multiple chats', () => {
    const f = fixture(); f.panels[0].targetedBy = ['other']
    expect(panelCloseDenial(f, 'larry')).toMatchObject({ code: 'panel-shared' })
    f.panels[0].targetedBy = ['worker']; expect(panelCloseDenial(f, 'larry')).toBeUndefined()
    f.panels[0].chatCount = 2
    expect(panelCloseDenial(f, 'larry')).toMatchObject({ code: 'panel-shared' })
  })
  it('rejects self-close and a container holding the caller', () => {
    const f = fixture(); f.callerPanelId = 'larry'
    expect(panelCloseDenial(f, 'larry')).toMatchObject({ code: 'self-close' })
    f.panels.push({ ...f.panels[0], panelId: 'container', hostActorIds: [], chatCount: 0 })
    f.panels[0].parentCanvasId = 'container'
    expect(panelCloseDenial(f, 'container')).toMatchObject({ code: 'self-close' })
  })
  it('checks all contained panels before authorizing container closure', () => {
    const f = fixture(); f.panels.push({ ...f.panels[0], panelId: 'container', hostActorIds: [], chatCount: 0 })
    f.panels[0].parentCanvasId = 'container'; f.panels[0].ownerId = 'human'
    expect(panelCloseDenial(f, 'container')).toMatchObject({ code: 'panel-not-owned', panelId: 'larry' })
  })
})

test('protects outline panels removed with a source editor, even on another canvas', () => {
  const f = fixture()
  f.panels.push({ ...f.panels[0], panelId: 'outline', sourceEditorPanelId: 'larry', ownerId: 'human', hostActorIds: [], chatCount: 0 })
  expect(panelCloseDenial(f, 'larry')).toMatchObject({ code: 'panel-not-owned', panelId: 'outline' })
})
