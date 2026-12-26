// Screen state — canvas visibility belongs to the joining computer.
// NO-TRACE: Personal tab visibility regression.
import { expect, it } from 'vitest'
import { screenStateOf, withScreenState } from './screenState'

it('uses the joining screen’s closed canvases independently of the host', () => {
  const session = { version: 1 as const, panels: {}, closedCanvasIds: ['host'] }
  const loaded = { workspace: { version: 1 as const, name: 'Shared', color: '' }, session }
  const screen = screenStateOf(null, { ...session, closedCanvasIds: ['local'] })
  expect(withScreenState(loaded, screen).session?.closedCanvasIds).toStrictEqual(['local'])
  expect(withScreenState(loaded, null).session?.closedCanvasIds).toBeUndefined()
})
