// Test Plan: phase-5-multi-agent-research §4.2
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  createTerminal: vi.fn(() => 'worker'),
  resolvePanelLocation: vi.fn(),
  placementBesideTab: vi.fn(),
  panels: {
    caller: { id: 'caller', type: 'terminal', placementGroupId: 'team' },
  },
}))
vi.mock('../../stores/appStore', () => ({
  useAppStore: { getState: () => ({
    workspaces: [{ id: 'ws', panels: h.panels }],
    createTerminal: h.createTerminal,
    initializePanelCreatorActorId: vi.fn(),
  }) },
}))
vi.mock(import('../workspace/canvasAccess'), () => ({ resolvePanelLocation: h.resolvePanelLocation, placementBesideTab: h.placementBesideTab }))
import { handleTerminalMethod } from './terminalDriver'

beforeEach(() => vi.resetAllMocks())

describe('T-U-5.2.01 terminal spawn placement', () => {
  it('places beside the caller on its canvas without focus', async () => {
    h.resolvePanelLocation.mockReturnValue({ kind: 'canvas', canvasPanelId: 'secondary' })
    await handleTerminalMethod('ws', 'cate.terminal.spawn', { placementGroupId: 'team' })
    expect(h.resolvePanelLocation).toHaveBeenCalledWith('ws', 'caller')
    expect(h.createTerminal).toHaveBeenCalledWith('ws', undefined, undefined, {
      target: 'canvas', focus: false, placementGroupId: 'team', canvasPanelId: 'secondary',
    }, undefined, undefined, undefined, true)
  })

  it.each([null, { kind: 'dock', zone: 'left', stackId: 'stack' }])('uses unfocused auto placement for a caller outside the canvas: %j', async (location) => {
    h.resolvePanelLocation.mockReturnValue(location)
    await handleTerminalMethod('ws', 'cate.terminal.spawn', { placementGroupId: 'caller' })
    expect(h.createTerminal).toHaveBeenCalledWith('ws', undefined, undefined,
      { target: 'auto', focus: false }, undefined, undefined, undefined, true)
  })

  it('uses an adjacent split for a docked caller when available', async () => {
    h.resolvePanelLocation.mockReturnValue({ kind: 'dock', zone: 'center', stackId: 'stack' })
    h.placementBesideTab.mockReturnValue({ target: 'dock', zone: 'center', stackId: 'stack', split: 'right', focus: false })
    await handleTerminalMethod('ws', 'cate.terminal.spawn', { placementGroupId: 'caller' })
    expect(h.createTerminal).toHaveBeenCalledWith('ws', undefined, undefined,
      expect.objectContaining({ target: 'dock', split: 'right', focus: false }), undefined, undefined, undefined, true)
  })

  it('never creates an unplaced panel', () => {
    expect(readFileSync(new URL('./terminalDriver.ts', import.meta.url), 'utf8'))
      .not.toMatch(/target:\s*['"]none['"]/)
  })
})
