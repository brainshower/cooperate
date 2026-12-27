// Fit to contents — selection and command dispatch
// Test Plan: fit-to-contents §1
import { expect, test } from 'vitest'
import { createCanvasStore } from '../stores/canvasStore'
import { runAction } from './runAction'

// Requirement: REQ-001. Only an explicit title or multiple members shall target a section.
test('T-I-27F.1.01 the title overrides a selected terminal until the window is selected again', async () => {
  const api = createCanvasStore()
  const id = api.getState().addNode('a', 'terminal', { x: 100, y: 100 }, { width: 400, height: 300 }, true)
  const bounds = { x: 0, y: 0, w: 800, h: 600 }
  api.setState({
    sections: [{ id: 's', name: 'S', colorKey: 'teal', appearance: 'outline', bounds, memberNodeIds: [id] }],
    selection: [id], activeSectionId: 's',
  })
  api.setState({ zoomSectionId: 's' })
  await runAction('fitToContents', api)
  expect(api.getState().sections[0].bounds).toStrictEqual({ x: 76, y: 32, w: 448, h: 392 })
  api.getState().undo()
  api.setState({ selection: [id] })
  await runAction('fitToContents', api)
  expect(api.getState().sections[0].bounds).toStrictEqual(bounds)
})
