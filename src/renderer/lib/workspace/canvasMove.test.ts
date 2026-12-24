// @vitest-environment jsdom
// Canvas move — destination choices in the current dock.
// NO-TRACE: Covers the approved contributor feature plan for Move to Canvas.
import { expect, test } from 'vitest'
import type { CanvasNodeState, PanelState } from '../../../shared/types'
import { canvasMoveDestinations, translateSectionMembers } from './canvasMove'

const canvas = (id: string, title: string): PanelState => ({
  id, title, type: 'canvas', isDirty: false, owner: null, creatorActorId: 'human:process',
})

test('lists other canvas tabs in dock order and distinguishes duplicate titles', () => {
  const panels = {
    source: canvas('source', 'Home'),
    one: canvas('one', 'Notes'),
    two: canvas('two', 'Notes'),
    detached: canvas('detached', 'Detached'),
    editor: { ...canvas('editor', 'Editor'), type: 'editor' as const },
  }

  expect(canvasMoveDestinations(panels, ['source', 'two', 'editor', 'one', 'foreign'], 'source')).toStrictEqual([
    { id: 'two', label: 'Notes (1)' },
    { id: 'one', label: 'Notes (2)' },
  ])
})

test('has no destination when the source is the only canvas tab in this window', () => {
  expect(canvasMoveDestinations({ source: canvas('source', 'Home') }, ['source'], 'source')).toStrictEqual([])
})

test('moves a maximized section member using its resting geometry and keeps its dock layout', () => {
  const bounds = { x: 10, y: 20, w: 800, h: 700 }
  const layout = { type: 'tabs', id: 'tabs', panelIds: ['editor', 'notes'], activeIndex: 1 } as const
  const member: CanvasNodeState = {
    id: 'window', origin: { x: 0, y: 0 }, size: { width: 1000, height: 900 },
    preMaximizeOrigin: { x: 50, y: 120 }, preMaximizeSize: { width: 300, height: 400 },
    dockLayout: { ...layout, panelIds: [...layout.panelIds] }, creationIndex: 0, zOrder: 0,
  }

  const placed = translateSectionMembers(bounds, [member], { x: 210, y: 320 })

  expect(placed?.[0]).toMatchObject({
    id: 'window', origin: { x: 250, y: 420 }, size: { width: 300, height: 400 },
    dockLayout: layout,
  })
  expect(placed?.[0].preMaximizeOrigin).toBeUndefined()
  expect(placed?.[0].preMaximizeSize).toBeUndefined()
})
