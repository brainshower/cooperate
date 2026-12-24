// Test Plan: context-service §4.1.17
import { describe, expect, it, vi } from 'vitest'

// The store graph these contributors read reaches the terminal registry, whose
// xterm WebGL addon needs a browser global; the contributor logic under test
// never touches it.
vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { getEntry: () => undefined } }))
import { contributeCanvas } from './canvas'

describe('canvas contributor (REQ-017)', () => {
  it('T-U-031 canvas active with no focused node → canvas leaf; with a focused node → redirects to that node\'s leaf panel', () => {
    expect(contributeCanvas('cv-1', 'Research', null).levels).toEqual([{ kind: 'canvas', id: 'cv-1', label: 'Research', detail: { truncated: false } }])
    expect(contributeCanvas('cv-1', '', null).levels[0].label).toBe('Canvas')
    const delegated = contributeCanvas('cv-1', 'Research', 'p-leaf')
    expect(delegated).toEqual({ levels: [], redirectTo: 'p-leaf' })
  })
})
