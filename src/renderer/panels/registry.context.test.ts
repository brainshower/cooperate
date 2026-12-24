// T-U-016 — registry completeness (REQ-006 AC2/AC5, INV-10): every PanelType
// supplies a context contributor or the explicit opt-out.
// Test Plan: context-service §4.1.6
import { describe, expect, it, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { getEntry: () => undefined } }))

import { PANEL_DEFINITIONS } from '../../shared/panels'
import type { PanelType } from '../../shared/types'
import { PANEL_REGISTRY } from './registry'

describe('PANEL_REGISTRY describeContext', () => {
  it('T-U-016 every panel type has a contributor function or "none"; contextReadout opts out', () => {
    const types = Object.keys(PANEL_DEFINITIONS) as PanelType[]
    expect(types.length).toBeGreaterThan(0)
    for (const type of types) {
      const value = PANEL_REGISTRY[type].describeContext
      expect(typeof value === 'function' || value === 'none', type).toBe(true)
    }
    const readout = (PANEL_REGISTRY as Record<string, { describeContext?: unknown }>).contextReadout
    if (readout) expect(readout.describeContext).toBe('none')
    for (const type of types) {
      // Artifacts have no contributor yet (Requirements §3.2 item 3).
      if (type === ('contextReadout' as PanelType) || type === 'artifact') continue
      expect(PANEL_REGISTRY[type].describeContext).toBeTypeOf('function')
    }
  })
})
